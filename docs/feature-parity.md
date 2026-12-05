# Feature parity across surfaces

What each client of the one Rust binary can actually do. Verified against the
code on 2026-12-05, not against intentions.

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
| Attach a note to an item | yes | — | yes | — | — | — |
| Edit tags | yes | — | yes | — | — | — |
| Browse grid, filters, sort | yes | yes | yes | `browse_vault` | `ls` | — |
| Search (keyword + CLIP) | yes | yes | yes | `search_vault` | `search` | — |
| Item detail + similar | yes | yes | yes | `get_item`, `similar_items` | — | — |
| Regenerate explainer | yes (`refresh`) | yes (`refresh`) | yes (both) | `explain_item` | — | — |
| Delete item (to trash) | yes | yes | yes | `delete_item` | — | — |
| Trash: list / restore / destroy / purge | yes | yes | yes | — | — | — |
| Cleanup: groups / delete selection | yes | yes | yes | — | — | — |
| Follow-ups: list | yes | yes | yes | `list_followups` | — | — |
| Follow-ups: set status | yes | yes | yes | — | — | — |
| Groups / clusters | yes | — | yes | `list_groups`, `get_group`, `random_group` | — | — |
| Inspire brief (typed or auto) | yes | yes | yes | `inspire`, `inspire_status` | — | — |
| Follow-up → wiki page | yes | — | yes | — | — | — |
| View-panel settings (density) | yes (px slider) | yes (1–4 columns) | yes (`/api/settings`) | — | — | — |
| Bulk CSV import | yes | — | yes | — | — | — |
| Source gates / pause / report | — | — | yes | — | `gates` | — |
| API tokens | — | — | yes | — | `token` | — |
| Preview image for a brief | yes | — | yes | — | — | — |
| Export brief as standalone HTML | yes | — | yes | — | — | — |
| Export `DESIGN.md` / `brief.md` | yes | — | yes | — | — | — |
| Slop score for arbitrary HTML | — | — | yes (`POST /api/slop`) | — | — | — |

## Real gaps, in order of pain

1. **Slop score has no client.** `POST /api/slop` works (15 named rules,
   weighted 0–100) and nothing calls it: not the SPA, not Android, not MCP, not
   the CLI. The inspire export is the obvious input, and the honest first step
   is to score every generated brief and show the fired rule names.
2. **MCP is read-mostly.** No note attach, tag edit, follow-up status write,
   trash ops, cleanup ops, preview/export/`DESIGN.md`, or slop. An agent can
   save and search, then cannot clean up after itself.
3. **Android lacks groups and CSV import**, both web/API features. It also has
   no tag editing, no note attach, no preview/export, and settings live in local
   prefs instead of `/api/settings`.
4. **CLI is a thin client.** `ls`, `search`, `save`, `sources`, `gates`,
   `origin`, `token`. No detail, delete, explain, refresh, trash, cleanup, or
   import — the day-to-day operations still need curl or the SPA.
5. **Web keeps the two-button inspire bar** (`brief-go` + `brief-suggest`) that
   the Android app just merged into one action. The same confusion exists on
   desktop.
6. **`docs/api.md` omitted** `/api/slop`, `/api/score`, `/api/resolve`,
   `/api/sources*`, `/api/tokens*`, and the `.md` exports. Fixed with this doc.

## Deliberate, not gaps

- Rewind / screen-capture lives in the separate lifelog repo; the vault only
  owns vault data.
- The Windows capture app is retired and replaced by lifelog-windows.
- Mobile-only command drawer and FAB have no desktop counterpart by design; the
  desktop gets the persistent left rail instead.
