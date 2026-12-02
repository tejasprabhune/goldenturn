"""Build the card database from opencaselist bulk zips.

    python3 -I ingest/build.py --out data/cards.db /path/ndtceda25.zip /path/ndtceda26.zip

Tables:
  docs      one row per .docx: path metadata and the whole document's blocks (zlib JSON)
  cards     one row per card reading: its place in the doc, tag, cite, text and runs
  clusters  one row per distinct card body: reading counts, the best reading, priors
  teams     elim results per team and season, and whether it is a top team

A rebuild with the same zips is incremental: docs whose bytes are unchanged are not re-parsed.
"""

import argparse
import hashlib
import json
import os
import sqlite3
import sys
import time
import zipfile
import zlib
from multiprocessing import Pool

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cards as C  # noqa: E402
import docx as D  # noqa: E402

SCHEMA = """
CREATE TABLE IF NOT EXISTS docs(
  id INTEGER PRIMARY KEY, path TEXT UNIQUE, sha1 TEXT, caselist TEXT, event TEXT, season INT,
  school TEXT, team TEXT, side TEXT, tournament_raw TEXT, tournament TEXT, round TEXT,
  round_depth INT, all_rounds INT, n_cards INT, blob BLOB);
CREATE TABLE IF NOT EXISTS cards(
  id INTEGER PRIMARY KEY, doc_id INT, idx INT, pocket TEXT, hat TEXT, block TEXT, tag TEXT,
  cite_short TEXT, cite_text TEXT, author TEXT, year INT, body_text TEXT, underlined TEXT,
  highlighted TEXT, text_hash TEXT, n_chars INT, hl_chars INT, runs BLOB, cluster_id INT);
CREATE INDEX IF NOT EXISTS cards_doc ON cards(doc_id);
CREATE INDEX IF NOT EXISTS cards_hash ON cards(text_hash);
CREATE TABLE IF NOT EXISTS teams(
  caselist TEXT, school TEXT, team TEXT, elim_score INT, elim_rounds INT, is_top INT,
  PRIMARY KEY(caselist, school, team));
"""
FLAG_U, FLAG_E, FLAG_C, FLAG_B = 1, 2, 4, 8
ROLE = {"pocket": 1, "hat": 2, "block": 3, "tag": 4, "analytic": 5, "undertag": 6, "para": 0}


def pack_runs(runs):
    """A run as [text, flags, size, highlight]: compact, and what the viewer renders."""
    return [[r.text, (r.underline and FLAG_U) | (r.emphasis and FLAG_E) | (r.cite and FLAG_C)
             | (r.bold and FLAG_B), r.size, r.highlight] for r in runs]


def blob(obj) -> bytes:
    return zlib.compress(json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode(), 6)


KNOWN = {}


def init(known):
    KNOWN.update(known)


def work(job):
    zpath, name = job
    data = zipfile.ZipFile(zpath).read(name)
    sha1 = hashlib.sha1(data).hexdigest()
    meta = C.doc_meta(name)
    if KNOWN.get(name) == sha1:
        return name, sha1, meta, None, [], "unchanged"
    try:
        blocks = D.parse(data)
    except Exception as exc:  # a broken or non-Word file: keep the row, no cards
        return name, sha1, meta, None, [], repr(exc)[:200]
    cs = C.split(blocks)
    season_end = (meta["season"] or 2026) + 1
    rows = []
    for c in cs:
        author, year = C.parse_cite(c.cite_short, season_end)
        rows.append((c.index, c.pocket, c.hat, c.block, c.tag, c.cite_short, c.cite_text, author,
                     year, c.body_text, c.underlined, c.highlighted, c.text_hash(),
                     len(c.body_text), len(c.highlighted),
                     blob({"cite": pack_runs(c.cite), "body": [pack_runs(p) for p in c.body]})))
    doc = blob([[ROLE[b.role], pack_runs(b.runs)] for b in blocks])
    return name, sha1, meta, doc, rows, None


def load(db, zips, procs):
    have = dict(db.execute("SELECT path, sha1 FROM docs"))
    jobs = [(z, n) for z in zips for n in zipfile.ZipFile(z).namelist() if n.endswith(".docx")]
    t0, done, errors = time.time(), 0, 0
    with Pool(procs, initializer=init, initargs=(have,)) as pool:
        for name, sha1, meta, doc, rows, err in pool.imap_unordered(work, jobs, chunksize=8):
            done += 1
            if have.get(name) == sha1:
                continue
            if name in have:
                old = db.execute("SELECT id FROM docs WHERE path=?", (name,)).fetchone()[0]
                db.execute("DELETE FROM cards WHERE doc_id=?", (old,))
                db.execute("DELETE FROM docs WHERE id=?", (old,))
            errors += err is not None and err != "unchanged"
            cur = db.execute(
                "INSERT INTO docs(path, sha1, caselist, event, season, school, team, side,"
                " tournament_raw, tournament, round, round_depth, all_rounds, n_cards, blob)"
                " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (name, sha1, meta["caselist"], meta.get("event"), meta["season"], meta["school"],
                 meta["team"], meta["side"], meta["tournament_raw"], meta["tournament"],
                 meta["round"], meta["round_depth"], int(meta["all_rounds"]), len(rows), doc))
            db.executemany(
                "INSERT INTO cards(doc_id, idx, pocket, hat, block, tag, cite_short, cite_text,"
                " author, year, body_text, underlined, highlighted, text_hash, n_chars, hl_chars,"
                " runs) VALUES(" + ",".join(["?"] * 17) + ")",
                [(cur.lastrowid, *r) for r in rows])
            if done % 500 == 0:
                db.commit()
                print(f"  {done}/{len(jobs)} docs, {time.time() - t0:.0f}s", flush=True)
    db.commit()
    present = {n for _, n in jobs}
    gone = [p for p in have if p not in present]
    for p in gone:  # a doc removed from the caselist leaves the database too
        old = db.execute("SELECT id FROM docs WHERE path=?", (p,)).fetchone()[0]
        db.execute("DELETE FROM cards WHERE doc_id=?", (old,))
        db.execute("DELETE FROM docs WHERE id=?", (old,))
    db.commit()
    return len(jobs), errors, time.time() - t0


def top_teams(db, curated_path, per_season=24):
    """A team's elim score weights each elim it posted a doc for by depth (doubles 1 to
    finals 5). The top `per_season` per caselist, plus the curated list, are top teams."""
    db.execute("DELETE FROM teams")
    db.execute("""
      INSERT INTO teams(caselist, school, team, elim_score, elim_rounds, is_top)
      SELECT caselist, school, team, SUM(depth), COUNT(*), 0 FROM (
        SELECT DISTINCT caselist, school, team, tournament_raw, round, round_depth AS depth
        FROM docs WHERE round_depth > 0 AND school IS NOT NULL)
      GROUP BY caselist, school, team""")
    for (cl,) in db.execute("SELECT DISTINCT caselist FROM teams").fetchall():
        db.execute("""UPDATE teams SET is_top=1 WHERE caselist=? AND rowid IN (
          SELECT rowid FROM teams WHERE caselist=? ORDER BY elim_score DESC LIMIT ?)""",
                   (cl, cl, per_season))
    if os.path.exists(curated_path):
        for line in open(curated_path):
            parts = line.split("#")[0].split()
            if len(parts) == 3:
                db.execute("""INSERT INTO teams(caselist, school, team, elim_score, elim_rounds,
                  is_top) VALUES(?,?,?,0,0,1) ON CONFLICT(caselist, school, team) DO UPDATE SET is_top=1""", parts)
    db.commit()


def clusters(db):
    """Readings with the same normalized body are one card. Its best reading (a top team's,
    the deepest elim, the latest season, with highlighting) is the one shown."""
    db.executescript("""
      DROP TABLE IF EXISTS clusters;
      CREATE TABLE clusters(
        id INTEGER PRIMARY KEY, text_hash TEXT UNIQUE, rep_card INT, n_readings INT,
        n_teams INT, n_elims INT, max_depth INT, top_readings INT, top_teams INT,
        first_season INT, last_season INT, n_chars INT, hl_ratio REAL, has_cite INT);
      DROP TABLE IF EXISTS r;
      DROP TABLE IF EXISTS best;
      CREATE TEMP TABLE r AS
        SELECT c.id AS card, c.text_hash AS h, d.school || ' ' || d.team AS team, d.season,
               d.round_depth AS depth, d.all_rounds, COALESCE(t.is_top, 0) AS top,
               c.n_chars, c.hl_chars, (c.author IS NOT NULL AND c.year IS NOT NULL) AS has_cite
        FROM cards c JOIN docs d ON d.id = c.doc_id
        LEFT JOIN teams t ON t.caselist = d.caselist AND t.school = d.school AND t.team = d.team;
      INSERT INTO clusters(text_hash, n_readings, n_teams, n_elims, max_depth, top_readings,
                           top_teams, first_season, last_season, n_chars, hl_ratio, has_cite)
        SELECT h, COUNT(*), COUNT(DISTINCT team), SUM(depth > 0), MAX(depth), SUM(top),
               COUNT(DISTINCT CASE WHEN top THEN team END), MIN(season), MAX(season),
               MAX(n_chars), MAX(1.0 * hl_chars / MAX(n_chars, 1)), MAX(has_cite)
        FROM r GROUP BY h;
      CREATE TEMP TABLE best AS
        SELECT h, card FROM (
          SELECT h, card, ROW_NUMBER() OVER (PARTITION BY h ORDER BY top DESC, depth DESC,
                 season DESC, (hl_chars > 0) DESC, has_cite DESC, all_rounds ASC, card ASC) AS rk
          FROM r) WHERE rk = 1;
      CREATE INDEX temp.best_h ON best(h);
      UPDATE clusters SET rep_card = (SELECT card FROM best WHERE best.h = clusters.text_hash);
      UPDATE cards SET cluster_id = (SELECT id FROM clusters WHERE text_hash = cards.text_hash);
      CREATE INDEX IF NOT EXISTS cards_cluster ON cards(cluster_id);
    """)
    db.commit()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("zips", nargs="+")
    ap.add_argument("--out", required=True)
    ap.add_argument("--procs", type=int, default=os.cpu_count())
    ap.add_argument("--top", default=os.path.join(os.path.dirname(__file__), "top_teams.txt"))
    a = ap.parse_args()
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    db = sqlite3.connect(a.out)
    db.execute("PRAGMA journal_mode=WAL")
    db.executescript(SCHEMA)
    n, errors, dt = load(db, a.zips, a.procs)
    print(f"parsed {n} docs in {dt:.0f}s, {errors} unreadable")
    top_teams(db, a.top)
    clusters(db)
    for label, q in [
        ("docs", "SELECT COUNT(*) FROM docs"), ("card readings", "SELECT COUNT(*) FROM cards"),
        ("distinct cards", "SELECT COUNT(*) FROM clusters"),
        ("top teams", "SELECT COUNT(*) FROM teams WHERE is_top"),
        ("readings with author and year", "SELECT AVG(author IS NOT NULL AND year IS NOT NULL) FROM cards"),
    ]:
        print(f"{label}: {db.execute(q).fetchone()[0]}")


if __name__ == "__main__":
    main()
