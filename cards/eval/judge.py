"""The teacher: a strong model grades every candidate card for a query, seeing the whole pool at
once so its grades are consistent with each other.

    python3 -I eval/judge.py eval/out/pools.jsonl eval/out/labels.jsonl [--model gpt-6.2-astra] [--workers 12]

Grades (0 to 3) combine whether the card serves what the searcher most likely wants and how
good a card it is for that purpose. Labels already in the output file are kept, so a run can be
resumed or extended with new queries.
"""
import argparse, json, os, sys, threading, time
from concurrent.futures import ThreadPoolExecutor

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import foundry  # noqa: E402

RUBRIC = """You are grading search results for a policy debate (NDT-CEDA) evidence search engine.
A debater typed the query below into the search box. Work out what they most likely want: debate
shorthand is common ("cap k" is the capitalism kritik, "heg good" is evidence that US hegemony is
good, "t usfg" is topicality on "United States federal government", "condo bad" is theory that
conditional advocacies are bad, "afropess" is afropessimism, an author's name means cards by or
about that author). A query naming an argument wants the cards a team would read for that argument
(links, impacts, the alternative, uniqueness, framing), not answers to it, unless the query asks
for answers ("at", "no", "turns", "bad"). If the query is ambiguous, grade by the most common
debate reading and give partial credit to the other readings.

Grade every card:
3 = exactly what the debater wants: on point for the query's intent, and a strong card (a clear,
    warranted claim, a qualified source, recent enough, meaningfully highlighted).
2 = useful: on topic for the intent, but weaker, narrower, or one step removed.
1 = related: shares the topic or words but serves a different purpose (an answer when the
    query wants the argument, a different argument that mentions the term).
0 = not relevant.

Judge from the tag, the headings it was filed under by teams who read it, the cite and the
highlighted or underlined text. Give each card a short reason (under 20 words)."""

SCHEMA = {
    "type": "object", "additionalProperties": False, "required": ["intent", "grades"],
    "properties": {
        "intent": {"type": "string"},
        "grades": {"type": "array", "items": {
            "type": "object", "additionalProperties": False, "required": ["id", "grade", "reason"],
            "properties": {"id": {"type": "integer"}, "grade": {"type": "integer", "enum": [0, 1, 2, 3]},
                           "reason": {"type": "string"}}}},
    },
}


def prompt(q, cards):
    lines = [f'Query: "{q}"', "", "Cards:"]
    for cid, c in cards.items():
        lines.append(json.dumps({"id": int(cid), **c}, ensure_ascii=False))
    lines.append("")
    lines.append("Return the likely intent in one sentence, then a grade for every card id above.")
    return "\n".join(lines)


def judge(pool, model, effort):
    t0 = time.time()
    r = foundry.chat(model, [{"role": "system", "content": RUBRIC}, {"role": "user", "content": prompt(pool["q"], pool["cards"])}],
                     schema=SCHEMA, reasoning_effort=effort)
    got = {g["id"]: g for g in r["content"]["grades"]}
    missing = [cid for cid in pool["cards"] if int(cid) not in got]
    return {"q": pool["q"], "intent": r["content"]["intent"], "model": model,
            "grades": {cid: got[int(cid)] for cid in pool["cards"] if int(cid) in got},
            "missing": missing, "usage": r["usage"], "seconds": round(time.time() - t0, 1)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("pools"); ap.add_argument("out")
    ap.add_argument("--model", default="gpt-6.2-astra")
    ap.add_argument("--effort", default="high")
    ap.add_argument("--workers", type=int, default=12)
    ap.add_argument("--limit", type=int, default=0)
    a = ap.parse_args()
    done = set()
    if os.path.exists(a.out):
        done = {json.loads(l)["q"] for l in open(a.out)}
    pools = [json.loads(l) for l in open(a.pools)]
    todo = [p for p in pools if p["q"] not in done][: a.limit or None]
    lock = threading.Lock()
    tokens = [0, 0]
    with ThreadPoolExecutor(a.workers) as ex, open(a.out, "a") as f:
        for res in ex.map(lambda p: judge(p, a.model, a.effort), todo):
            with lock:
                f.write(json.dumps(res, ensure_ascii=False) + "\n"); f.flush()
                tokens[0] += res["usage"].get("prompt_tokens", 0); tokens[1] += res["usage"].get("completion_tokens", 0)
                print(f'{res["q"]!r}: {len(res["grades"])} graded, {len(res["missing"])} missing, {res["seconds"]}s, intent: {res["intent"][:80]}', flush=True)
    print(f"tokens in {tokens[0]:,} out {tokens[1]:,}")


if __name__ == "__main__":
    main()
