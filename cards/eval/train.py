"""Compare rankers on the teacher's labels, cross-validated by query.

    .venv/bin/python eval/train.py eval/out/pools2.jsonl eval/out/labels.jsonl [--save server/ranker]

For each mode (full search, search-as-you-type), every labeled candidate is a row of features
with the teacher's grade. Rankers are scored by NDCG@10 and precision of grade-3 cards in the top
5, on queries they never saw (5 folds grouped by query, repeated over 3 seeds).
"""
import argparse, json, math, random
import numpy as np


def load(pools, labels, mode):
    L = {json.loads(l)["q"]: json.loads(l) for l in open(labels)}
    groups = []
    for line in open(pools):
        p = json.loads(line)
        grades = L.get(p["q"], {}).get("grades", {})
        X, y, ids = [], [], []
        for cid, feats in p["rows"].items():
            if mode in feats and cid in grades:
                X.append(feats[mode]); y.append(grades[cid]["grade"]); ids.append(cid)
        if X:
            groups.append((p["q"], np.array(X, dtype=np.float32), np.array(y), ids, p["names"]))
    return groups


def ndcg(y_sorted, k=10):
    dcg = sum((2 ** g - 1) / math.log2(i + 2) for i, g in enumerate(y_sorted[:k]))
    ideal = sorted(y_sorted, reverse=True)
    idcg = sum((2 ** g - 1) / math.log2(i + 2) for i, g in enumerate(ideal[:k]))
    return dcg / idcg if idcg else 0.0


def metrics(groups, scores):
    n, p5 = [], []
    for (q, X, y, _, _), s in zip(groups, scores):
        order = np.argsort(-s, kind="stable")
        ys = list(y[order])
        n.append(ndcg(ys)); p5.append(sum(g == 3 for g in ys[:5]) / 5)
    return float(np.mean(n)), float(np.mean(p5))


def fit_predict(kind, train, test):
    Xtr = np.vstack([g[1] for g in train]); ytr = np.concatenate([g[2] for g in train])
    sizes = [len(g[2]) for g in train]
    if kind == "lgbm":
        import lightgbm as lgb
        m = lgb.LGBMRanker(objective="lambdarank", n_estimators=300, learning_rate=0.05, num_leaves=15,
                           min_child_samples=20, subsample=0.8, subsample_freq=1, colsample_bytree=0.8,
                           label_gain=[0, 1, 3, 7], verbose=-1)
        m.fit(Xtr, ytr, group=sizes)
    elif kind == "xgb_rank":
        import xgboost as xgb
        m = xgb.XGBRanker(objective="rank:ndcg", n_estimators=300, learning_rate=0.05, max_depth=4,
                          subsample=0.8, colsample_bytree=0.8, lambdarank_pair_method="topk")
        qid = np.concatenate([[i] * s for i, s in enumerate(sizes)])
        m.fit(Xtr, ytr, qid=qid)
    elif kind == "gf_tabicl":
        # General Forecast's hosted tabular in-context model: the training rows are its context,
        # each test query's candidates are scored as a regression on the grade, then sorted.
        import time, generalforecast as gf
        m = gf.Regressor("tabicl-v2", verbose=False).fit(Xtr, ytr)
        t0 = time.time()
        allX = np.vstack([g[1] for g in test])
        pred = m.predict(allX)
        fit_predict.gf_seconds = getattr(fit_predict, "gf_seconds", []) + [time.time() - t0]
        out, i = [], 0
        for g in test:
            out.append(pred[i:i + len(g[2])]); i += len(g[2])
        return out, m
    elif kind == "xgb_point":
        import xgboost as xgb
        m = xgb.XGBRegressor(n_estimators=300, learning_rate=0.05, max_depth=4, subsample=0.8, colsample_bytree=0.8)
        m.fit(Xtr, ytr)
    return [m.predict(g[1]) for g in test], m


KINDS = ("xgb_point", "xgb_rank", "lgbm")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("pools"); ap.add_argument("labels")
    ap.add_argument("--save", default="")
    a = ap.parse_args()
    for mode in ("full", "keystroke"):
        groups = load(a.pools, a.labels, mode)
        names = groups[0][4]
        base = metrics(groups, [-g[1][:, names.index("rank")] for g in groups])
        print(f"\n{mode}: {len(groups)} queries, {sum(len(g[2]) for g in groups)} labeled candidates")
        print(f"  current ranking      NDCG@10 {base[0]:.3f}   grade-3 in top 5 {base[1]:.2f}")
        for kind in KINDS:
            res = []
            for seed in range(3):
                idx = list(range(len(groups))); random.Random(seed).shuffle(idx)
                folds = [idx[i::5] for i in range(5)]
                scores = [None] * len(groups)
                for f in folds:
                    test = [groups[i] for i in f]; train = [groups[i] for i in idx if i not in f]
                    preds, _ = fit_predict(kind, train, test)
                    for i, s in zip(f, preds):
                        scores[i] = s
                res.append(metrics(groups, scores))
            r = np.array(res)
            if kind == "gf_tabicl":
                t = fit_predict.gf_seconds
                print(f"  (General Forecast predict calls: {len(t)}, {np.median(t):.1f} s median for ~{len(groups)//5 * 50} rows)")
            print(f"  {kind:20s} NDCG@10 {r[:,0].mean():.3f} ± {r[:,0].std():.3f}   grade-3 in top 5 {r[:,1].mean():.2f}")
        if a.save:
            _, m = fit_predict("lgbm", groups, groups[:1])
            imp = sorted(zip(m.booster_.feature_importance("gain"), names), reverse=True)
            print("  importance (gain):", ", ".join(f"{n} {v:.0f}" for v, n in imp[:10]))
            m.booster_.save_model(f"{a.save}-{mode}.txt")


if __name__ == "__main__":
    main()
