#!/usr/bin/env python3
"""Honest benchmark of the taste model and the /api/resolve resolving path.

Two parts:

  1. AUC -- does taste_score separate the posts he shared from same-period
     posts he did not share? Two figures are reported:

       * Deployed AUC:   score queries against the full model, which contains
                         the positive docs themselves. This is CIRCULAR -- a
                         shared post out-scores a foreign one only because it
                         is its own nearest neighbour (self-similarity = 1.0).
       * Leave-one-out:  score each shared post against the model with that
                         doc removed. This is the honest generalization number.

  2. Resolving-path precision -- given a text-only screen-dump blob (title +
     body, no URL) of a shared post whose true URL we know from the vault,
     does the live /api/resolve (server EXACTLY as deployed: Firecrawl search
     restricted to the platform domain + pick_post_url) return the exact post
     URL? That is precision@1 for the endpoint. Firecrawl's X search returns
     essentially nothing for these statuses, so the exact-match rate is the
     load-bearing number; P@5 is not computable because the endpoint returns a
     single pick and the underlying search has no relevant hits.

Output: prints the numbers. No ranking behaviour is modified to flatter the
result -- this measures the code as it is.

Usage:
  python3 scripts/benchmark_taste.py data \
      [--live] [--base http://127.0.0.1:8770] [--user nik-hil] [--pass **]
"""
import argparse
import base64
import json
import math
import os
import random
import re
import sqlite3
import subprocess
import time
import urllib.parse


def taste_tokens(t, stop):
    out, cur = [], ""
    for ch in t.lower():
        if ch.isascii() and (ch.isalnum() or ch in "_+#-"):
            cur += ch
        else:
            if len(cur) >= 2 and cur not in stop:
                out.append(cur)
            cur = ""
    if len(cur) >= 2 and cur not in stop:
        out.append(cur)
    return out


def docvec(t, stop, idf):
    counts = {}
    for w in taste_tokens(t, stop):
        counts[w] = counts.get(w, 0.0) + 1.0
    vec, norm = {}, 0.0
    for w, c in counts.items():
        if w in idf:
            val = (1.0 + math.log(c)) * idf[w]
            norm += val * val
            vec[w] = val
    n = math.sqrt(norm)
    if n > 0:
        vec = {w: x / n for w, x in vec.items()}
    return vec


def score(qvec, allvecs, exclude=None):
    best = 0.0
    for i, d in enumerate(allvecs):
        if exclude == i:
            continue
        dot = sum(x * d.get(w, 0.0) for w, x in qvec.items())
        if dot > best:
            best = dot
    return best


def auc(pos, neg):
    pairs = inv = tie = 0.0
    for p in pos:
        for q in neg:
            if p > q:
                pairs += 1
            elif p == q:
                tie += 1
            else:
                inv += 1
    return (pairs + 0.5 * tie) / (pairs + inv + tie)


def load_prebaked(path):
    a = json.load(open(path))
    terms, stop, idf = a["terms"], set(a["stop"]), a["idf"]
    docs = []
    for comp in a["docs"]:
        v = {}
        for wi, x in comp:
            v[terms[wi]] = x
        docs.append(v)
    return stop, idf, docs, a.get("origins", [])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("data_dir", nargs="?", default=None)
    ap.add_argument("--live", action="store_true")
    ap.add_argument("--base", default="http://127.0.0.1:8770")
    ap.add_argument("--user", default=None)
    ap.add_argument("--passwd", default=None)
    args = ap.parse_args()

    base = args.data_dir or os.path.join(
        os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data"
    )
    art = os.path.join(base, "taste.prebaked.json")
    raw_json = os.path.join(base, "taste.json")
    vault = os.path.join(base, "vault.db")

    stop, idf, docs, origins = load_prebaked(art)
    t = json.load(open(raw_json))
    pos_texts = t["docs"]
    pos_vecs = [docvec(x, stop, idf) for x in pos_texts]

    # negatives: non-shared X posts from the vault, same period (status id in
    # the shared corpus range), body text available, len > 20
    random.seed(42)
    shared_ids = [
        int(m.group(1)) for o in origins
        if (m := re.search(r"/status/(\d+)", o or ""))
    ]
    lo, hi = min(shared_ids), max(shared_ids)
    conn = sqlite3.connect(f"file:{vault}?mode=ro", uri=True)
    rows = conn.execute(
        "SELECT url,text,title FROM items WHERE (platform='XPost' OR source='x') "
        "AND (deleted_at IS NULL OR deleted_at='')"
    ).fetchall()
    conn.close()
    known = set(o for o in origins if o)
    neg_bodies = []
    for url, text, title in rows:
        if url in known:
            continue
        m = re.search(r"/status/(\d+)", url or "")
        if not m or not (lo <= int(m.group(1)) <= hi):
            continue
        body = text or title
        if body and len(body.strip()) > 20:
            neg_bodies.append(body)
    random.shuffle(neg_bodies)
    neg_vecs = [docvec(b, stop, idf) for b in neg_bodies]

    deployed_pos = [score(v, docs) for v in pos_vecs]
    loo_pos = [score(v, docs, exclude=i) for i, v in enumerate(pos_vecs)]
    neg_scores = [score(v, docs) for v in neg_vecs]

    print("=" * 60)
    print("PART 1 -- AUC (positives = 125 shared; negatives = %d non-shared)" % len(neg_bodies))
    print(f"  Deployed (self-in-model) AUC : {auc(deployed_pos, neg_scores):.4f}  [CIRCULAR]")
    print(f"  Leave-one-out AUC            : {auc(loo_pos, neg_scores):.4f}  [honest]")
    print(f"  pos deployed mean {sum(deployed_pos)/len(deployed_pos):.3f}, "
          f"lo-o mean {sum(loo_pos)/len(loo_pos):.3f}, "
          f"neg mean {sum(neg_scores)/len(neg_scores):.3f}")

    if args.live:
        print("=" * 60)
        print("PART 2 -- /api/resolve exact-match (live, as deployed)")
        user = args.user or os.environ.get("TV_USER")
        passwd = args.passwd or os.environ.get("TV_PASS")
        auth = "Basic " + base64.b64encode(f"{user}:{passwd}".encode()).decode()
        # corpus -> vault body map
        conn = sqlite3.connect(f"file:{vault}?mode=ro", uri=True)
        vt = conn.execute("SELECT url,text,title FROM items WHERE (deleted_at IS NULL OR deleted_at='')").fetchall()
        conn.close()
        byurl = {}
        for u, x, ti in vt:
            byurl.setdefault(u, (x or ti, ti or x))
        cases = []
        for o in origins:
            if not o or o not in byurl:
                continue
            body = byurl[o][0]
            if body and len(body.strip()) >= 25:
                cases.append((o, body))
        random.seed(3)
        sel = random.sample(cases, min(12, len(cases)))
        exact = 0
        for url, body in sel:
            q = urllib.parse.quote(body[:500])
            r = subprocess.run(
                ["curl", "-s", "-m", "20",
                 f"{args.base}/api/resolve?app=X&text={q}",
                 "-H", f"Authorization: {auth}"],
                capture_output=True, text=True,
            )
            try:
                got = json.loads(r.stdout).get("url")
            except Exception:
                got = None
            if got and got.split("?")[0] == url.split("?")[0]:
                exact += 1
                tag = "MATCH"
            else:
                tag = "  miss"
            print(f"{tag} {url.split('/status/')[-1][:20]} got: {(got or 'null')[:55]}")
            time.sleep(2.1)
        print(f"\n  exact-match: {exact}/{len(sel)} = {exact/len(sel):.3f}")


if __name__ == "__main__":
    main()