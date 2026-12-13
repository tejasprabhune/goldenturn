# Card search: plan

Scope for v1: NDT-CEDA, seasons 2025-26 and 2026-27, from the opencaselist weekly bulk zips.

## 1. What the data actually looks like (measured 2026-12-02)

| | 2026-27 (to Dec 1) | 2025-26 (full) | both |
|---|---|---|---|
| zip size | 0.93 GB | 1.85 GB | 2.8 GB |
| .docx files | 3,779 | 6,819 | 10,598 |
| teams with docs | 345 | 420 | |
| card readings (Heading 4 tag + body of 200+ chars) | 122,045 | 191,484 | 313,529 |
| distinct card bodies (exact hash) | 36,535 | 52,024 | about 88,000 |
| distinct body text | 226 MB | 347 MB | about 570 MB |
| median card body | 4.2k chars | 4.7k chars | |

Things this tells us:

- **The corpus is small today but will grow a lot.** About 90k distinct cards now, fewer once near-duplicates are merged, which fits in about 1 GB of RAM. More events (HS policy, LD, parli), every past season and weekly growth will push this up by 10 to 100 times. Section 3 designs for that from day one. **At today's size, network round trip, not search, is the main limit on the 70 ms target.**
- **Each card is read 3.5 times on average, and popular ones over 100 times.** Treat a card as a cluster of readings. Who read it, how often and how deep in elims is our strongest quality signal, and we get it for free.
  - It feeds ranking silently. Result rows never print it.
  - People see it only if they open a card's **Data** panel (section 8).
- **Metadata comes only from file paths.** The path is `ndtceda26/{School}/{TeamCode}/{School}-{Team}-{Aff|Neg}-{Tournament}-{Round}.docx`.
  - Round names are clean (`Round-N`, `Doubles`, `Octas`, `Quarters`, `Semis`, `Finals`, plus 153 `All-Tournaments-All-Rounds` files).
  - Tournament names are messy (`04---Wake`, `1.-Northwestern`, `Owen-L-Coon-Memorial-Debates-at-Northwestern`), so they need an alias table.
- **The heading path is curated, free topic data.** Most docs follow Verbatim styles (Heading1 pocket, Heading2 hat, Heading3 block, Heading4 tag, `StyleUnderline`, `Emphasis`, `Style13ptBold` for cites). The H1 to H3 path above each card reads like `1NC>OFF>Reunification DA>Link` or `2NC>Cap K>Alt`. That label is what makes "cap k" findable.
- **Top teams can be found from the data.** Ranked by elim docs, 2026-27 has Michigan BaSo 13, Kansas OwUl 11, Michigan EsSh 11, Emory GaYo 10, Emory StYa 10 and Michigan ChSh 10. 2025-26 has CSULB OrMe 25, Emory GaSo 25, Michigan BaPa 24 and Georgetown AgCo 24.
- **Parsing is cheap.** One docx parses in about 12 ms in plain Python, so a full re-ingest of both seasons takes about 2 minutes on 4 cores.

## 2. Architecture

```
opencaselist weekly zip ──► ingest (Python, batch, weekly cron)
                              ├─ parse docx → cards (CardMirror-compatible JSON + plain text + runs)
                              ├─ dedupe → card clusters, readings, priors
                              ├─ cite → author/year/qualifications
                              ├─ heading paths → argument concepts (alias table)
                              ├─ embeddings (Modal GPU, offline)
                              └─ writes: index bundle (one versioned dir) + per-card/per-doc blobs

index bundle ──► search server (one Rust binary, everything in RAM)
                   axum HTTP/2 + tantivy (BM25F, prefix) + HNSW (int8) + ONNX query encoder
                   + GBDT ranker + roaring-bitmap facet filters
                 deployed in 3 US regions behind one anycast address

blobs (original docx, card JSON, doc JSON) ──► object storage + CDN (immutable, content-hashed URLs)

browser ──► static shell (Astro), < 40 KB JS for search
            card viewer (CardMirror schema, read mode), lazy, prefetched while idle
            cart + docx writer, client-side
```

**Why custom Rust and not Algolia, Typesense or Meilisearch:**

- Ranking is the product. We need our own features (concept match, reading priors, learned ranker), and hosted engines only let us reorder by a few numeric attributes.
- At 90k docs a custom server answers in 1 to 3 ms, has no per-query bill, and keeps the cards on our infrastructure, as asked.
- In week 1 I'll stand up a Typesense baseline anyway, so we have a speed and relevance yardstick to beat.

## 3. Scale: built for 10 to 100 times today's data

| | today | 10x (all events, all seasons) | 100x |
|---|---|---|---|
| distinct cards | 90k | about 1M | about 10M |
| text | 0.6 GB | 6 GB | 60 GB |
| int8 vectors (384 dims) | 35 MB | 0.4 GB | 4 GB |
| original docx | 3 GB | 30 GB | 300 GB |

- **Storage.** Original docx files, card JSON and doc JSON live in object storage behind the CDN, keyed by content hash. That side grows without design changes.
- **Indexes are memory-mapped segments, not one in-RAM blob.**
  - Tantivy segments and the HNSW graph are opened with mmap, so a server holds a much bigger index than its RAM and the hot part stays in page cache.
  - Each weekly ingest adds new segments and merges in the background. A season is never rebuilt from scratch.
- **Two tiers of index.**
  - The **keystroke index** holds only what previews need: tag, heading path, cite, concept, the first 300 body characters, priors and filter bitmaps. That is about 1 KB per card, so 10M cards is about 10 GB.
  - The **full index** holds whole bodies and vectors.
  - The keystroke tier keeps its latency as the full index grows.
- **Sharding when one machine stops being enough.** Around the 10x mark, split by event and season.
  - A query fans out to shards in parallel and merges the top results.
  - Filters such as "NDT-CEDA, since 2025" skip shards entirely, which most queries have.
  - Container Apps per shard group, all in the same regions, keep the fan-out inside one data centre (under 2 ms).
- **Latency checks run against synthetic 10x and 100x corpora** (real cards resampled with perturbed text), not only today's data, so a regression shows up before the data does.
- **Ingest scales out.** Parsing is about 12 ms per doc. It moves to Container Apps jobs or Modal, one worker per zip shard, when one machine takes too long.

## 4. Ingest and the card model

1. **Parse.** Use our own OOXML walker. CardMirror's style mapping (`src/ooxml/styles.ts`, `legacy-styles.ts`) is the reference for which styles mean what, including older templates: "Tags", "Cites", "Debate Underline", direct `w:u` in headings, and so on.
   - Each card records: tag, cite paragraph, body runs with underline, emphasis and highlight marks, H1 to H3 path, and position in the doc.
   - Output CardMirror-schema JSON. Then the viewer and the docx export share one representation, and "open in CardMirror" is lossless.
2. **Dedupe.**
   - Exact hash on normalized body text.
   - MinHash/LSH near-duplicate clustering, so recuts with different underlining fold into the same cluster.
   - The cluster keeps every reading (team, school, side, tournament, round, season, doc, position). Its displayed version is the best reading: from a top team, a late elim, the most recent, and cleanly formatted.
3. **Cites.** Parse the `Style13ptBold` run into an author surname and a 2- or 4-digit year. The rest of the cite paragraph gives qualifications, publication, date and URL. Author names are normalized into a facet with autocomplete.
4. **Concepts.** This is the key to "intelligent" search.
   - Collect every H2/H3 heading string (thousands of distinct ones, heavily repeated).
   - Cluster them with embeddings and string similarity.
   - Have Claude name each cluster as a canonical argument with aliases. For example, `capitalism K` gets "cap k", "cap", "neolib K", "Marx", "communism alt". `afropessimism` gets "afropess", "Wilderson", "social death", "anti-blackness K".
   - Each card gets concept labels from its headings and its role (link, impact, alt, framework, answer-to).
   - **Heading paths are shown raw** (`1NC > OFF > Cap K---1NC`), as in CardMirror's navigation pane, since that's what debaters are used to. A normalized form is kept behind the scenes only for concept matching and ranking. Real examples from the Emory GaSo Kentucky quarters doc:
     - `Wiki---Kentucky---Quarters > OFF > 1NC`, where the block's first tag is the shell title `Cap K.`: argument **Capitalism K**, speech **1NC**.
     - `2NC---Patterson---Quarters > Cap K > Kick---2NC`: argument **Capitalism K**, part **Kick**, speech **2NC**.
     - `1NR---Kentucky---Quarters > Article II > Impact OV---2NC`: argument **Article II DA**, part **Impact overview**, speech **2NC**.
     - The rules: split on `---`. Speech tokens (1AC to 2AR) become the speech. Tournament, round and opponent tokens and words like `Wiki`, `OFF`, `ON` and `Block` are dropped. A bare speech label takes its name from the shell title under it. What remains maps through the alias table.
   - The alias table is a hand-editable file, so it stays fixable without retraining.
5. **Priors per cluster.** Computed once:
   - distinct teams reading the card, top-team readings, elim readings, weighted by round depth
   - recency of last reading
   - share of the card highlighted, card length
   - cite completeness: author, qualifications, date, URL
6. **Top teams.** Two parts, both editable in `top_teams.yaml`:
   - automatic: a weighted elim score per team-season (finals > semis > quarters > octas > doubles), with a threshold
   - a curated list that seeds Emory GaYo (26), Emory GaSo (25) and the Michigan teams with late elim docs: BaSo, EsSh and ChSh in 26, BaPa and ShSh in 25
7. **Incremental runs.** Each weekly zip is diffed by docx content hash, so only changed docs are re-parsed. The bundle is versioned and servers hot-swap it.

## 5. Search

### 5a. Keystroke tier: target under 70 ms from keystroke to painted previews, p95

| step | budget |
|---|---|
| input event → request on an open HTTP/2 connection (no debounce; the previous request is aborted) | 1 ms |
| network round trip to the nearest of 3 US regions | 15-35 ms |
| server: parse, lexical prefix search, static-embedding ANN, filters, cheap scoring of the top 50, serialization | 2-5 ms |
| JSON (about 6 KB for 20 previews) → DOM patch of a fixed-height list | 3-6 ms |
| **total** | **about 25-50 ms** |

- **Retrieval.**
  - BM25F over tag, heading path, cite/author and the first 300 chars of the body, with the last token treated as a prefix.
  - A concept-alias lookup, so "cap k" hits the concept, not the letter k.
  - A static (model2vec-style) query embedding, at well under 1 ms, into the HNSW index.
- **Scoring.** A linear blend of lexical score, concept match, embedding similarity and priors. Learned in 5c, but kept cheap enough for every keystroke.
- **Preview payload.** Normalized argument, role and speech; tag; short cite; a snippet of the underlined text with the highlighted words marked; and card id. No reading counts: those stay in the Data panel. The 3 highest results also carry their full card JSON (about 3-8 KB each), so clicking one renders with no fetch.
- **Client tricks.**
  - While a request is in flight, the previous results are re-filtered locally against the new prefix, so the list never blanks.
  - A small LRU cache of query → results makes backspacing free.
  - `preconnect` and a warm keep-alive connection.

### 5b. Full search on Enter or a pause of 300 ms+: target under 1 s, aiming for about 300 ms

1. Query understanding: concept and alias resolution, author detection ("Wilderson 10"), filter phrases ("since 2025", "emory"), and spelling correction from the corpus vocabulary.
2. Hybrid candidates (about 300): BM25F over all fields including the full body, plus dense ANN using a transformer query encoder fine-tuned on our corpus (about 5 ms on CPU), plus concept members.
3. A GBDT ranker (LambdaMART) over about 40 features. It takes under 1 ms for 300 candidates, in-process.
4. Optionally, a small cross-encoder reranks the top 30 (about 100-250 ms on CPU). We keep it only if it measurably beats the GBDT alone.
5. Results are grouped by cluster, with a "read by N teams" expander.

**Embeddings.**
- Start from a small open embedder.
- Fine-tune it contrastively on pairs the corpus gives us for free: (tag → body), (heading path → card), and (alias → concept member). Off-the-shelf models don't know "T-USFG", "heg good" or "spark"; these pairs teach it.
- Distill the fine-tuned model into the static keystroke model.
- Card vectors are computed once on Modal. 90k × 384 dims × int8 is about 35 MB.

### 5c. Learning to rank, with an LLM teacher (your idea 1)

1. **Query set.** About 1,500 queries:
   - concept aliases ("cap k", "afropess", "extinction", "heg good", "states cp", "condo bad")
   - frequent heading and tag phrases
   - author queries
   - topic-specific queries mined from this year's 1ACs
   - LLM-written realistic variants: typos, shorthand, "ext outweighs"
   - 20% held out as test
2. **Pools.** For each query, the union of the top 30 from BM25, dense and concept retrieval, about 60 clusters.
3. **Teacher.**
   - Claude grades each (query, card) pair 0-3 on intent match and card quality (warrants, recency, highlighting, qualifications), with a written rationale, through the Batch API.
   - Model: `gpt-6.2-astra` on Azure AI Foundry, one call per query with the whole pool, reasoning effort high.
   - Pilot cost: 126 queries took 1.7M input and 0.3M output tokens, about 45 seconds per query, 12 in parallel.
   - Pilot first on 50 queries, which costs a few dollars.
4. **Calibration.** You (or another debater) label 30 queries blind, and we measure agreement with the teacher before trusting it at scale.
5. **Student.** LightGBM LambdaMART on the features from 5b, measured by NDCG@10 on the held-out test set. The same labels also tune the keystroke blend.
6. **Click logging** once live. It is anonymous: query, shown ids, clicked id, added to cart, downloaded. Over time this becomes a second, real label source.

### 5d. Filters

Filters are roaring bitmaps over clusters, intersected before scoring, so they add less than 1 ms. A cluster matches if any of its readings matches.

- top teams, late elims only
- school, team
- author (autocomplete)
- event (NDT-CEDA for now, kept as a field so HS policy, LD and parli can come later)
- season, "since year X"
- side, tournament, round depth
- concept

## 6. Viewing cards and CardMirror

License settled: you're building this with CardMirror's author and the site is free, so we can fork or, better, upstream a viewer entry point into CardMirror itself.

What I found: CardMirror is a big, single-module app (about 150k lines). Its full build is about 426 KB of gzipped JS plus a 3.1 MB CRDT wasm, spellcheck and language detection. It has no embed API. **Embedding it whole cannot load in under 50 ms.** Its core (schema, `fromDocx`, `toDocx`) does run headless, and it has a read mode and jump-to-heading.

The plan, ideally landed upstream so both projects share it:

- **Viewer bundle.** CardMirror's schema, node views and CSS with prosemirror-model/state/view, in read mode, with no CRDT, spellcheck or AI. That is about 60-80 KB gzipped. It is preloaded during idle after first paint and cached by a service worker. Target: card or doc render in under 50 ms after click, measured.
- **Card view.** Server-rendered HTML for the first paint (0 JS needed, under 16 ms), upgraded to the ProseMirror view in the background.
- **Focus in document.** The doc JSON is a content-hashed immutable blob: CDN-cached and prefetched on hover or arrow focus.
  - The cards around the target render first and the view scrolls to the card's heading anchor.
  - The rest renders progressively with `content-visibility: auto`, which is CardMirror's own trick.
- **Open in CardMirror.** A link to the full editor with the doc, or a `.cmir`/`.docx` handoff. It loads on demand and is never on the hot path.

## 7. Downloads and cart

- **Full doc.** The original `.docx` from storage, through the CDN.
- **Single card.** Built client-side from the card JSON: canonical Verbatim `styles.xml` plus the card's paragraphs, zipped with fflate (about 8 KB). It takes under 20 ms and needs no server.
  - Same output as CardMirror's `toDocx`, so formatting matches.
- **Cart.** Kept in localStorage and synced to an account later if wanted.
  - The cart is a plain list in the order cards were added. Each item has a remove button, and there is one Download button.
  - The download has one standard format: each card as it was cut, with tag, full cite and body, in cart order. There are no options; people edit the docx afterwards.

## 8. The Data panel (opt-in)

- **Nothing about readings appears until someone clicks Data** on a card, in search or in the document view. The choice is remembered per user.
- It follows a short set of chart rules:
  - **Figure strip.** Up to four figures, each a quiet 13 px label over a 20 px value in tabular figures, in one bordered strip: Readings, Teams, Elim readings, Deepest round.
  - **One chart, one question.** "Readings per tournament" is stacked bars, prelims in `--ui-chart-1` (cyan) and elims in `--ui-chart-2` (amber), in that fixed order.
    - Bars use a 2 px gap with 2 px rounded tops.
    - One y axis with two dashed gridlines and quiet labels on the left.
    - A legend with each series' total, text in ink and never in the series colour.
    - Every bar answers on hover with tournament, series and value.
    - Unrecognised tournaments fold into Other.
  - **Then the table that details it.** Teams, readings and deepest round, with top teams marked.
- The cyan and amber pair passes every check of the dataviz validator against white, including 3:1 contrast. The worst adjacent difference is ΔE 19 for colour-blind viewers and 27.2 for normal vision. Legend totals and hover values stay anyway, as the guide requires.
- The chart is hand-drawn SVG, about 2 KB of code, with no chart library. It renders in under 5 ms from data that comes with the card.

## 9. Frontend

- **Not rune.** It is a Rust GPU canvas framework. Its web target ships about 1.7 MB Brotli of wasm before anything shows, and it draws text on a canvas, which breaks native selection and copy, both central to cards. I'll borrow its ideas instead: virtual rows, list keyboard navigation, the combobox.
- **Stack.** Vanilla TypeScript on an Astro static shell, as in goldenturn. That means no framework re-render cost, and the search page ships under 40 KB of JS.
- **Design: plain and white, with CardMirror's card formatting.**
  - White background everywhere. No paper texture, gradients, all-caps labels or accent colours in the chrome.
  - Interface text in Helvetica Neue (UI Sans, a metric match, where it isn't installed).
  - **Card text matches CardMirror's default display exactly** (`src/editor/style.css`):
    - tag 13 pt bold; cite run 13 pt bold; body 11 pt with line height 1.3
    - underline is a plain underline; emphasis is bold, underlined and boxed with a 1 pt `#333` border
    - highlights are the raw OOXML colours (cyan `#00ffff`, yellow `#ffff00`, green `#00ff00`)
    - pocket 26 pt bold, centred and boxed; hat 22 pt bold, centred, with a double underline; block 16 pt bold, centred and underlined
    - each run keeps its size from the docx, as CardMirror's per-run font size does: in the sampled cards, underlined text is 11 pt and unread text 8 pt (Verbatim's shrink)
    - read mode flows only the highlighted words inline, as CardMirror does
  - Selection (the focused result, the card opened in a document, the outline position) is a light grey background, never a coloured bar.
  - Card text is set in Calibri, the font of 205 of 300 sampled caselist docs (Aptos in most of the rest), with Carlito as the metric-compatible fallback.
  - When the CardMirror viewer bundle lands (section 6), it replaces these mock styles one for one.
- **Keyboard first.**
  - `/` focuses search, `j`/`k` or arrows move through results, `Enter` opens the card, `Shift+Enter` opens it in its document.
  - `a` adds to cart, `d` downloads the card, `D` downloads the doc.
  - Filters are chips with typeahead.
- **Performance rules.**
  - Fixed-height rows, all DOM updates batched in one rAF, and no layout reads during writes.
  - Fonts preloaded and subset.
  - Every interaction is instrumented with `performance.mark`.

## 10. How latency is measured, and the iteration loop

- **Server.** A per-stage histogram (parse, retrieve, filter, rank, serialize) exported at `/metrics`. CI fails if p95 server time on the recorded query set goes above 8 ms for keystroke or 300 ms for full search.
- **End to end.** Playwright replays recorded typing sessions (real keystroke timing, 20 sessions × 3 query styles) and measures keystroke → results painted, click → card painted and add → cart updated. It runs from GCP VMs in 3+ US locations against production.
- **Target.** p95 under 70 ms for every interaction, and under 1 s for full search. Each change is kept only if p50 and p95 hold or improve and NDCG@10 on the test set does not drop.

## 11. Mocks

`mocks/build.py` renders static mocks from real 2025-26 cards (`mocks/data.json`, `mocks/doc.json`). Run `python3 mocks/build.py`, then open `mocks/out/*.html`.

1. **Search.** "cap k" resolves to the Capitalism K concept. Result rows show the raw heading path, the tag, the cite and the underlined text with highlights.
2. **Read mode.** Only the highlighted words, as they are read aloud.
3. **Data panel.** Opened on the Ramesh 25 card.
4. **Document focus.** Emory GaSo's Kentucky quarters 1NC, opened at the card, with neighbouring cards closed to tag and cite and the raw outline as in CardMirror.
5. **Cart.** A plain list with one download.

## 12. Order of work

| step | deliverable | exit check |
|---|---|---|
| M0 | ingest → card clusters, readings, cites, priors, top teams; data report | spot-check 50 random cards against the docx in Word |
| M1 | keystroke tier (lexical + concepts + priors) in Rust; minimal UI; latency harness | p95 keystroke under 70 ms from 3 regions |
| M2 | embeddings (fine-tuned + static), full search, Typesense baseline comparison | beats baseline on a 100-query pilot set |
| M3 | teacher pilot → full labels → LightGBM ranker; pointwise and listwise comparison | NDCG@10 up on held-out test, latency unchanged |
| M4 | viewer, focus in doc, single-card and full-doc download, cart | click → card under 50 ms, download under 70 ms |
| M5 | multi-region deploy, weekly ingest cron, click logging | the M1 to M4 checks re-run against production |

## 13. Results so far (2026-12-02)

Ranking, NDCG@10 on queries held out from training (126 queries labeled by the teacher, 5 folds grouped by query, 3 seeds):

| | full search | as you type |
|---|---|---|
| hand-tuned BM25 and prior | 0.486 | 0.522 |
| XGBoost pointwise | 0.586 | 0.616 |
| LightGBM LambdaMART (served) | 0.581 | 0.620 |
| XGBoost rank:ndcg | 0.591 | 0.626 |

Latency (server, uncached, ranker on): keystroke p50 1.4 ms, p95 3.6 ms; full search p50 2.3 ms, p95 4.1 ms. In the browser on one machine: keystroke to painted results p50 26 ms, p95 39 ms; arrow to card p95 24 ms; open in document about 46 ms.

Network, warm HTTP/2 connection from GCP us-central1 (Iowa): Azure centralus p50 34 ms, eastus2 42 ms, westus2 60 ms direct; through Front Door p50 30 ms, p95 36 ms (the edge in Chicago, routed to centralus). Caching at the edge by query string is configured.

In the browser with a simulated 30 ms round trip: when a keystroke extends the query, the cards already shown that still match are drawn at once (81% of keystrokes, p50 10 ms, p95 19 ms); the server's answer lands at p50 58 ms, p95 73 ms. The rest (first letters, new words no shown card matches) wait for the network, which edge caching shortens for the common ones.

A real browser driven from this sandbox through Front Door paints server results at p50 80 ms, p95 110 ms, but that path is not a user's: the sandbox's proxy gives Chromium HTTP/1.1 and reconnects (about 11 ms) on most requests, where curl through the same proxy gets HTTP/2 and 30 ms warm. Instant refinement still paints 84% of keystrokes at p50 12 ms, p95 20 ms there. Real numbers need real-user measurement: the page already records every keystroke-to-paint time, and sending those to the server is the next step.

Running cost: three Container Apps at one always-on replica each (1 vCPU, 2 GiB), Front Door Standard, and a Basic registry.

## 14. Decisions

Settled 2026-12-02:
- Repository: goldenturn's `cards/` folder, with its history brought over from the private `tejas-generalforecast/cardsearch`.
- CardMirror: built together with its author. The license question is closed.
- Hosting (changed 2026-12-03): one Azure Container App in eastus2 (resource group `cardsearch`, registry `cardsearchacr0057b8`), built and rolled out with `deploy/azure.sh`. centralus and westus2 were removed, and so was Front Door: with one region it measured slower than going direct on uncached requests (131 ms against 36 ms p50 from Iowa). The public page is goldenturn.org/cards, a few lines in goldenturn's `public/cards/index.html` that load `app.css` and `app.js` from the Container App, which allows goldenturn.org through CORS.
- Data not in git (raw zips, `cards.db`, `serve.db`, the served index, teacher labels and pools, 10.7 GB) is in the private Cool-tier storage account `cardsearchdata0057b8`, container `cardsearch-data`. `deploy/backup.sh up` copies it there and `deploy/backup.sh down` restores it.
- Teacher (changed 2026-12-02): `gpt-6.2-astra` on Azure AI Foundry, not Claude.
- glimpse (glimpse.smodi.net) is the baseline to beat. Measured 2026-12-02 from this container:
  - **Speed.** `GET /api/search?q=...&caselists=...` took 3.0 s ("afropess"), 3.7 s ("extinction") and 4.5 s ("cap k") for 20 result groups, about 50 KB of JSON. Opening a card (`/api/card/{id}`) took 0.2 s. There are no results while typing.
  - **Coverage.** HS policy 2026, plus NDT-CEDA 2024, 2025 and 2026.
  - **Grouping.** Results are grouped by source article (`sourceId`, `cite`), and each group lists its cuts (`variants`) with who read them ("Read by Michigan ShSh, Georgetown Finals").
  - **Filters.** Event, Season, Since, Prefer, and Top teams only. Author or cite has its own field.
  - **Ranking.** "cap k" returns cap-related cards but matches the word "cap" lexically (cap-and-trade shows up). The response has a `lexicalOnly` flag, so there is some hybrid path.
  - **What we take from it.** Two levels of grouping: the same card body (readings, as planned) inside the same source article (different cuts of one article), with "other cuts" under each result. Search by author or cite stays in the main box, recognized by the query parser, rather than in a second field.

The original questions:

1. **Repository.** This session can push only to goldenturn and prep-gen.
   - Option A: a new private repo (say `cardsearch`), which I can create in your account if you say so.
   - Option B: a directory inside goldenturn.
2. **CardMirror license.** It is PolyForm Noncommercial 1.0.0. A free, non-monetized site should qualify, and forking a stripped viewer is allowed under it.
   - If the site may ever charge or run ads, we'd write our own renderer of the same schema instead.
   - It's also worth asking the author for blessing, since "full integration" may matter to them.
3. **Hosting.**
   - Recommended: GCP Cloud Run, min-instances 1, in us-east4, us-central1 and us-west1, behind one global load balancer for the anycast address; blobs on Cloudflare R2 + CDN, like goldenturn's media domain.
   - Alternative: one VM. Simpler, but adds 20-40 ms of round trip for coasts far from it.
4. **Teacher budget.** About $5 for the pilot, then about $200-350 for the full label set with Claude Opus 5.5 at batch pricing.
5. **glimpse**: the repo is private, but the site is public; see above.
