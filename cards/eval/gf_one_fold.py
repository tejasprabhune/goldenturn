"""One cross-validation fold scored by General Forecast's TabICL regressor, timed, with retries
when the hosted GPU is busy. Same rows and metric as eval/train.py.
    .venv/bin/python eval/gf_one_fold.py eval/out/pools2.jsonl eval/out/labels.jsonl full
"""
import random, sys, time
import numpy as np
sys.path.insert(0, "eval")
import train
import generalforecast as gf

pools, labels, mode = sys.argv[1:4]
groups = train.load(pools, labels, mode)
names = groups[0][4]
idx = list(range(len(groups))); random.Random(0).shuffle(idx)
test_i = set(idx[0::5]); test = [groups[i] for i in sorted(test_i)]; tr = [groups[i] for i in idx if i not in test_i]
Xtr = np.vstack([g[1] for g in tr]); ytr = np.concatenate([g[2] for g in tr])
Xte = np.vstack([g[1] for g in test])
for attempt in range(6):
    try:
        t0 = time.time()
        pred = gf.Regressor("tabicl-v2", verbose=False).fit(Xtr, ytr).predict(Xte)
        print(f"GF predict of {len(Xte)} rows against {len(Xtr)} context rows: {time.time() - t0:.1f} s", flush=True)
        break
    except (gf.ModelNotReady, gf.CapacityExceeded, gf.Unavailable, gf.Timeout) as e:
        print(f"attempt {attempt + 1}: {type(e).__name__}, retrying in 60 s", flush=True); time.sleep(60)
else:
    sys.exit("General Forecast unavailable after 6 attempts")
out, i = [], 0
for g in test:
    out.append(pred[i:i + len(g[2])]); i += len(g[2])
base = train.metrics(test, [-g[1][:, names.index("rank")] for g in test])
gfm = train.metrics(test, out)
xgb_pred, _ = train.fit_predict("xgb_point", tr, test)
xgbm = train.metrics(test, xgb_pred)
xr, _ = train.fit_predict("xgb_rank", tr, test)
print(f"{mode}, one fold of {len(test)} queries: current {base[0]:.3f}  GF tabicl {gfm[0]:.3f}  xgb pointwise {xgbm[0]:.3f}  xgb rank {train.metrics(test, xr)[0]:.3f}  (NDCG@10)")
