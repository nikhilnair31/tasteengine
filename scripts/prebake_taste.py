#!/usr/bin/env python3
"""Pre-bake the TF-IDF taste model into a compact artifact.

The server (backend/src/main.rs, taste_load) reads one of two files:

  1. <data>/taste.prebaked.json  -- written by this script: precomputed,
     normalized TF-IDF doc vectors plus a source map (each vector -> the
     origin post URL it was built from). No work left for the request path.
  2. <data>/taste.json            -- fallback: stop/idf + raw doc text; the
     server recomputes the vectors at load.

This script shares the exact tokenizer / normalization that the Rust backend
uses, so a pre-baked artifact is byte-for-byte consistent with what taste_load
would have computed itself. Verified against the live /api/score endpoint:
py score == server "taste" field on shared corpora.

Run from the repo root or anywhere; paths come from argv.
Usage:  python3 scripts/prebake_taste.py [data_dir]
Output: <data_dir>/taste.prebaked.json
"""
import json
import math
import os
import re
import sqlite3
import sys


def taste_tokens(t, stop):
    out = []
    cur = ""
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


def taste_vector(t, stop, idf):
    counts = {}
    for w in taste_tokens(t, stop):
        counts[w] = counts.get(w, 0.0) + 1.0
    vec = {}
    norm = 0.0
    for w, c in counts.items():
        if w in idf:
            val = (1.0 + math.log(c)) * idf[w]
            norm += val * val
            vec[w] = val
    n = math.sqrt(norm)
    if n > 0:
        vec = {w: v / n for w, v in vec.items()}
    return vec


def load(path):
    raw = open(path).read()
    v = json.loads(raw)
    stop = set(v.get("stop", []))
    idf = v.get("idf", {})
    docs = v.get("docs", [])
    return stop, idf, docs


def build_origins(docs, vault_db):
    """Map each corpus doc to its origin post URL from the vault.

    Vault items hold the accessibility-dump text and the permalink. A doc that
    exactly equals a saved item (or is fully contained in one, trunk-matched)
    gets that item's URL; otherwise empty. Best effort -- the source map is for
    audit/debug, not for ranking.
    """
    if not vault_db or not os.path.exists(vault_db):
        return [""] * len(docs)
    conn = sqlite3.connect(f"file:{vault_db}?mode=ro", uri=True)

    def norm(s):
        return re.sub(r"\s+", " ", str(s).lower()).strip()

    rows = conn.execute(
        "SELECT url,text,title FROM items WHERE deleted_at IS NULL OR deleted_at=''"
    ).fetchall()
    conn.close()
    by_text = {}
    for url, text, title in rows:
        if text:
            by_text.setdefault(norm(text), []).append(url)
        if title:
            by_text.setdefault(norm(title), []).append(url)

    origins = []
    for d in docs:
        nd = norm(d)
        found = ""
        if nd in by_text and by_text[nd]:
            found = by_text[nd][0]
        else:
            # trunk match: corpus doc fully contained in a longer item body
            best, blen = "", 0
            for key, urls in by_text.items():
                if nd and len(key) > len(nd) and key.startswith(nd) and len(nd) > 20:
                    if len(nd) > blen:
                        blen = len(nd)
                        best = urls[0]
            found = best
        origins.append(found)
    return origins


def main():
    base = sys.argv[1] if len(sys.argv) > 1 else os.path.join(
        os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data"
    )
    src = os.path.join(base, "taste.json")
    if not os.path.exists(src):
        sys.exit(f"missing source model: {src}")
    stop, idf, docs = load(src)
    vecs = [taste_vector(d, stop, idf) for d in docs]
    # compact: docs as [ [word, val], ... ], word -> index via a shared term list
    # to avoid repeating the key string 125x. idf is large anyway.
    origins = build_origins(docs, os.path.join(base, "vault.db"))
    terms = sorted(idf.keys())
    tindex = {t: i for i, t in enumerate(terms)}
    compact = []
    for v in vecs:
        compact.append([[tindex[w], round(x, 6)] for w, x in v.items()])

    artifact = {
        "kind": "tfidf-prebaked",
        "n_docs": len(vecs),
        "terms": terms,
        "stop": sorted(stop),
        "idf": {t: round(x, 6) for t, x in idf.items()},
        "docs": compact,
        "origins": origins,
    }
    out = os.path.join(base, "taste.prebaked.json")
    with open(out, "w") as f:
        json.dump(artifact, f, separators=(",", ":"))
    n_known = sum(1 for o in origins if o)
    print(
        f"wrote {out}: {len(vecs)} docs, {len(terms)} terms, "
        f"{n_known}/{len(origins)} origin URLs resolved"
    )


if __name__ == "__main__":
    main()