//! cardsearch: index the card database and serve search over HTTP.
//!
//!   cardsearch index --db data/cards.db --out data/index
//!   cardsearch serve --db data/cards.db --index data/index --port 8080
//!   cardsearch query --db data/cards.db --index data/index "cap k"

mod api;
mod features;
mod indexer;
mod ranker;
mod schema;
mod search;

use std::path::PathBuf;

fn arg(args: &[String], name: &str, default: &str) -> String {
    args.iter()
        .position(|a| a == name)
        .and_then(|i| args.get(i + 1).cloned())
        .unwrap_or_else(|| default.to_string())
}

fn main() -> anyhow::Result<()> {
    let args: Vec<String> = std::env::args().collect();
    let db = PathBuf::from(arg(&args, "--db", "data/cards.db"));
    let index = PathBuf::from(arg(&args, "--index", "data/index"));
    match args.get(1).map(String::as_str) {
        Some("index") => indexer::run(&db, &PathBuf::from(arg(&args, "--out", "data/index"))),
        Some("serve") => {
            let port: u16 = arg(&args, "--port", "8080").parse()?;
            let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build()?;
            rt.block_on(api::serve(db, index, port))
        }
        Some("query") => {
            let q = args.last().cloned().unwrap_or_default();
            api::cli_query(db, index, &q)
        }
        _ => {
            eprintln!("usage: cardsearch index|serve|query [--db PATH] [--index PATH] [--out PATH] [--port N]");
            Ok(())
        }
    }
}
