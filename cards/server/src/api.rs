//! HTTP endpoints.
//!
//!   GET /api/suggest?q=        keystroke results: 20 previews, prefix on the last word
//!   GET /api/search?q=         full search: 50 previews, body text included
//!   GET /api/card/{id}         a card's runs, where it was read, and its Data panel numbers
//!   GET /api/doc/{id}          a whole document's blocks
//!
//! Filters on both searches: top=1, elim=1, season=2025,2026, since=2020, school=, team=,
//! tournament=, side=Aff|Neg, author=, event=.

use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Instant;

use anyhow::Result;
use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use rusqlite::{Connection, OpenFlags};
use serde_json::{json, Value};
use tantivy::{Index, IndexReader, ReloadPolicy};

use crate::indexer::inflate;
use crate::schema;
use crate::search::{spaced, Engine, Filters, Mode, Reading};

pub struct App {
    cache: std::sync::Mutex<HashMap<String, (Arc<str>, u128)>>,
    reader: IndexReader,
    engine: Engine,
    previews: Vec<Option<Box<str>>>,
    db: PathBuf,
}

thread_local! {
    static ENGINE: RefCell<Option<Engine>> = const { RefCell::new(None) };
    static DB: RefCell<Option<Connection>> = const { RefCell::new(None) };
}

fn with_db<T>(path: &PathBuf, f: impl FnOnce(&Connection) -> rusqlite::Result<T>) -> rusqlite::Result<T> {
    DB.with(|c| {
        let mut c = c.borrow_mut();
        if c.is_none() {
            *c = Some(Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?);
        }
        f(c.as_ref().unwrap())
    })
}

pub fn load(db: PathBuf, index_dir: PathBuf) -> Result<App> {
    let index = Index::open_in_dir(index_dir.join("tantivy"))?;
    schema::register(&index);
    let fields = schema::fields_of(&index.schema());
    let reader = index.reader_builder().reload_policy(ReloadPolicy::OnCommitWithDelay).try_into()?;
    let aliases = std::fs::read_to_string(
        std::env::var("CARDSEARCH_ALIASES").unwrap_or_else(|_| "server/aliases.txt".into()),
    )
    .unwrap_or_default();
    let current: u64 = Connection::open_with_flags(&db, OpenFlags::SQLITE_OPEN_READ_ONLY)?
        .query_row("SELECT MAX(season) FROM docs", [], |r| r.get::<_, i64>(0))? as u64;
    let previews = std::fs::read_to_string(index_dir.join("previews.jsonl"))?
        .lines()
        .map(|l| if l == "null" { None } else { Some(l.into()) })
        .collect::<Vec<_>>();
    let mut p = Vec::with_capacity(previews.len() + 1);
    p.push(None); // cluster ids start at 1
    p.extend(previews);
    let mut engine = Engine::new(fields, &aliases, current);
    let pairs: Vec<(String, String)> = {
        let c = Connection::open_with_flags(&db, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let mut st = c.prepare("SELECT DISTINCT school, team FROM docs WHERE school IS NOT NULL AND team IS NOT NULL")?;
        let rows = st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
        rows
    };
    engine.set_teams(&pairs);
    // Learned rankers, if trained: models/ranker-full.txt and models/ranker-keystroke.txt.
    let models = std::env::var("CARDSEARCH_MODELS").unwrap_or_else(|_| "server/models".into());
    for (i, name) in ["full", "keystroke"].iter().enumerate() {
        let path = std::path::Path::new(&models).join(format!("ranker-{name}.txt"));
        if let Ok(text) = std::fs::read_to_string(&path) {
            let m = crate::ranker::Model::parse(&text)?;
            eprintln!("ranker {name}: {} features", m.n_features);
            engine.models[i] = Some(Arc::new(m));
        }
    }
    if std::env::var("CARDSEARCH_NO_RANKER").is_ok() {
        engine.models = [None, None];
    }
    Ok(App { cache: Default::default(), reader, engine, previews: p, db })
}

fn filters(q: &HashMap<String, String>) -> Filters {
    let list = |k: &str| -> Vec<String> {
        q.get(k).map(|v| v.split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect()).unwrap_or_default()
    };
    let one = |k: &str| q.get(k).map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    Filters {
        top: q.get("top").is_some_and(|v| v == "1"),
        elim: q.get("elim").is_some_and(|v| v == "1"),
        seasons: list("season").iter().filter_map(|s| s.parse().ok()).collect(),
        since: one("since").and_then(|s| s.parse().ok()),
        schools: list("school"),
        teams: list("team"),
        tournaments: list("tournament"),
        side: one("side"),
        author: one("author"),
        event: one("event"),
    }
}

/// Runs a search and returns the response body, previews spliced in as stored.
pub fn run_search(app: &App, q: &str, mode: Mode, fl: &Filters, limit: usize, extra: &str) -> Result<(String, u128)> {
    let t0 = Instant::now();
    let searcher = app.reader.searcher();
    let hits = ENGINE.with(|e| {
        let mut e = e.borrow_mut();
        let eng = e.get_or_insert_with(|| app.engine.clone());
        eng.search(&searcher, q, mode, fl, limit, true)
    })?;
    let mut body = String::with_capacity(hits.len() * 900 + 64);
    body.push_str("{\"hits\":[");
    let mut first = true;
    for h in &hits {
        if let Some(Some(p)) = app.previews.get(h.cid as usize) {
            if !first {
                body.push(',');
            }
            first = false;
            body.push_str(p);
        }
    }
    let took = t0.elapsed().as_micros();
    body.push_str(&format!("],\"scores\":{}{extra},\"took_us\":{}}}", serde_json::to_string(&hits.iter().map(|h| h.score).collect::<Vec<_>>())?, took));
    Ok((body, took))
}

fn json_response(body: String, took_us: u128) -> Response {
    let mut h = HeaderMap::new();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
    h.insert("server-timing", HeaderValue::from_str(&format!("search;dur={:.3}", took_us as f64 / 1000.0)).unwrap());
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=60"));
    (h, body).into_response()
}

async fn suggest(State(app): State<Arc<App>>, Query(q): Query<HashMap<String, String>>) -> Response {
    respond(&app, &q, Mode::Keystroke, 20)
}

async fn full(State(app): State<Arc<App>>, Query(q): Query<HashMap<String, String>>) -> Response {
    respond(&app, &q, Mode::Full, 50)
}

const CACHE_MAX: usize = 100_000;

/// The cache key: the mode and every parameter, in a fixed order.
fn cache_key(q: &HashMap<String, String>, mode: Mode) -> String {
    let mut kv: Vec<_> = q.iter().collect();
    kv.sort();
    format!("{mode:?}?{}", kv.iter().map(|(k, v)| format!("{k}={v}")).collect::<Vec<_>>().join("&"))
}

fn respond(app: &App, q: &HashMap<String, String>, mode: Mode, limit: usize) -> Response {
    let t0 = Instant::now();
    let key = cache_key(q, mode);
    let use_cache = std::env::var("CARDSEARCH_NOCACHE").is_err();
    if let Some((body, _)) = use_cache.then(|| app.cache.lock().unwrap().get(&key).cloned()).flatten() {
        return json_response(body.to_string(), t0.elapsed().as_micros());
    }
    let raw = q.get("q").cloned().unwrap_or_default();
    let mut fl = filters(q);
    // A school or team named in the query becomes a filter, unless the reading was dismissed.
    let reading = if q.get("raw").is_some_and(|v| v == "1") { Reading { text: raw.clone(), ..Default::default() } } else { app.engine.interpret(&raw) };
    fl.schools.extend(reading.schools.iter().cloned());
    fl.teams.extend(reading.teams.iter().cloned());
    let extra = if reading.label.is_empty() { String::new() } else {
        format!(",\"reading\":{}", json!({"label": reading.label, "text": reading.text, "teams": reading.teams, "schools": reading.schools}))
    };
    match run_search(app, &reading.text, mode, &fl, limit, &extra) {
        Ok((body, took)) => {
            let mut c = app.cache.lock().unwrap();
            if c.len() >= CACHE_MAX {
                c.clear();
            }
            c.insert(key, (body.clone().into(), took));
            json_response(body, took)
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/// Every one- and two-character query, searched once at startup: the slowest keystrokes,
/// since their posting lists cover most of the corpus, and the first ones anyone types.
fn warm(app: &App) {
    let chars: Vec<char> = ('a'..='z').chain('0'..='9').collect();
    let mut prefixes: Vec<String> = chars.iter().map(|c| c.to_string()).collect();
    for a in &chars {
        for b in &chars {
            prefixes.push(format!("{a}{b}"));
        }
        prefixes.push(format!("{a} "));
    }
    for p in prefixes {
        let mut q = HashMap::new();
        q.insert("q".to_string(), p);
        respond(app, &q, Mode::Keystroke, 20);
    }
}

/// A card's best reading in full, where every reading of it sits, and its Data panel numbers.
pub fn card_json(db: &PathBuf, cid: i64) -> rusqlite::Result<Option<Value>> {
    with_db(db, |c| {
        let rep = c.query_row(
            "SELECT c.id, c.tag, c.runs, c.pocket, c.hat, c.block, c.doc_id, d.path, d.school, d.team,
                    d.side, d.tournament, d.round, d.season, k.n_readings, k.n_teams, k.n_elims, k.max_depth,
                    c.idx, c.cite_short
             FROM clusters k JOIN cards c ON c.id = k.rep_card JOIN docs d ON d.id = c.doc_id
             WHERE k.id = ?",
            [cid],
            |r| {
                Ok(json!({
                    "id": cid, "card": r.get::<_, i64>(0)?, "tag": r.get::<_, String>(1)?,
                    "idx": r.get::<_, i64>(18)?, "cite": r.get::<_, Option<String>>(19)?,
                    "runs": inflate(&r.get::<_, Vec<u8>>(2)?).unwrap_or(Value::Null),
                    "path": [r.get::<_, String>(3)?, r.get::<_, String>(4)?, r.get::<_, String>(5)?],
                    "doc": {"id": r.get::<_, i64>(6)?, "path": r.get::<_, String>(7)?,
                            "school": r.get::<_, Option<String>>(8)?, "team": r.get::<_, Option<String>>(9)?,
                            "side": r.get::<_, Option<String>>(10)?, "tournament": r.get::<_, Option<String>>(11)?,
                            "round": r.get::<_, Option<String>>(12)?, "season": r.get::<_, Option<i64>>(13)?},
                    "data": {"readings": r.get::<_, i64>(14)?, "teams": r.get::<_, i64>(15)?,
                             "elims": r.get::<_, i64>(16)?, "deepest": r.get::<_, i64>(17)?},
                }))
            },
        );
        let mut rep = match rep {
            Ok(v) => v,
            Err(rusqlite::Error::QueryReturnedNoRows) => return Ok(None),
            Err(e) => return Err(e),
        };
        let mut per: BTreeMap<String, [i64; 2]> = BTreeMap::new();
        let mut teams: BTreeMap<String, (i64, i64, bool)> = BTreeMap::new();
        let mut st = c.prepare_cached(
            "SELECT d.tournament, d.round_depth, d.school || ' ' || d.team, COALESCE(t.is_top, 0)
             FROM cards c JOIN docs d ON d.id = c.doc_id
             LEFT JOIN teams t ON t.caselist = d.caselist AND t.school = d.school AND t.team = d.team
             WHERE c.cluster_id = ?",
        )?;
        let mut rows = st.query([cid])?;
        while let Some(r) = rows.next()? {
            let depth: i64 = r.get(1)?;
            per.entry(r.get::<_, Option<String>>(0)?.unwrap_or_else(|| "Other".into())).or_default()[(depth > 0) as usize] += 1;
            let t = teams.entry(r.get::<_, Option<String>>(2)?.unwrap_or_default()).or_insert((0, 0, false));
            t.0 += 1;
            t.1 = t.1.max(depth);
            t.2 |= r.get::<_, i64>(3)? == 1;
        }
        let mut team_rows: Vec<_> = teams.into_iter().collect();
        team_rows.sort_by(|a, b| b.1 .0.cmp(&a.1 .0).then(b.1 .1.cmp(&a.1 .1)));
        rep["data"]["tournaments"] = json!(per.into_iter().map(|(k, v)| json!([k, v[0], v[1]])).collect::<Vec<_>>());
        rep["data"]["team_rows"] = json!(team_rows.into_iter().take(10).map(|(k, v)| json!([k, v.0, v.1, v.2])).collect::<Vec<_>>());
        Ok(Some(rep))
    })
}

/// Offline only (labels and training): candidates with their feature vectors.
async fn features(State(app): State<Arc<App>>, Query(q): Query<HashMap<String, String>>) -> Response {
    let text = q.get("q").cloned().unwrap_or_default();
    let mode = if q.get("mode").is_some_and(|m| m == "full") { Mode::Full } else { Mode::Keystroke };
    let limit = q.get("limit").and_then(|l| l.parse().ok()).unwrap_or(50usize).min(200);
    let searcher = app.reader.searcher();
    let r = ENGINE.with(|e| {
        let mut e = e.borrow_mut();
        let eng = e.get_or_insert_with(|| app.engine.clone());
        crate::features::features(eng, &searcher, &text, mode, &filters(&q), limit)
    });
    match r {
        Ok(rows) => json_response(json!({"names": crate::features::NAMES, "rows": rows}).to_string(), 0),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/// What the filter menus list: schools, seasons, and the most-cut authors.
async fn facets(State(app): State<Arc<App>>) -> Response {
    let t0 = Instant::now();
    let searcher = app.reader.searcher();
    let mut authors: HashMap<String, u64> = HashMap::new();
    for seg in searcher.segment_readers() {
        if let Ok(inv) = seg.inverted_index(app.engine.fields.author) {
            if let Ok(mut stream) = inv.terms().stream() {
                while stream.advance() {
                    let name = String::from_utf8_lossy(stream.key()).to_string();
                    *authors.entry(name).or_default() += stream.value().doc_freq as u64;
                }
            }
        }
    }
    let mut authors: Vec<(String, u64)> = authors.into_iter().filter(|(a, n)| *n >= 3 && a.len() > 1).collect();
    authors.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    authors.truncate(500);
    let title = |s: &str| s.split(' ').map(|w| { let mut c = w.chars(); c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default() }).collect::<Vec<_>>().join(" ");
    let mut authors: Vec<Value> = authors.into_iter().map(|(a, n)| json!([a.clone(), title(&a), n])).collect();
    authors.sort_by(|a, b| a[1].as_str().cmp(&b[1].as_str()));
    let schools = with_db(&app.db, |c| {
        let mut st = c.prepare_cached("SELECT school, COUNT(*) FROM docs WHERE school IS NOT NULL GROUP BY school ORDER BY school")?;
        let rows = st.query_map([], |r| Ok(json!([r.get::<_, String>(0)?, spaced(&r.get::<_, String>(0)?), r.get::<_, i64>(1)?])))?.collect::<rusqlite::Result<Vec<_>>>();
        rows
    });
    match schools {
        Ok(schools) => json_response(json!({"schools": schools, "authors": authors}).to_string(), t0.elapsed().as_micros()),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

async fn card(State(app): State<Arc<App>>, Path(cid): Path<i64>) -> Response {
    let t0 = Instant::now();
    match card_json(&app.db, cid) {
        Ok(Some(v)) => json_response(v.to_string(), t0.elapsed().as_micros()),
        Ok(None) => StatusCode::NOT_FOUND.into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/// A document's blocks, sent as stored: the zlib JSON is HTTP's deflate encoding already, so
/// nothing is decompressed or re-serialized here.
async fn doc(State(app): State<Arc<App>>, Path(id): Path<i64>) -> Response {
    let t0 = Instant::now();
    let r = with_db(&app.db, |c| c.query_row("SELECT blob FROM docs WHERE id = ?", [id], |r| r.get::<_, Vec<u8>>(0)));
    match r {
        Ok(blob) => {
            let mut h = HeaderMap::new();
            h.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
            h.insert(header::CONTENT_ENCODING, HeaderValue::from_static("deflate"));
            h.insert(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=3600"));
            h.insert("server-timing", HeaderValue::from_str(&format!("db;dur={:.3}", t0.elapsed().as_secs_f64() * 1000.0)).unwrap());
            (h, blob).into_response()
        }
        Err(rusqlite::Error::QueryReturnedNoRows) => StatusCode::NOT_FOUND.into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

pub async fn serve(db: PathBuf, index_dir: PathBuf, port: u16) -> Result<()> {
    let t0 = Instant::now();
    let app = Arc::new(load(db, index_dir)?);
    eprintln!("loaded {} previews in {:?}", app.previews.len() - 1, t0.elapsed());
    warm(&app);
    eprintln!("warmed short prefixes in {:?}", t0.elapsed());
    let web = std::env::var("CARDSEARCH_WEB").unwrap_or_else(|_| "web".into());
    let router = Router::new()
        .route("/api/suggest", get(suggest))
        .route("/api/search", get(full))
        .route("/api/card/{id}", get(card))
        .route("/api/doc/{id}", get(doc))
        .route("/api/features", get(features))
        .route("/api/facets", get(facets))
        // For Front Door's health probes: two bytes, so a quiet replica stays under Container
        // Apps' idle threshold (and its cheaper rate) instead of serving a search every second.
        .route("/healthz", get(|| async { "ok" }))
        .fallback_service(tower_http::services::ServeDir::new(web))
        .layer(tower_http::compression::CompressionLayer::new())
        // goldenturn.org/cards loads the script, styles, fonts and API from here.
        .layer(
            tower_http::cors::CorsLayer::new()
                .allow_methods([axum::http::Method::GET, axum::http::Method::HEAD])
                .allow_origin(tower_http::cors::AllowOrigin::predicate(|origin: &HeaderValue, _| {
                    let o = origin.as_bytes();
                    o == b"https://goldenturn.org" || o == b"https://www.goldenturn.org"
                        || o.starts_with(b"http://localhost:") || o.starts_with(b"http://127.0.0.1:")
                })),
        )
        .with_state(app);
    let listener = tokio::net::TcpListener::bind(("0.0.0.0", port)).await?;
    eprintln!("listening on :{port}");
    axum::serve(listener, router).await?;
    Ok(())
}

pub fn cli_query(db: PathBuf, index_dir: PathBuf, q: &str) -> Result<()> {
    let app = load(db, index_dir)?;
    for mode in [Mode::Keystroke, Mode::Full] {
        let r = app.engine.interpret(q);
        let mut fl = Filters::default();
        fl.schools = r.schools.clone();
        fl.teams = r.teams.clone();
        if !r.label.is_empty() {
            println!("read as {} with text {:?}", r.label, r.text);
        }
        let (body, took) = run_search(&app, &r.text, mode, &fl, 10, "")?;
        let v: Value = serde_json::from_str(&body)?;
        println!("{mode:?} {q:?}: {} hits in {:.2} ms", v["hits"].as_array().map_or(0, |a| a.len()), took as f64 / 1000.0);
        for (h, s) in v["hits"].as_array().into_iter().flatten().zip(v["scores"].as_array().into_iter().flatten()) {
            let tag: String = h["tag"].as_str().unwrap_or("").chars().take(90).collect();
            println!("  {:>6.2}  {tag}  [{}] {}", s.as_f64().unwrap_or(0.0), h["cite"].as_str().unwrap_or(""), h["path"].as_str().unwrap_or(""));
        }
    }
    Ok(())
}
