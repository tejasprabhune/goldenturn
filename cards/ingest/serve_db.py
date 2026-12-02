"""Copy what the server reads out of the full card database into a small serving database.

    python3 -I ingest/serve_db.py data/cards.db data/deploy/serve.db

The full database keeps every reading's text for indexing; serving needs the best reading's
runs, where each reading sits, and the documents.
"""

import os
import sqlite3
import sys


def main(src: str, dst: str):
    if os.path.exists(dst):
        os.remove(dst)
    db = sqlite3.connect(dst)
    db.execute(f"ATTACH DATABASE '{src}' AS src")
    db.executescript("""
      CREATE TABLE docs AS SELECT id, path, caselist, event, season, school, team, side,
        tournament, round, round_depth, blob FROM src.docs;
      CREATE TABLE cards AS SELECT c.id, c.doc_id, c.idx, c.cluster_id, c.tag, c.pocket, c.hat,
        c.block, c.cite_short,
        CASE WHEN c.id IN (SELECT rep_card FROM src.clusters) THEN c.runs END AS runs
        FROM src.cards c;
      CREATE TABLE clusters AS SELECT * FROM src.clusters;
      CREATE TABLE teams AS SELECT * FROM src.teams;
      CREATE UNIQUE INDEX docs_id ON docs(id);
      CREATE UNIQUE INDEX cards_id ON cards(id);
      CREATE INDEX cards_cluster ON cards(cluster_id);
      CREATE UNIQUE INDEX clusters_id ON clusters(id);
      CREATE INDEX teams_key ON teams(caselist, school, team);
    """)
    db.commit()
    db.execute("DETACH DATABASE src")
    db.execute("VACUUM")
    db.close()
    print(f"{dst}: {os.path.getsize(dst) / 1e6:.0f} MB")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
