#!/usr/bin/env bash
# Warm-connection keystroke latency to a deployed URL: every prefix of the first 40 queries on
# one HTTP/2 connection, as a browser sends them. Usage: bench/remote.sh https://host
set -euo pipefail
U=$1; T=$(mktemp)
python3 - "$U" > "$T.cfg" <<'PY'
import sys, urllib.parse
U = sys.argv[1]
qs = [l.strip() for l in open("bench/queries.txt") if l.strip() and not l.startswith("#")][:40]
for q in qs:
    for i in range(1, len(q) + 1):
        print(f'url = "{U}/api/suggest?q={urllib.parse.quote(q[:i])}"\noutput = "/dev/null"')
PY
curl -s --http2 --compressed -K "$T.cfg" -w "%{time_total} %{num_connects}\n" > "$T"
python3 - "$T" "$U" <<'PY'
import sys
xs = [l.split() for l in open(sys.argv[1])]
w = sorted(float(t) * 1000 for t, n in xs if n == "0"); p = lambda q: w[int(q * (len(w) - 1))]
print(f"{sys.argv[2].split('//')[1].split('.')[0]:22s} warm p50 {p(.5):5.1f}  p95 {p(.95):5.1f}  p99 {p(.99):5.1f} ms  ({len(w)} requests)")
PY
