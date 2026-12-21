# REST API — Taste Engine backend (:8770)

One Rust binary serves the SPA, this API and `/mcp`.

Auth: HTTP Basic (`TV_USER:TV_PASS`) on everything except `/healthz`, the SPA
assets and `/.well-known/assetlinks.json`. `?share_token=` bypasses auth where
the route reads it.

## System

| Method | Path | Notes |
|---|---|---|
| GET | `/healthz` | open, returns 200 |
| GET | `/.well-known/assetlinks.json` | Android app links |
| GET | `/debug/embed` | CLIP text embedding for a string |

## Items

| Method | Path | Notes |
|---|---|---|
| GET | `/api/items` | grid page. `limit` defaults to 48 when absent |
| GET | `/api/items/exists?url=` | dedupe probe used by the extension |
| POST | `/api/items/upload` | multipart: file, name, mime, title, note |
| POST | `/api/items` | save a link (`url`, `title`, `note`, `tags`, `image_urls`) |
| GET | `/api/items/{id}` | detail: media, colours, tags, explainer, similar |
| DELETE | `/api/items/{id}` | soft delete (moves to trash) |
| POST | `/api/items/{id}/tags` | set tags |
| POST | `/api/items/{id}/note` | attach a note |
| POST | `/api/items/{id}/interact` | opened/liked counters |
| POST | `/api/items/{id}/explain` | regenerate explainer text only |
| POST | `/api/items/{id}/refresh` | full re-pull: media, colours, OCR, explainer, followups |
| GET | `/api/items/{id}/similar` | vector neighbours |
| POST | `/api/notes` | multipart text note; a URL in the text becomes a link save |
| GET | `/media/{name}` | media bytes (auth required) |

## Search, meta, followups

| Method | Path | Notes |
|---|---|---|
| GET | `/api/search?q=&limit=&kind=&source=&hue=&tag=` | keyword (exact + stemmed + explainer FTS), then CLIP visual |
| GET | `/api/meta` | counts by source, platform, hue, tag, kind |
| GET | `/api/followups?status=&kind=&q=&item_id=&sort=&limit=&offset=` | extracted follow-up actions; returns `{items, total, offset, limit}`. `q` matches title, why, body, and the source post's title and text; `sort` is `newest` (default) / `oldest` / `alpha_asc` / `alpha_desc`; `limit` defaults to 300 and is capped at 500, `offset` is the page start |
| POST | `/api/followups/{fid}` | update status |
| POST | `/api/followups/{fid}/wiki` | resolve a follow-up to a wiki page |
| GET | `/api/settings` / PUT | per-user settings |
| GET | `/api/hue-from-hex?hex=` | colour helper |

## Trash, cleanup, duplicates

| Method | Path | Notes |
|---|---|---|
| GET | `/api/trash` | trashed items |
| POST | `/api/trash/{id}/restore` | restore one |
| POST | `/api/trash/restore-all` | restore everything |
| POST | `/api/trash/{id}/destroy` | hard delete one + its media |
| POST | `/api/trash/purge` | hard delete the whole trash |
| GET | `/api/duplicates` | near-duplicate groups |
| GET | `/api/cleanup/groups` | cleanup buckets |
| POST | `/api/cleanup/delete` | **the bulk delete route**: `{"ids": [...]}`, max 200, moves them to trash and keeps group leaders. `DELETE /api/items/{id}` stays the single, soft-delete path |
| POST | `/api/cleanup/delete-type` | delete a whole bucket |

## Inspire (design direction)

| Method | Path | Notes |
|---|---|---|
| POST | `/api/inspire` | start a job, returns `job_id`. Body: `mode` (`direction` \| `brief` \| `sparks`), `about`, `seed_id`, `seed_ids[]`, `kind`, `count` (sparks, 3–10), `project`, `platform`, `vibe`, `style` |
| GET | `/api/inspire/{job_id}` | poll state + result. A finished job also carries `renders` — the most recent preview images stored against it, so a reopened brief still shows its samples |
| GET | `/api/inspire/meta` | style index counts |
| GET | `/api/inspire/recent?limit=` | finished briefs, newest first: `job_id`, `title`, `about`, `kind`, `thumb`, `slop`, `updated_at` — powers the Inspire gallery |
| POST | `/api/inspire/preview` | start preview image generation from a direction the client already has |
| POST | `/api/inspire/{job_id}/preview` | start previews from a finished job: the server builds the render direction from that job's own brief and defaults `subject` to its title + one-liner. Optional body `{subject}`. Answers 422 when the job has no single build (a sparks sheet) |
| GET | `/api/inspire/preview/{job_id}` | poll preview |
| POST | `/api/inspire/delete` | bulk delete finished briefs. Body: `job_ids[]` (max 200). A job the worker still holds (`queued` / `working`) is skipped; its preview runs go with it. Returns `{deleted, skipped}` |
| GET | `/api/inspire/{job_id}/export` | self-contained HTML export |
| GET | `/api/inspire/{job_id}/brief.json` | JSON artifact: `{job_id, state, updated_at, mode, result}` |
| GET | `/api/inspire/{job_id}/brief.md` | brief as markdown |
| GET | `/api/inspire/{job_id}/design.md` | brief as a VoltAgent-style `DESIGN.md` |

### `mode=sparks`

The same sampling, evidence and reference payload as a brief, spent on a spread
of one-line ideas instead of one build. Result:

```json
{
  "mode": "sparks",
  "about": "a desk lamp",
  "count": 8,
  "sparks": [
    {"title": "Desk dither lamp", "one_liner": "…", "why_now": "…", "refs": ["r1", "r3"]}
  ],
  "refs": [{"id": "…", "ref": "r0", "thumb": "/media/…"}],
  "seed_ids": ["…"]
}
```

The schema is validated server-side: rows with no `title` or `one_liner` are
dropped, duplicate titles collapse, and a `refs` token that is not one of this
job's references is dropped. `count` is clamped to 3–10 (default 8); fewer than
three valid sparks fails the job with an error rather than returning a half page.

## Slop score (AI-made design features)

Pure function over markup, no model call. Body is the raw HTML string.
Every generated build brief is also scored with `score_brief`; the result lands
in the inspire job payload as `slop` and is rendered as `quality N/100`.

| Method | Path | Notes |
|---|---|---|
| POST | `/api/slop` | `{score: 0..100, band, fired: [{id,label,weight}], rules}` |

Thirty-four weighted rules. The first fifteen come from the named AI-slop
dimensions published with Contra Labs' Frontier Design Benchmark; the rest
follow the detector catalog published by pbakaus/impeccable (Apache-2.0) and
keep the same rule ids where the check is pure markup/CSS. Bands: 0–10 `human-looking`, 11–30 `mild`,
31–60 `obvious`, 61+ `template`. The benchmark's own detector reads hundreds of
features in 18 dimensions; this is a local, auditable subset — the value is that
each fired rule is named, so a generated page can be fixed rather than only
judged.

## Scoring (shared with Trawl)

| Method | Path | Notes |
|---|---|---|
| GET | `/api/score?text=` | TF-IDF taste score against `data/taste.json` |
| GET | `/api/resolve?url=` | X post resolver used by Trawl |

## Sources, gates and tokens

| Method | Path | Notes |
|---|---|---|
| GET | `/api/sources` | per-source counts and cooldown state |
| GET | `/api/sources/gates` | ingest gate state per source |
| POST | `/api/sources/{source}/pause` | pause pulling that source |
| POST | `/api/sources/{source}/resume` | resume |
| POST | `/api/sources/{source}/report` | report a failure/block |
| GET | `/api/tokens` / POST | list / create bearer tokens |
| DELETE | `/api/tokens/{id}` | revoke |

## Groups (similarity clusters)

No model call. A k-means fit over the fused image+text vectors, refreshed by
the boot fitter when the vault grows more than 10% or on demand.

| Method | Path | Notes |
|---|---|---|
| POST | `/api/admin/recompute-clusters` | refit now; `{ "k": 400 }` overrides the default `n/13` |
| POST | `/api/admin/recompute-fused` | rewrite item vectors with the image+text blend; `limit` defaults to 400, `refit` defaults to true |

Similarity clustering is internal only: every user-facing group surface was
removed (web view, mobile sheet, MCP tools). The routes are gone too.

`item_embeds` holds `0.7 * mean(image vectors) + 0.3 * CLIP(title + body)`, so a
caption joins the same space as its picture. `POST /api/admin/recompute-fused`
is idempotent: it skips items whose title, body and media did not change.

## Ingest and admin

| Method | Path | Notes |
|---|---|---|
| POST | `/api/import` | bulk import from the extension |
| POST | `/share` | share-target endpoint (share token) |
| POST | `/api/admin/backfill-explainers` | re-queue missing explainers |
| ANY | `/mcp` | MCP streamable-HTTP endpoint |

## Behaviour rules

- `limit` defaults matter. The frontend sends none on the landing feed; a
  missing default loads one card per request.
- Route changes need a container restart. A `405` on a path you just gave a
  method to means the route is not loaded.
- Write routes trigger the pipeline: ingest → media → embed → colours → OCR →
  explainer → followups.
