//! Feature vectors for (query, candidate) pairs: what the learned ranker scores and what the
//! teacher's labels train it on. One function computes them for both, so training and serving
//! cannot drift apart.
//!
//! Each text field is scored on its own (every query word OR'd), so the model can weigh a tag
//! match against a body match; those scores are read only for the candidates, by seeking to them
//! in each field's postings. The rest are the card's priors and where it was read.

use std::collections::HashMap;

use tantivy::query::{BooleanQuery, EnableScoring, Occur, PhraseQuery, Query, TermQuery};
use tantivy::schema::{Field, IndexRecordOption};
use tantivy::{DocSet, Score, Searcher, Term, TERMINATED};

use crate::schema::tokens;
use crate::search::{Engine, Filters, Hit, Mode};

pub const NAMES: &[&str] = &[
    "score", "text", "rank", "text_frac", "tag", "tags", "heads", "cite", "underlined", "body",
    "pfx", "alias", "phrase_heads", "phrase_tag", "n_teams", "top_teams", "max_depth", "recent",
    "elim", "year", "q_words", "n_readings", "neg_share", "answer_share", "aff_speech_share",
    "q_answer",
];

/// Candidates a model re-orders: the pool its training rows came from.
pub fn pool_size(mode: Mode) -> usize {
    match mode {
        Mode::Full => 50,
        Mode::Keystroke => 30,
    }
}

fn field_query(engine: &mut Engine, words: &[String], field: Field, stem: bool, aliases: bool) -> Option<Box<dyn Query>> {
    let mut should: Vec<(Occur, Box<dyn Query>)> = Vec::new();
    for w in words {
        let terms = if aliases {
            engine.aliases.get(w).cloned().unwrap_or_default()
        } else if stem {
            tokens(&mut engine.stem, w)
        } else {
            vec![w.clone()]
        };
        for t in terms {
            should.push((Occur::Should, Box::new(TermQuery::new(Term::from_field_text(field, &t), IndexRecordOption::WithFreqs))));
        }
    }
    (!should.is_empty()).then(|| Box::new(BooleanQuery::new(should)) as Box<dyn Query>)
}

/// The query's score for each hit, 0 where it does not match: per segment, the hits' doc ids in
/// order, each one sought in the query's scorer.
fn scores_at(searcher: &Searcher, q: Option<Box<dyn Query>>, hits: &[Hit]) -> tantivy::Result<Vec<f32>> {
    let mut out = vec![0.0f32; hits.len()];
    let Some(q) = q else { return Ok(out) };
    let weight = q.weight(EnableScoring::enabled_from_searcher(searcher))?;
    let mut by_seg: HashMap<u32, Vec<(u32, usize)>> = HashMap::new();
    for (i, h) in hits.iter().enumerate() {
        by_seg.entry(h.addr.segment_ord).or_default().push((h.addr.doc_id, i));
    }
    for (seg, mut docs) in by_seg {
        docs.sort_unstable();
        let mut scorer = weight.scorer(searcher.segment_reader(seg), 1.0)?;
        for (doc, i) in docs {
            let mut at = scorer.doc();
            if at < doc && at != TERMINATED {
                at = scorer.seek(doc);
            }
            if at == doc {
                out[i] = scorer.score() as Score;
            }
        }
    }
    Ok(out)
}

pub fn vectors(engine: &mut Engine, searcher: &Searcher, q: &str, hits: &[Hit]) -> tantivy::Result<Vec<Vec<f32>>> {
    let words: Vec<String> = tokens(&mut engine.plain, q);
    let f = engine.fields;
    let mut per: Vec<Vec<f32>> = Vec::new();
    for (field, stem) in [(f.tag, true), (f.tags, true), (f.heads, true), (f.cite, false), (f.underlined, true), (f.body, true), (f.pfx, false)] {
        let fq = field_query(engine, &words, field, stem, false);
        per.push(scores_at(searcher, fq, hits)?);
    }
    let aq = field_query(engine, &words, f.tag, true, true);
    per.push(scores_at(searcher, aq, hits)?);
    let stems: Vec<String> = words.iter().flat_map(|w| tokens(&mut engine.stem, w)).collect();
    for field in [f.heads, f.tag] {
        let pq: Option<Box<dyn Query>> = (stems.len() >= 2).then(|| {
            Box::new(PhraseQuery::new(stems.iter().map(|s| Term::from_field_text(field, s)).collect())) as Box<dyn Query>
        });
        per.push(scores_at(searcher, pq, hits)?);
    }
    // Whether the query itself asks for answers ("at wilderson", "no war", "heg bad").
    let q_answer = words.iter().any(|w| ["at", "a2", "no", "not", "bad", "answers", "answer", "turn", "turns", "doesn", "fails", "wrong"].contains(&w.as_str())) as u8 as f32;
    let best = hits.iter().map(|h| h.text).fold(f32::MIN, f32::max).max(1e-6);
    let mut out = Vec::with_capacity(hits.len());
    for (rank, h) in hits.iter().enumerate() {
        let seg = searcher.segment_reader(h.addr.segment_ord);
        let ff = seg.fast_fields();
        let get = |n: &str| ff.u64(n).ok().and_then(|c| c.first(h.addr.doc_id)).unwrap_or(0) as f32;
        let mut v = vec![h.score, h.text, rank as f32, h.text / best];
        v.extend(per.iter().map(|s| s[rank]));
        v.extend([
            get("n_teams"), get("top_teams"), get("max_depth"),
            (get("last_season") as u64 >= engine.current_season) as u8 as f32,
            get("elim"), get("year"), words.len() as f32,
            get("n_readings"), get("neg_share"), get("answer_share"), get("aff_speech_share"),
            q_answer,
        ]);
        out.push(v);
    }
    Ok(out)
}

/// Training rows: the pool the model will re-order, with its feature vectors.
pub fn features(engine: &mut Engine, searcher: &Searcher, q: &str, mode: Mode, fl: &Filters, limit: usize)
    -> tantivy::Result<Vec<(u64, Vec<f32>)>> {
    let hits = engine.search(searcher, q, mode, fl, limit, false)?;
    let v = vectors(engine, searcher, q, &hits)?;
    Ok(hits.iter().map(|h| h.cid).zip(v).collect())
}
