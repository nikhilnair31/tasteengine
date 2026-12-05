# Taste model — honest measurement (offline)

Date: 2026-12-04. No ranking behaviour modified; the existing benchmark script
(`scripts/benchmark_taste.py`) was run as-is against the deployed model files in
`data/` and the live, already-running container (`taste-engine`, healthy, port
8770). No container was deployed or restarted.

## Setup (from `scripts/benchmark_taste.py`)

- Positives: **125** shared posts (`data/taste.json` `docs`); each scored with the
  TF-IDF taste model (`data/taste.prebaked.json`, the deployed artifact).
- Negatives: **1,630** non-shared X posts from the vault (`data/vault.db`), same
  status-id period, body text length > 20.
- Fixed random seed (42).
- Scoring = max cosine over all model doc vectors = `taste_score`/`taste_vector`
  exactly as `backend/src/main.rs` computes it.

## AUC results

    Deployed (self-in-model) AUC : 0.9594  [CIRCULAR — each positive is its own NN]
    Leave-one-out AUC            : 0.4274  [honest generalization]
    mean scores: deployed pos 0.960, leave-one-out pos 0.231, negatives 0.262

### Interpretation — why this matters

The **honest (leave-one-out) AUC is 0.4274**, below chance (0.5). A negative
(non-shared post) scores slightly *higher* on average (0.262) than a shared post
without its own identity (0.231). The only reason the deployed AUC looks strong
(0.96) is that each shared post is its own nearest neighbour — a circularity the
benchmark deliberately exposes.

This **contradicts the figure (0.672) recorded in the source comments**
(`backend/src/main.rs` L905 and the TF-IDF context). That number is not
reproducible with the current benchmark methodology; 0.672 is closer to the
circular-style comparison than to a leave-one-out number, and does not match the
0.9594 deployed result either. **Recommend the source comments be corrected.**

## Exact-match rate (`/api/resolve`, live, as deployed)

    12/12 miss → exact-match: 0/12 = 0.000

Caveat: probing the endpoint directly returned
`{"url":null,"why":"https://api.firecrawl.dev/v2/search: status code 429"}`
(HTTP 200, null URL). The Firecrawl search provider is **rate-limiting** today,
so the returned `null`s are at least partially a throttling artifact, not
definitive evidence the resolve path cannot match. The benchmark's own docstring
notes the underlying X search returns "essentially nothing" for these statuses,
so exact-match is the load-bearing number — but this run's literal `0.000` should
be re-confirmed once provider rate limits are clear.

## Verdict

TF-IDF taste ranking as deployed does not separate shared from non-shared posts
out-of-sample (LOO AUC 0.427, worse than coin flip); its apparent discrimination
is an in-sample self-match artifact. Deployed-model scoring should not be trusted
as evidence of taste discrimination, and the stale 0.672 claim in comments should
be corrected. Exact-match on /api/resolve is 0/12 this run, confounded by
Firecrawl 429 rate limiting.

## Files measured (inputs, untouched)

- `data/taste.json`           — raw corpus (stop/idf/docs), 641 docs (125+background)
- `data/taste.prebaked.json`  — deployed artifact, 125 docs + origins
- `data/vault.db`             — vault items (positive/negative sources)

## Artifacts produced

- `scripts/taste_benchmark_report.md` — this report
- `scripts/benchmark_taste.py`        — (pre-existing) run as-is