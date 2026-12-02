//! Build the search index and the preview store from the card database.
//!
//! One index document per distinct card (cluster). Its text is the best reading's; the fields
//! filters use (schools, teams, seasons, tournaments) and the extra recall fields (every tag and
//! heading any team gave it) gather all of its readings.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::io::{BufWriter, Read, Write};
use std::path::Path;

use anyhow::Result;
use rusqlite::Connection;
use serde_json::{json, Value};
use tantivy::{doc, Index, IndexWriter};

use crate::schema::{self, analyzer, tokens};

const PREFIX_MAX: usize = 12;
const SNIP_CHARS: usize = 320;

#[derive(Default)]
struct Agg {
    tags: BTreeSet<String>,
    heads: BTreeSet<String>,
    seasons: BTreeSet<u64>,
    events: BTreeSet<String>,
    schools: BTreeSet<String>,
    teams: BTreeSet<String>,
    tournaments: BTreeSet<String>,
    sides: BTreeSet<String>,
    n: u64,
    neg: u64,
    answer: u64,
    aff_speech: u64,
}

pub fn inflate(blob: &[u8]) -> Result<Value> {
    let mut s = String::new();
    flate2::read::ZlibDecoder::new(blob).read_to_string(&mut s)?;
    Ok(serde_json::from_str(&s)?)
}

/// The underlined, emphasized and highlighted words of a card, in order, about `SNIP_CHARS`
/// long: `[text, flags, highlight]` with a single space standing for each skipped stretch.
pub fn snippet(runs: &Value, limit: usize) -> Value {
    let mut out: Vec<Value> = Vec::new();
    let mut size = 0;
    let mut gap = false;
    for para in runs["body"].as_array().into_iter().flatten() {
        for r in para.as_array().into_iter().flatten() {
            let text = r[0].as_str().unwrap_or("");
            let flags = r[1].as_u64().unwrap_or(0);
            let hl = r[3].as_str().unwrap_or("");
            if flags & 3 != 0 || !hl.is_empty() {
                if gap && !out.is_empty() {
                    out.push(json!([" ", 0, ""]));
                }
                out.push(json!([text, flags & 3, hl]));
                size += text.len();
                gap = false;
                if size > limit {
                    return Value::Array(out);
                }
            } else {
                gap = true;
            }
        }
        gap = true;
    }
    Value::Array(out)
}

fn path_of(parts: &[&str]) -> String {
    parts.iter().map(|s| s.trim()).filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" > ")
}

pub fn run(db: &Path, out: &Path) -> Result<()> {
    let t0 = std::time::Instant::now();
    let conn = Connection::open(db)?;
    std::fs::create_dir_all(out)?;
    let idx_dir = out.join("tantivy");
    if idx_dir.exists() {
        std::fs::remove_dir_all(&idx_dir)?;
    }
    std::fs::create_dir_all(&idx_dir)?;
    let (schema, f) = schema::build();
    let index = Index::create_in_dir(&idx_dir, schema)?;
    schema::register(&index);
    let mut plain = analyzer(false);

    // Every reading, gathered per cluster.
    let mut aggs: HashMap<i64, Agg> = HashMap::new();
    // Where a reading was filed says what it is for: under "AT:" or "A2" it answers something;
    // in a 1AC, 2AC, 1AR or 2AR it is the aff's.
    let answer_rx = regex::Regex::new(r"(?i)(^|[\s>(\-])(at|a2|a/t)\s*[:\-–]|\banswers?\b|\bA2\b")?;
    let aff_rx = regex::Regex::new(r"(?i)\b(1ac|2ac|1ar|2ar)\b")?;
    {
        let mut st = conn.prepare(
            "SELECT c.cluster_id, c.tag, c.pocket, c.hat, c.block, d.season, d.event, d.school,
                    d.team, d.tournament, d.side
             FROM cards c JOIN docs d ON d.id = c.doc_id",
        )?;
        let mut rows = st.query([])?;
        while let Some(r) = rows.next()? {
            let a = aggs.entry(r.get(0)?).or_default();
            let tag: String = r.get(1)?;
            let path: String = (2..5).map(|i| r.get::<_, Option<String>>(i).ok().flatten().unwrap_or_default()).collect::<Vec<_>>().join(" > ");
            a.n += 1;
            a.neg += (r.get::<_, Option<String>>(10)?.as_deref() == Some("Neg")) as u64;
            a.answer += answer_rx.is_match(&path) as u64;
            a.aff_speech += aff_rx.is_match(&path) as u64;
            if a.tags.len() < 24 {
                a.tags.insert(tag);
            }
            for i in 2..5 {
                let h: String = r.get::<_, Option<String>>(i)?.unwrap_or_default();
                if !h.trim().is_empty() && a.heads.len() < 48 {
                    a.heads.insert(h);
                }
            }
            if let Some(s) = r.get::<_, Option<i64>>(5)? {
                a.seasons.insert(s as u64);
            }
            for (i, set) in [(6, &mut a.events), (9, &mut a.tournaments), (10, &mut a.sides)] {
                if let Some(v) = r.get::<_, Option<String>>(i)? {
                    set.insert(v);
                }
            }
            if let (Some(school), Some(team)) =
                (r.get::<_, Option<String>>(7)?, r.get::<_, Option<String>>(8)?)
            {
                a.teams.insert(format!("{school} {team}"));
                a.schools.insert(school);
            }
        }
    }
    eprintln!("gathered {} clusters' readings in {:?}", aggs.len(), t0.elapsed());

    let mut writer: IndexWriter = index.writer(1_000_000_000)?;
    let previews_path = out.join("previews.jsonl");
    let mut previews = BufWriter::new(std::fs::File::create(&previews_path)?);
    let mut st = conn.prepare(
        "SELECT k.id, k.n_teams, k.top_teams, k.max_depth, k.n_elims, k.last_season,
                c.tag, c.cite_short, c.cite_text, c.author, c.year, c.body_text, c.underlined,
                c.runs, c.pocket, c.hat, c.block, d.season, d.school, d.team, d.side, d.tournament,
                d.round
         FROM clusters k JOIN cards c ON c.id = k.rep_card JOIN docs d ON d.id = c.doc_id
         ORDER BY k.id",
    )?;
    let mut rows = st.query([])?;
    let mut n = 0u64;
    let mut expect = 1i64;
    while let Some(r) = rows.next()? {
        let cid: i64 = r.get(0)?;
        // previews.jsonl is addressed by line: line i is cluster i
        while expect < cid {
            writeln!(previews, "null")?;
            expect += 1;
        }
        expect = cid + 1;
        let tag: String = r.get(6)?;
        let cite_short: String = r.get::<_, Option<String>>(7)?.unwrap_or_default();
        let cite_text: String = r.get::<_, Option<String>>(8)?.unwrap_or_default();
        let author: Option<String> = r.get(9)?;
        let year: Option<i64> = r.get(10)?;
        let body: String = r.get(11)?;
        let underlined: String = r.get(12)?;
        let runs = inflate(&r.get::<_, Vec<u8>>(13)?)?;
        let heads = [r.get::<_, String>(14)?, r.get::<_, String>(15)?, r.get::<_, String>(16)?];
        let agg = aggs.remove(&cid).unwrap_or_default();
        let tags_all = agg.tags.iter().cloned().collect::<Vec<_>>().join(" \n ");
        let heads_all = agg.heads.iter().cloned().collect::<Vec<_>>().join(" \n ");

        // Prefixes of every word a keystroke query can complete: tags, headings, cite.
        let mut pfx: HashSet<String> = HashSet::new();
        for t in tokens(&mut plain, &format!("{tag_all} {heads_all} {cite_short}", tag_all = tags_all)) {
            let chars: Vec<char> = t.chars().collect();
            for k in 1..=chars.len().min(PREFIX_MAX) {
                pfx.insert(chars[..k].iter().collect());
            }
        }
        let mut d = doc!(
            f.cid => cid as u64,
            f.tag => tag.clone(),
            f.tags => tags_all,
            f.heads => heads_all,
            f.cite => format!("{cite_short} {}", author.clone().unwrap_or_default()),
            f.underlined => underlined,
            f.body => body,
            f.pfx => pfx.into_iter().collect::<Vec<_>>().join(" "),
            f.last_season => r.get::<_, i64>(5)? as u64,
            f.year => year.unwrap_or(0) as u64,
            f.top => (r.get::<_, i64>(2)? > 0) as u64,
            f.elim => (r.get::<_, i64>(4)? > 0) as u64,
            f.n_teams => r.get::<_, i64>(1)? as u64,
            f.top_teams => r.get::<_, i64>(2)? as u64,
            f.max_depth => r.get::<_, i64>(3)? as u64,
            f.n_readings => agg.n,
            f.neg_share => agg.neg * 100 / agg.n.max(1),
            f.answer_share => agg.answer * 100 / agg.n.max(1),
            f.aff_speech_share => agg.aff_speech * 100 / agg.n.max(1),
        );
        if let Some(a) = &author {
            d.add_text(f.author, a.to_lowercase());
        }
        for s in &agg.seasons {
            d.add_u64(f.season, *s);
        }
        for (field, set) in [
            (f.event, &agg.events),
            (f.school, &agg.schools),
            (f.team, &agg.teams),
            (f.tournament, &agg.tournaments),
            (f.side, &agg.sides),
        ] {
            for v in set {
                d.add_text(field, v.to_lowercase());
            }
        }
        writer.add_document(d)?;

        let rest = cite_text.strip_prefix(cite_short.as_str()).unwrap_or(&cite_text);
        let rest: String = rest.trim_start_matches(|c: char| c == '.' || c == ',' || c.is_whitespace()).chars().take(160).collect();
        let preview = json!({
            "id": cid, "tag": tag, "cite": cite_short, "rest": rest,
            "path": path_of(&[&heads[0], &heads[1], &heads[2]]),
            "snip": snippet(&runs, SNIP_CHARS), "season": r.get::<_, i64>(17)?,
            // whose reading this is: the team, side and round of the version shown
            "team": format!("{} {}", r.get::<_, Option<String>>(18)?.unwrap_or_default(), r.get::<_, Option<String>>(19)?.unwrap_or_default()).trim().to_string(),
            "side": r.get::<_, Option<String>>(20)?,
            "round": format!("{} {}", r.get::<_, Option<String>>(21)?.unwrap_or_default(), r.get::<_, Option<String>>(22)?.unwrap_or_default()).trim().to_string(),
        });
        writeln!(previews, "{}", serde_json::to_string(&preview)?)?;
        n += 1;
    }
    writer.commit()?;
    previews.flush()?;
    eprintln!("indexed {n} cards in {:?}", t0.elapsed());
    Ok(())
}
