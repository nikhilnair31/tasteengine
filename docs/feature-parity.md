# Feature parity across surfaces

What each client of the one Rust binary can actually do. Verified against the
code on 2026-12-06, not against intentions.

| Surface | Where | Auth | Shipped in |
|---|---|---|---|
| Web SPA | `web/` | Basic (browser) | served by the backend |
| Android app | `android/` | Basic (stored) | sideload APK |
| REST API | `backend/src/main.rs` | Basic or bearer token | the backend |
| MCP server | `backend/src/mcp.rs` | Basic via client config | `/mcp` |
| CLI `te` | `backend/src/bin/te.rs` | bearer `TE_TOKEN` or Basic | Docker image |
| Browser extension | `extension/{chrome,firefox}/` | Basic (options page) | unpacked / `make ext` |

## Capability matrix

`yes` = shipped in that surface. `—` = absent. Nothing is "coming soon".

| Capability | Web | Android | API | MCP | CLI `te` | Extension |
|---|---|---|---|---|---|---|
| Save a link | yes | yes (share sheet) | yes | `save_url` | `save` | yes |
| Save text / quick note | yes | yes | yes | `save_text` | — | yes (selection) |
| Upload image / file | yes | yes | yes | — | — | yes (private images) |
| Attach a note to an item | yes | — | yes | `attach_note` | `note` | — |
| Edit tags | yes | — | yes | `set_tags` | `tags` | — |
| Browse grid, filters, sort | yes | yes | yes | `browse_vault` | `ls` | — |
| Search (keyword + CLIP) | yes | yes | yes | `search_vault` | `search` | — |
| Item detail + similar | yes | yes | yes | `get_item`, `similar_items` | `detail` | — |
| Regenerate explainer | yes (`refresh`) | yes (`refresh`) | yes (both) | `explain_item` | `explain`, `refresh` | — |
| Delete item (to trash) | yes | yes | yes | `delete_item` | `delete` | — |
| Trash: list / restore / destroy / purge | yes | yes | yes | `trash_restore`, `trash_destroy` | `trash` | — |
| Cleanup: groups / delete selection | yes | yes | yes | `cleanup_delete` | `cleanup` | — |
| Follow-ups: list | yes | yes | yes | `list_followups` | — | — |
| Follow-ups: set status | yes | yes | yes | `set_followup_status` | `followup` | — |
| Inspire brief (typed or auto) | yes | yes | yes | `inspire`, `inspire_status`, `brief`, `brief_status` | `inspire`, `brief` | — |
| Delete briefs from the gallery | yes (ctrl/shift tray) | yes (long-press, tray delete) | yes (`POST /api/inspire/delete`) | `delete_briefs` | `briefs rm` | — |
| Sparks (many one-line ideas) | yes (steer sheet: `1 build` / `sparks`) | yes (mode chips in the inspire sheet) | yes (`mode=sparks`) | `sparks` | `sparks` | — |
| Seed a brief from saved posts | yes (hover bolt, detail bolt, bulk) | yes (detail bolt, selection-bar bolt) | yes (`seed_id` / `seed_ids`) | `brief`, `inspire`, `sparks` (`seed_ids`) | `--seed` on `brief` / `inspire` / `sparks` | — |
| Slop gate on a generated brief | yes | yes | yes (in job result) | — | `brief` output | — |
| Slop score for arbitrary markup | — | — | yes (`POST /api/slop`) | `slop_score` | `slop` | — |
| Follow-up → wiki page | yes | yes | yes | — | — | — |
| View-panel settings (density) | yes (px slider) | yes (1–4 columns) | yes (`/api/settings`) | `get_settings`, `set_settings` | `settings` | — |
| Bulk CSV import | yes | — | yes | `import_bookmarks` | `import` | yes |
| Bulk delete (max 200) | yes (selection bar) | yes | yes (`POST /api/cleanup/delete`) | `delete_items` | `rm` | — |
| Source gates / pause / report | — | — | yes | `pause_source`, `resume_source` | `gates`, `sources pause\|resume` | — |
| API tokens | — | — | yes | — | `token` | — |
| Preview image for a brief | yes | yes (`renders`) | yes (`POST /api/inspire/{job}/preview`, status) | `preview`, `preview_status` | `preview` (poll) | — |
| Export brief as JSON | — | — | yes (`/brief.json`) | `export_brief` | `export` (default) | — |
| Export brief as standalone HTML | yes | yes (share sheet) | yes | — | `export --html` | — |
| Export `DESIGN.md` / `brief.md` | yes | — | yes | — | `export --md` | — |

## Slop gate in inspire

A brief is scored with `slop::score_brief` right after generation: palette,
surface language, filler copy, emoji, all-caps eyebrows, prompt depth, and any
markup inside the prompt. A score of 31 or worse (`obvious`) triggers one rewrite
pass carrying the fired rule labels; the lower-scoring brief wins. The job result
carries `slop: {score, band, fired[], repaired?}`, rendered by the website and
the Android app as `quality N/100 · band`. Scoring is a pure function, no model
call.

## Remaining gaps, in order of pain

1. **Android lacks CSV import** (web/API/MCP/CLI all have it). It also has
   no tag editing, no note attach, and no `DESIGN.md` export (the HTML export
   went in with 0.14.0), and sparks has a reader but no HTML export.
2. **Brief gallery delete has no operator surface on the extension** — the
   extension is save-only by design, so deleting briefs stays on the four
   surfaces that own write verbs.
3. **Groups are gone everywhere** — removed as a feature, not a gap.
4. **Android settings are local** (`SharedPreferences`) and never reach
   `/api/settings`, so density and theme do not travel between web and phone.
   (Accepted by the owner, 2026-12-06: settings stay local on purpose.)

## Closed on 2026-12-06 (cohesion pass)

- **MCP preview.** `preview` and `preview_status` render samples for a finished
  job. The server builds the render direction from the job's own brief
  (`inspire::direction_for_job`), so an agent never has to invent direction JSON
  the way the browser does. `POST /api/inspire/{job_id}/preview` is the REST twin.
- **`export_brief` takes `format`**: `json` (default), `md`, `html` — the JSON, the
  markdown brief and the self-contained page, so an agent can hand a person any
  of the three.
- **Sparks on both clients.** Web: a `1 build` / `sparks` toggle inside the
  opt-in steer sheet, rendered as a numbered scan sheet with ref chips that open
  the saved post. Android 0.15.0: the same two chips in the inspire sheet, a
  spark list where a tap opens the first ref. A sparks sheet also reopens from
  the Inspire gallery (`/api/inspire/recent` now returns spark jobs beside briefs).
- **Brief gates enforced.** Per-line slop rules (`adjective-only`, `ungrounded`),
  kind contract, recency dedupe and seeds-as-evidence all run in `inspire.rs` /
  `briefcheck.rs` before a client sees a brief.

## Closed on 2026-12-06 (operator surfaces)

- `mode=sparks` on `POST /api/inspire`: 3–10 one-line build ideas off the same
  sampled references, schema-validated server-side (no name or no line = dropped,
  duplicate titles collapse, ref ids outside the job are dropped, fewer than
  three survivors is a job error).
- MCP `inspire` takes `seed_ids`. New tools: `sparks`, `export_brief`,
  `delete_items`, `get_settings`, `set_settings`, `pause_source`,
  `resume_source` — 25 tools to 32.
- CLI: `--seed` on `brief` / `inspire` / `sparks`, `te sparks [--count]`, `te rm`,
  `te settings [k=v]` (merges), `te sources pause|resume`, `te export <job>`.
- `GET /api/inspire/{job_id}/brief.json` and the `export_brief` tool: the JSON
  artifact that sits beside the HTML and markdown exports.
- `GET /api/inspire/{job_id}` carries `renders` (the last finished preview run for
  that job), so a reopened brief still shows its samples.
- `POST /api/cleanup/delete` is documented as the one bulk-delete route (max 200,
  soft into trash); single delete stays `DELETE /api/items/{id}`.

## Closed on 2026-12-06 (clients)

- Android 0.14.0 closed the phone-side seeding gaps: the selection bar carries a
  bolt (build from the selection, `seedIds` into `runBrief`) and a trash button
  next to the "N selected" label, the detail view carries the bolt, recipe
  follow-ups open a reader with copy and `add to wiki` (a successful wiki write
  finishes the follow-up), and a brief exports as the server's HTML through the
  system share sheet instead of clipboard-only. No per-card menu: cards stay
  image-only.
- The Android inspire bar never rendered on any release: `InspireGallery`
  dropped the caller's `weight(1f)` modifier, so the grid took the whole
  column and the bar sat off-screen. Fixed, and the bar now mirrors the posts
  bar (field + hamburger, enter fires the brief).
- Follow-ups on Android got the vault search field
  (`search follow-ups…`), filtering title/why/kind/item title client-side —
  the same fields web's `doSearch` branch filters.
- The web follow-ups view got its own search box (`search follow-ups…`):
  the toolbar's box is unreachable while the full-page view is open, so
  `doSearch`'s follow-ups branch could never fire from inside it. The box
  filters live on input and resets on view close.
- Overflow sheets are sticky everywhere: inspire sort/kind, follow-ups
  status/kind, and the grid column chips all apply without closing.
- Inspire gallery cards render their cover at the reference's real aspect
  (`thumb` + `aspect` parsed from `/api/inspire/recent`).

## Closed on 2026-12-05

- Slop score had no client: it now gates every brief, prints in both clients,
  and is exposed as MCP `slop_score` and CLI `te slop`.
- MCP was read-mostly: added `set_followup_status`, `attach_note`, `set_tags`,
  `trash_restore`, `trash_destroy`, `cleanup_delete`, `slop_score`.
- CLI was `ls/search/save/sources/gates/origin/token`: added `detail`, `delete`,
  `explain`, `refresh`, `note`, `tags`, `followup`, `trash`, `cleanup`,
  `inspire`, `brief`, `slop`.
- `docs/api.md` missed `/api/slop`, `/api/score`, `/api/resolve`,
  `/api/sources*`, `/api/tokens*` and the `.md` exports.

## Deliberate, not gaps

- The browser extension is **save-only**: save tab / image / selection, CSV
  import, pull from saved collections, auto-sync, open the vault, settings. It
  has no search, seeding, delete, tag or note editing. One bug in a content
  script must never be able to destroy a library, and the vault already owns
  those verbs on four other surfaces.
- Rewind / screen-capture lives in the separate lifelog repo; the vault only
  owns vault data.
- The Windows capture app is retired and replaced by lifelog-windows.
- Mobile-only command drawer and FAB have no desktop counterpart by design; the
  desktop gets the persistent left rail instead.
