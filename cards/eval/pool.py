"""Candidate pools for labeling: each query's cards from full search and from search-as-you-type,
with their feature vectors and the text a judge needs.

    python3 -I eval/pool.py http://localhost:8082 bench/queries.txt data/cards.db eval/out/pools.jsonl
"""
import json, sqlite3, sys, urllib.parse, urllib.request
from collections import Counter


def get(base, path):
    with urllib.request.urlopen(base + path, timeout=60) as r:
        return json.loads(r.read())


def card_text(db, cid):
    tag, cite, hl, ul, rep = db.execute(
        "SELECT c.tag, c.cite_text, c.highlighted, c.underlined, c.id FROM clusters k JOIN cards c ON c.id = k.rep_card WHERE k.id = ?",
        (cid,)).fetchone()
    paths = Counter(" > ".join(x for x in r if x) for r in db.execute(
        "SELECT pocket, hat, block FROM cards WHERE cluster_id = ?", (cid,)))
    tags = [t for (t,) in db.execute("SELECT DISTINCT tag FROM cards WHERE cluster_id = ? LIMIT 4", (cid,)) if t != tag]
    text = hl if len(hl) > 200 else ul
    return {"tag": tag, "other_tags": tags[:3], "cite": (cite or "")[:240],
            "headings": [p for p, _ in paths.most_common(3)], "text": text[:1400]}


def main(base, qfile, dbpath, out):
    db = sqlite3.connect(dbpath)
    queries = [l.strip() for l in open(qfile) if l.strip() and not l.startswith("#")]
    with open(out, "w") as f:
        for q in queries:
            rows = {}
            for mode, limit in (("full", 50), ("keystroke", 30)):
                r = get(base, f"/api/features?q={urllib.parse.quote(q)}&mode={mode}&limit={limit}")
                names = r["names"]
                for rank, (cid, feats) in enumerate(r["rows"]):
                    rows.setdefault(cid, {})[mode] = feats
            cards = {cid: card_text(db, cid) for cid in rows}
            f.write(json.dumps({"q": q, "names": names, "rows": rows, "cards": cards}) + "\n")
            print(q, len(rows), flush=True)


if __name__ == "__main__":
    main(*sys.argv[1:5])
