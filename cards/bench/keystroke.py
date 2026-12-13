"""Replay typing against the search server and report keystroke latency.

Each query is typed one character at a time; every prefix is a request on one keep-alive
connection, as the browser would send it. Reports client-observed latency (request to parsed
JSON) and the server's own search time, at p50, p95 and p99.

    python3 bench/keystroke.py http://localhost:8080 bench/queries.txt [--full]
"""
import http.client, json, statistics, sys, time, urllib.parse

def pct(xs, p):
    xs = sorted(xs); return xs[min(len(xs) - 1, int(round(p / 100 * (len(xs) - 1))))]

def main():
    base, qfile = sys.argv[1], sys.argv[2]
    full = "--full" in sys.argv
    u = urllib.parse.urlparse(base)
    conn = (http.client.HTTPSConnection if u.scheme == "https" else http.client.HTTPConnection)(u.netloc, timeout=10)
    queries = [l.strip() for l in open(qfile) if l.strip() and not l.startswith("#")]
    client, server, sizes, empty = [], [], [], 0
    for q in queries:
        prefixes = [q] if full else [q[:i] for i in range(1, len(q) + 1)]
        for p in prefixes:
            path = ("/api/search?q=" if full else "/api/suggest?q=") + urllib.parse.quote(p)
            t0 = time.perf_counter()
            conn.request("GET", path, headers={"Accept-Encoding": "gzip"})
            r = conn.getresponse(); body = r.read()
            if r.getheader("Content-Encoding") == "gzip":
                import gzip; raw = gzip.decompress(body)
            else:
                raw = body
            data = json.loads(raw)
            client.append((time.perf_counter() - t0) * 1000)
            server.append(data["took_us"] / 1000)
            sizes.append(len(body))
            empty += not data["hits"]
    n = len(client)
    print(f"{'full' if full else 'keystroke'}: {n} requests over {len(queries)} queries, {empty} with no hits")
    for name, xs in (("client ms", client), ("server ms", server)):
        print(f"  {name:10s} p50 {pct(xs,50):6.2f}  p95 {pct(xs,95):6.2f}  p99 {pct(xs,99):6.2f}  max {max(xs):6.2f}")
    print(f"  bytes on wire p50 {pct(sizes,50)}  p95 {pct(sizes,95)}")

if __name__ == "__main__":
    main()
