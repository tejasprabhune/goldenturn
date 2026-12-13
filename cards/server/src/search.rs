//! Query parsing and retrieval.
//!
//! Every word of a query must match somewhere (tag, other teams' tags, headings, cite,
//! underlined text and, for full search, the body), through its stem or a debate shorthand
//! expansion ("cap" to capitalism, "k" to kritik). While typing, the last word also matches as
//! a prefix. The text score is multiplied by a prior from who read the card.

use std::collections::HashMap;
use std::ops::Bound;

use tantivy::collector::TopDocs;
use tantivy::query::{BooleanQuery, BoostQuery, Occur, PhrasePrefixQuery, PhraseQuery, Query, RangeQuery, TermQuery};
use tantivy::schema::{Field, IndexRecordOption};
use tantivy::tokenizer::TextAnalyzer;
use tantivy::{DocId, Score, Searcher, SegmentReader, Term};

use crate::schema::{analyzer, tokens, Fields};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Mode {
    Keystroke,
    Full,
}

#[derive(Default, Debug, Clone)]
pub struct Filters {
    pub top: bool,
    pub elim: bool,
    pub seasons: Vec<u64>,
    pub since: Option<u64>,
    pub schools: Vec<String>,
    pub teams: Vec<String>,
    pub tournaments: Vec<String>,
    pub side: Option<String>,
    pub author: Option<String>,
    pub event: Option<String>,
}

#[derive(Clone, Debug)]
pub struct Weights {
    pub tag: f32,
    pub tags: f32,
    pub heads: f32,
    pub cite: f32,
    pub underlined: f32,
    pub body: f32,
    pub prefix: f32,
    pub alias: f32,
    pub phrase: f32,
    pub prior_teams: f32,
    pub prior_top: f32,
    pub prior_depth: f32,
    pub prior_recent: f32,
}

impl Default for Weights {
    fn default() -> Self {
        Weights {
            tag: 3.0,
            tags: 1.5,
            heads: 2.5,
            cite: 2.5,
            underlined: 1.0,
            body: 0.5,
            prefix: 2.0,
            alias: 0.9,
            phrase: 2.0,
            prior_teams: 0.15,
            prior_top: 0.12,
            prior_depth: 0.04,
            prior_recent: 0.1,
        }
    }
}

/// How many cards by text score are re-ranked.
const CANDIDATES: usize = 200;

const STOP: &[&str] = &[
    "a", "an", "the", "of", "and", "or", "to", "in", "on", "for", "is", "it", "by", "at", "be",
    "as", "with", "from", "that", "this",
];

#[derive(Clone)]
pub struct Engine {
    pub fields: Fields,
    pub(crate) plain: TextAnalyzer,
    pub(crate) stem: TextAnalyzer,
    pub(crate) aliases: HashMap<String, Vec<String>>,
    pub weights: Weights,
    pub current_season: u64,
    /// Learned rankers for full search and for typing, when trained models are present.
    pub models: [Option<std::sync::Arc<crate::ranker::Model>>; 2],
    /// School names as typed (lowercase, spaces removed, plus a few common short forms) to the
    /// caselist's school names, and each school's team codes.
    pub schools: HashMap<String, Vec<String>>,
    pub teams: HashMap<String, Vec<String>>,
}

/// What a query was read as, beyond its words: a school and some of its teams.
#[derive(Clone, Debug, Default)]
pub struct Reading {
    pub text: String,
    pub schools: Vec<String>,
    pub teams: Vec<String>,
    pub label: String,
}

/// "MichiganState" as "Michigan State".
pub fn spaced(name: &str) -> String {
    let mut out = String::new();
    let chars: Vec<char> = name.chars().collect();
    for (i, c) in chars.iter().enumerate() {
        if i > 0 && c.is_uppercase() && (chars[i - 1].is_lowercase() || chars.get(i + 1).is_some_and(|n| n.is_lowercase()) && chars[i - 1].is_uppercase()) {
            out.push(' ');
        }
        out.push(*c);
    }
    out
}

pub struct Hit {
    pub cid: u64,
    pub score: f32,
    /// The text score before the prior, and where the card sits in the index.
    pub text: f32,
    pub addr: tantivy::DocAddress,
}

impl Engine {
    pub fn new(fields: Fields, aliases_txt: &str, current_season: u64) -> Self {
        let mut stem = analyzer(true);
        let mut aliases: HashMap<String, Vec<String>> = HashMap::new();
        for line in aliases_txt.lines() {
            let line = line.split('#').next().unwrap_or("").trim();
            if let Some((k, v)) = line.split_once('=') {
                let alts = tokens(&mut stem, v);
                for key in k.split(',') {
                    aliases.entry(key.trim().to_lowercase()).or_default().extend(alts.iter().cloned());
                }
            }
        }
        Engine {
            fields,
            plain: analyzer(false),
            stem,
            aliases,
            weights: Weights::default(),
            current_season,
            models: [None, None],
            schools: HashMap::new(),
            teams: HashMap::new(),
        }
    }

    fn term(&self, field: Field, text: &str, boost: f32) -> Box<dyn Query> {
        let q = TermQuery::new(Term::from_field_text(field, text), IndexRecordOption::WithFreqs);
        Box::new(BoostQuery::new(Box::new(q), boost))
    }

    /// One query word: its stem in every text field, its expansions a little lower, and
    /// while it is still being typed, its prefix.
    fn word(&mut self, word: &str, partial: bool, mode: Mode) -> Box<dyn Query> {
        let w = self.weights.clone();
        let f = self.fields;
        let stems = tokens(&mut self.stem, word);
        let alts = self.aliases.get(word).cloned().unwrap_or_default();
        let mut text_fields = vec![
            (f.tag, w.tag),
            (f.tags, w.tags),
            (f.heads, w.heads),
            (f.underlined, w.underlined),
        ];
        if mode == Mode::Full {
            text_fields.push((f.body, w.body));
        }
        let mut should: Vec<(Occur, Box<dyn Query>)> = Vec::new();
        // A single typed letter is only a prefix; as a whole word it would match nearly everything.
        if partial && word.chars().count() == 1 {
            text_fields.clear();
        }
        for (field, boost) in &text_fields {
            for s in &stems {
                should.push((Occur::Should, self.term(*field, s, *boost)));
            }
            for a in &alts {
                should.push((Occur::Should, self.term(*field, a, boost * w.alias)));
            }
        }
        should.push((Occur::Should, self.term(f.cite, word, w.cite)));
        if partial {
            should.push((Occur::Should, self.term(f.pfx, word, w.prefix)));
        }
        Box::new(BooleanQuery::new(should))
    }

    fn filters(&self, fl: &Filters) -> Vec<(Occur, Box<dyn Query>)> {
        let f = self.fields;
        let mut out: Vec<(Occur, Box<dyn Query>)> = Vec::new();
        let basic = |t: Term| -> Box<dyn Query> { Box::new(TermQuery::new(t, IndexRecordOption::Basic)) };
        let any_of = |field: Field, vals: &[String]| -> Box<dyn Query> {
            Box::new(BooleanQuery::new(
                vals.iter()
                    .map(|v| (Occur::Should, basic(Term::from_field_text(field, &v.to_lowercase()))))
                    .collect(),
            ))
        };
        if fl.top {
            out.push((Occur::Must, basic(Term::from_field_u64(f.top, 1))));
        }
        if fl.elim {
            out.push((Occur::Must, basic(Term::from_field_u64(f.elim, 1))));
        }
        if !fl.seasons.is_empty() {
            out.push((
                Occur::Must,
                Box::new(BooleanQuery::new(
                    fl.seasons.iter().map(|s| (Occur::Should, basic(Term::from_field_u64(f.season, *s)))).collect(),
                )),
            ));
        }
        if let Some(y) = fl.since {
            out.push((
                Occur::Must,
                Box::new(RangeQuery::new(
                    Bound::Included(Term::from_field_u64(f.year, y)),
                    Bound::Unbounded,
                )),
            ));
        }
        for (field, vals) in [(f.school, &fl.schools), (f.team, &fl.teams), (f.tournament, &fl.tournaments)] {
            if !vals.is_empty() {
                out.push((Occur::Must, any_of(field, vals)));
            }
        }
        for (field, val) in [(f.side, &fl.side), (f.author, &fl.author), (f.event, &fl.event)] {
            if let Some(v) = val {
                out.push((Occur::Must, basic(Term::from_field_text(field, &v.to_lowercase()))));
            }
        }
        out
    }

    /// Every school and team in the caselist, so "emory gy" can be read as Emory GaYo.
    pub fn set_teams(&mut self, pairs: &[(String, String)]) {
        const SHORT: &[(&str, &str)] = &[("wake", "WakeForest"), ("berkeley", "UCBerkeley"), ("cal", "UCBerkeley"),
            ("gtown", "Georgetown"), ("msu", "MichiganState"), ("unt", "NorthTexas"), ("usc", "SouthernCalifornia"),
            ("csulb", "CSULongBeach"), ("utd", "UTD"), ("gmu", "GeorgeMason"), ("nu", "Northwestern")];
        for (school, team) in pairs {
            let key: String = school.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect();
            let e = self.schools.entry(key).or_default();
            if !e.contains(school) {
                e.push(school.clone());
            }
            let t = self.teams.entry(school.clone()).or_default();
            if !t.contains(team) {
                t.push(team.clone());
            }
        }
        // "DartmouthCollege" is also "dartmouth"
        let keys: Vec<(String, Vec<String>)> = self.schools.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
        for (k, v) in keys {
            for suffix in ["college", "university"] {
                if let Some(base) = k.strip_suffix(suffix).filter(|b| b.len() >= 4) {
                    let e = self.schools.entry(base.to_string()).or_default();
                    for s in &v {
                        if !e.contains(s) {
                            e.push(s.clone());
                        }
                    }
                }
            }
        }
        for (short, school) in SHORT {
            if self.teams.contains_key(*school) {
                self.schools.entry(short.to_string()).or_insert_with(|| vec![school.to_string()]);
            }
        }
    }

    /// Reads a school, and a team by its code or its debaters' initials, out of a query:
    /// "emory gy" is Emory's GaYo, "emory gayo" too, "emory g" while typing is every Emory team
    /// whose code starts with G. A school alone counts only when it is the whole query, so
    /// "texas v johnson" stays a text search.
    pub fn interpret(&self, q: &str) -> Reading {
        let words: Vec<&str> = q.split_whitespace().collect();
        let typing = !q.ends_with(char::is_whitespace);
        let norm = |w: &str| w.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect::<String>();
        let plain = Reading { text: q.to_string(), ..Default::default() };
        for i in 0..words.len() {
            for span in [2usize, 1] {
                if i + span > words.len() {
                    continue;
                }
                let key: String = words[i..i + span].iter().map(|w| norm(w)).collect();
                let Some(schools) = self.schools.get(&key) else { continue };
                let rest_at = i + span;
                let mut teams: Vec<String> = Vec::new();
                let mut used = span;
                if let Some(next) = words.get(rest_at) {
                    let n = norm(next);
                    let last = rest_at == words.len() - 1;
                    for s in schools {
                        for code in self.teams.get(s).into_iter().flatten() {
                            let c = code.to_lowercase();
                            let initials: String = c.chars().step_by(2).take(2).collect();
                            let hit = if n.len() == 4 { c == n }
                                else if n.len() <= 2 && last && typing { initials.starts_with(&n) || c.starts_with(&n) }
                                else if n.len() == 2 { initials == n || c.starts_with(&n) }
                                else { n.len() == 3 && last && typing && c.starts_with(&n) };
                            if hit && !n.is_empty() {
                                teams.push(format!("{s} {code}"));
                            }
                        }
                    }
                    if !teams.is_empty() {
                        used += 1;
                    }
                }
                let rest: Vec<&str> = words[..i].iter().chain(words[i + used..].iter()).copied().collect();
                if teams.is_empty() && !rest.is_empty() {
                    continue;
                }
                let mut text = rest.join(" ");
                if !typing && !text.is_empty() {
                    text.push(' ');
                }
                let label = if teams.is_empty() {
                    schools.iter().map(|s| spaced(s)).collect::<Vec<_>>().join(", ")
                } else {
                    let codes: Vec<&str> = teams.iter().map(|t| t.rsplit(' ').next().unwrap_or("")).collect();
                    format!("{} {}", spaced(&schools[0]), codes.join(", "))
                };
                return Reading { text, schools: if teams.is_empty() { schools.clone() } else { vec![] }, teams, label };
            }
        }
        plain
    }

    pub fn query(&mut self, q: &str, mode: Mode, fl: &Filters, all_words: bool) -> Option<Box<dyn Query>> {
        let words = tokens(&mut self.plain, q);
        if words.is_empty() {
            // Only filters ("emory gy"): every card they allow, ranked by the prior alone.
            let clauses = self.filters(fl);
            return (!clauses.is_empty()).then(|| Box::new(BooleanQuery::new(clauses)) as Box<dyn Query>);
        }
        let typing = mode == Mode::Keystroke && !q.ends_with(char::is_whitespace);
        let only_stop = words.iter().all(|w| STOP.contains(&w.as_str()));
        let mut clauses = self.filters(fl);
        let n = words.len();
        for (i, w) in words.iter().enumerate() {
            let partial = typing && i == n - 1;
            // Stopwords add nothing but long posting lists, unless they are all there is.
            if STOP.contains(&w.as_str()) && !only_stop && !partial {
                continue;
            }
            let occur = if all_words { Occur::Must } else { Occur::Should };
            clauses.push((occur, self.word(w, partial, mode)));
        }
        // The words together, in order, in a tag or heading ("cap k" as a block titled Cap K):
        // a bonus on top of each word matching on its own.
        let content: Vec<&String> = words.iter().filter(|w| !STOP.contains(&w.as_str())).collect();
        if content.len() >= 2 {
            let mut stems: Vec<String> = Vec::new();
            for (i, w) in content.iter().enumerate() {
                if typing && i == content.len() - 1 {
                    stems.push(w.to_string());
                } else {
                    stems.extend(tokens(&mut self.stem, w));
                }
            }
            let f = self.fields;
            for (field, boost) in [(f.heads, 1.25), (f.tag, 1.0), (f.tags, 0.75)] {
                let terms: Vec<Term> = stems.iter().map(|s| Term::from_field_text(field, s)).collect();
                let q: Box<dyn Query> = if typing {
                    Box::new(PhrasePrefixQuery::new(terms))
                } else {
                    Box::new(PhraseQuery::new(terms))
                };
                clauses.push((Occur::Should, Box::new(BoostQuery::new(q, self.weights.phrase * boost))));
            }
        }
        Some(Box::new(BooleanQuery::new(clauses)))
    }

    /// The prior a card's text score is multiplied by: more teams, top teams, deeper elims
    /// and the current season all raise it a little.
    fn prior_fn(&self) -> impl Fn(&SegmentReader) -> Box<dyn Fn(DocId, Score) -> Score> + Send + Sync + Clone {
        let w = self.weights.clone();
        let current = self.current_season;
        move |seg: &SegmentReader| {
            let ff = seg.fast_fields();
            let col = |n: &str| ff.u64(n).expect(n).first_or_default_col(0);
            let (teams, top, depth, last) = (col("n_teams"), col("top_teams"), col("max_depth"), col("last_season"));
            let w = w.clone();
            Box::new(move |doc: DocId, score: Score| {
                let prior = 1.0
                    + w.prior_teams * (teams.get_val(doc) as f32).ln_1p()
                    + w.prior_top * (top.get_val(doc).min(4) as f32)
                    + w.prior_depth * depth.get_val(doc) as f32
                    + if last.get_val(doc) >= current { w.prior_recent } else { 0.0 };
                score * prior
            })
        }
    }

    /// The top `limit` cards. With `rerank` and a trained model for the mode, the model re-orders
    /// the candidate pool it was trained on (the first `pool_size` by text score and prior).
    pub fn search(&mut self, searcher: &Searcher, q: &str, mode: Mode, fl: &Filters, limit: usize, rerank: bool) -> tantivy::Result<Vec<Hit>> {
        let model = if rerank && !tokens(&mut self.plain, q).is_empty() { self.models[(mode == Mode::Keystroke) as usize].clone() } else { None };
        let want = if model.is_some() { limit.max(crate::features::pool_size(mode)) } else { limit };
        let mut hits = self.run(searcher, q, mode, fl, want, true)?;
        // Too few with every word required: fill in with cards that match most words.
        if hits.len() < want / 2 && tokens(&mut self.plain, q).len() > 1 {
            let seen: std::collections::HashSet<u64> = hits.iter().map(|h| h.cid).collect();
            let more = self.run(searcher, q, mode, fl, want, false)?;
            hits.extend(more.into_iter().filter(|h| !seen.contains(&h.cid)).take(want - hits.len()));
        }
        if let Some(m) = model {
            hits.truncate(crate::features::pool_size(mode));
            let v = crate::features::vectors(self, searcher, q, &hits)?;
            for (h, x) in hits.iter_mut().zip(&v) {
                h.score = m.predict(x);
            }
            hits.sort_by(|a, b| b.score.total_cmp(&a.score));
        }
        hits.truncate(limit);
        Ok(hits)
    }

    pub(crate) fn run(&mut self, searcher: &Searcher, q: &str, mode: Mode, fl: &Filters, limit: usize, all: bool) -> tantivy::Result<Vec<Hit>> {
        let Some(query) = self.query(q, mode, fl, all) else { return Ok(vec![]) };
        if tokens(&mut self.plain, q).is_empty() {
            // Browsing by filters alone: no text score to cut candidates by, so the prior ranks
            // everything the filters allow.
            let prior = self.prior_fn();
            let collector = TopDocs::with_limit(limit).tweak_score(move |seg: &SegmentReader| {
                let f = prior(seg);
                move |doc: DocId, score: Score| f(doc, score)
            });
            let mut out = Vec::new();
            for (score, addr) in searcher.search(&*query, &collector)? {
                let cid = searcher.segment_reader(addr.segment_ord).fast_fields().u64("cid")?.first(addr.doc_id).unwrap_or(0);
                out.push(Hit { cid, score, text: 1.0, addr });
            }
            return Ok(out);
        }
        // Candidates by text score alone, which lets the index skip whole blocks, then the
        // prior re-ranks them. The learned ranker slots in at the same place.
        let top = searcher.search(&*query, &TopDocs::with_limit(CANDIDATES.max(limit)))?;
        let prior = self.prior_fn();
        let mut segs: HashMap<u32, (Box<dyn Fn(DocId, Score) -> Score>, tantivy::columnar::Column<u64>)> = HashMap::new();
        let mut out = Vec::with_capacity(top.len());
        for (score, addr) in top {
            if !segs.contains_key(&addr.segment_ord) {
                let seg = searcher.segment_reader(addr.segment_ord);
                segs.insert(addr.segment_ord, (prior(seg), seg.fast_fields().u64("cid")?));
            }
            let (f, cid) = &segs[&addr.segment_ord];
            out.push(Hit { cid: cid.first(addr.doc_id).unwrap_or(0), score: f(addr.doc_id, score), text: score, addr });
        }
        out.sort_by(|a, b| b.score.total_cmp(&a.score));
        out.truncate(limit);
        Ok(out)
    }
}
