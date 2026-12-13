"""General Forecast's TabICL regressor against XGBoost on the same 5 folds (seed 0), both modes.
    .venv/bin/python eval/gf_cv.py eval/out/pools3.jsonl eval/out/labels.jsonl
"""
import random, sys, time
import numpy as np
sys.path.insert(0, "eval")
import train
import generalforecast as gf


def gf_predict(Xtr, ytr, Xte):
    for attempt in range(8):
        try:
            t0 = time.time()
            p = gf.Regressor("tabicl-v2", verbose=False).fit(Xtr, ytr).predict(Xte)
            return p, time.time() - t0
        except (gf.ModelNotReady, gf.CapacityExceeded, gf.Unavailable, gf.Timeout) as e:
            print(f"  retry after {type(e).__name__}", flush=True); time.sleep(60)
    raise SystemExit("General Forecast unavailable")


for mode in ("full", "keystroke"):
    groups = train.load(sys.argv[1], sys.argv[2], mode)
    names = groups[0][4]
    idx = list(range(len(groups))); random.Random(0).shuffle(idx)
    res = {k: [None] * len(groups) for k in ("current", "gf", "xgb_point", "xgb_rank")}
    secs = []
    for f in [idx[i::5] for i in range(5)]:
        fs = set(f); test = [groups[i] for i in f]; tr = [groups[i] for i in idx if i not in fs]
        Xtr = np.vstack([g[1] for g in tr]); ytr = np.concatenate([g[2] for g in tr])
        p, s = gf_predict(Xtr, ytr, np.vstack([g[1] for g in test])); secs.append(s)
        j = 0
        for i, g in zip(f, test):
            res["gf"][i] = p[j:j + len(g[2])]; j += len(g[2])
            res["current"][i] = -g[1][:, names.index("rank")]
        for k in ("xgb_point", "xgb_rank"):
            for i, s_ in zip(f, train.fit_predict(k, tr, test)[0]):
                res[k][i] = s_
    print(f"{mode} ({len(groups)} queries, 5 folds): " + "  ".join(
        f"{k} {train.metrics(groups, v)[0]:.3f}" for k, v in res.items()) + f"   GF predict {np.median(secs):.1f} s median", flush=True)
