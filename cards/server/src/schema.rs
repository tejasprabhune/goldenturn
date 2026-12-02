//! The index schema and the text analyzers shared by the indexer and the searcher.

use tantivy::schema::{
    Field, IndexRecordOption, NumericOptions, Schema, TextFieldIndexing, TextOptions, FAST,
    INDEXED, STRING,
};
use tantivy::tokenizer::{
    AsciiFoldingFilter, Language, LowerCaser, RemoveLongFilter, SimpleTokenizer, Stemmer,
    TextAnalyzer,
};
use tantivy::Index;

pub const STEMMED: &str = "en_stem";
pub const PLAIN: &str = "en_plain";

#[derive(Clone, Copy)]
pub struct Fields {
    pub cid: Field,
    pub tag: Field,
    pub tags: Field,
    pub heads: Field,
    pub cite: Field,
    pub underlined: Field,
    pub body: Field,
    pub pfx: Field,
    pub season: Field,
    pub last_season: Field,
    pub event: Field,
    pub school: Field,
    pub team: Field,
    pub tournament: Field,
    pub side: Field,
    pub author: Field,
    pub year: Field,
    pub top: Field,
    pub elim: Field,
    pub n_teams: Field,
    pub top_teams: Field,
    pub max_depth: Field,
    pub n_readings: Field,
    pub neg_share: Field,
    pub answer_share: Field,
    pub aff_speech_share: Field,
}

fn text(tokenizer: &str, positions: bool) -> TextOptions {
    let rec = if positions { IndexRecordOption::WithFreqsAndPositions } else { IndexRecordOption::WithFreqs };
    TextOptions::default()
        .set_indexing_options(TextFieldIndexing::default().set_tokenizer(tokenizer).set_index_option(rec))
}

pub fn build() -> (Schema, Fields) {
    let mut s = Schema::builder();
    let num = || NumericOptions::default().set_indexed().set_fast();
    let f = Fields {
        cid: s.add_u64_field("cid", FAST),
        tag: s.add_text_field("tag", text(STEMMED, true)),
        tags: s.add_text_field("tags", text(STEMMED, true)),
        heads: s.add_text_field("heads", text(STEMMED, true)),
        cite: s.add_text_field("cite", text(PLAIN, false)),
        underlined: s.add_text_field("underlined", text(STEMMED, false)),
        body: s.add_text_field("body", text(STEMMED, false)),
        pfx: s.add_text_field("pfx", text(PLAIN, false)),
        season: s.add_u64_field("season", INDEXED),
        last_season: s.add_u64_field("last_season", num()),
        event: s.add_text_field("event", STRING),
        school: s.add_text_field("school", STRING),
        team: s.add_text_field("team", STRING),
        tournament: s.add_text_field("tournament", STRING),
        side: s.add_text_field("side", STRING),
        author: s.add_text_field("author", STRING),
        year: s.add_u64_field("year", num()),
        top: s.add_u64_field("top", num()),
        elim: s.add_u64_field("elim", num()),
        n_teams: s.add_u64_field("n_teams", num()),
        top_teams: s.add_u64_field("top_teams", num()),
        max_depth: s.add_u64_field("max_depth", num()),
        n_readings: s.add_u64_field("n_readings", num()),
        neg_share: s.add_u64_field("neg_share", num()),
        answer_share: s.add_u64_field("answer_share", num()),
        aff_speech_share: s.add_u64_field("aff_speech_share", num()),
    };
    (s.build(), f)
}

pub fn analyzer(stem: bool) -> TextAnalyzer {
    let b = TextAnalyzer::builder(SimpleTokenizer::default())
        .filter(RemoveLongFilter::limit(40))
        .filter(LowerCaser)
        .filter(AsciiFoldingFilter);
    if stem {
        b.filter(Stemmer::new(Language::English)).build()
    } else {
        b.build()
    }
}

pub fn register(index: &Index) {
    index.tokenizers().register(STEMMED, analyzer(true));
    index.tokenizers().register(PLAIN, analyzer(false));
}

pub fn fields_of(schema: &Schema) -> Fields {
    let g = |n: &str| schema.get_field(n).expect(n);
    Fields {
        cid: g("cid"),
        tag: g("tag"),
        tags: g("tags"),
        heads: g("heads"),
        cite: g("cite"),
        underlined: g("underlined"),
        body: g("body"),
        pfx: g("pfx"),
        season: g("season"),
        last_season: g("last_season"),
        event: g("event"),
        school: g("school"),
        team: g("team"),
        tournament: g("tournament"),
        side: g("side"),
        author: g("author"),
        year: g("year"),
        top: g("top"),
        elim: g("elim"),
        n_teams: g("n_teams"),
        top_teams: g("top_teams"),
        max_depth: g("max_depth"),
        n_readings: g("n_readings"),
        neg_share: g("neg_share"),
        answer_share: g("answer_share"),
        aff_speech_share: g("aff_speech_share"),
    }
}

/// Tokens of `text` through an analyzer: what the index stores for it.
pub fn tokens(a: &mut TextAnalyzer, text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut ts = a.token_stream(text);
    while ts.advance() {
        out.push(ts.token().text.clone());
    }
    out
}
