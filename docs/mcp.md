# MCP server — `/mcp` on :8770

Streamable-HTTP JSON-RPC. Same Basic auth as the REST API. 35 tools.
Registered in Hermes as `taste-engine` (`hermes mcp test taste-engine`).

**Rule: MCP tools and REST routes share one code path.** `search_vault` calls
`routes.vault_search()`, the exact engine behind `/api/search`. Never
re-implement search or similar inside `mcp.rs`.

## Tools

| Tool | Purpose |
|---|---|
| `save_url` | save a post/link; text and media get extracted, embedded, colour-profiled, explained |
| `save_text` | save a note into the same vector space |
| `search_vault` | theme / vibe / colour search, keyword first then CLIP |
| `browse_vault` | search rendered as ONE numbered contact sheet + legend |
| `similar_items` | vector neighbours of one item |
| `get_item` | full detail for one item |
| `get_vault_images` | image previews as MCP image blocks |
| `retrieve_vault_context` | citation-ready context bundle for a conversation |
| `explain_item` | queue an explainer (optional `wait_seconds`) |
| `vault_meta` | counts by source, platform, hue, tag, kind |
| `list_followups` | open follow-up actions with product links |
| `import_bookmarks` | bulk import from CSV/JSON file text |
| `delete_item` | delete an item and its media |
| `delete_briefs` | Delete finished briefs or spark sheets from the gallery. Takes `job_ids[]` (max 200); a job the worker still holds is skipped and reported, and its preview runs go with it. Returns `{deleted, skipped}` |
| `delete_items` | bulk delete: move up to 200 ids to trash in one call |
| `set_followup_status` | mark a follow-up open, done or dismissed |
| `attach_note` | set or replace an item's free-text note |
| `set_tags` | replace an item's tags |
| `trash_restore` | restore one trashed item |
| `trash_destroy` | permanently delete one trashed item and its media |
| `cleanup_delete` | delete a cleanup selection (moves to trash, keeps group leaders) |
| `slop_score` | score arbitrary markup for AI-made design tells, 0–100, fired rules named |
| `brief` / `brief_status` | BUILD BRIEF: one concrete thing to make (any kind), with themes, palette, type, parts, steps, a steal list, and a ready `build_prompt`. Empty `about` = the server invents an idea. Takes `seed_ids` |
| `sparks` | SPARKS: 3–10 (default 8) one-line build ideas off the same references — `{title, one_liner, why_now, refs}` each, no palette, no fonts, no steps. Takes `seed_ids` and `count` |
| `preview` | Render 3 sample images for a finished brief or direction job. The server folds the job's own brief into the render direction, so no direction JSON is needed; `subject` only overrides what is in frame. Takes `wait_seconds` |
| `preview_status` | Poll a render job. On done, `result.images` lists the rendered files. Takes `wait_seconds` |
| `inspire` / `inspire_status` / `inspire_styles` | design-direction jobs (palette + typography + one material system, optional renders) and the style index. `inspire` takes `seed_ids` |
| `export_brief` | one finished job as a JSON artifact: `{job_id, state, updated_at, mode, result}` |
| `get_settings` / `set_settings` | read or replace the per-user UI settings |
| `pause_source` / `resume_source` | stop or restart pulling one source; returns the gate table |

`brief` is the build path. `inspire` is the art-direction path. Both sample the
same vault pool, but a brief also reads each reference's post text and stored
explainer, so it can answer "what job does this app do" and "how does this loop
work" — questions images alone cannot answer. Briefs never render preview images.

## Brief schema

`brief()` starts a job; `brief_status(job_id)` returns
`{ state, result: { brief, refs, brainstorm, query } }`. `brief` holds
`kind`, `title`, `one_liner`, `themes[]`, `palette[]`, `type_system`,
`build { shape, parts[] }`, `make[]`, `steal[]`, `build_prompt`, `refs[]`.
`type_system` is null when the build carries no type (most objects, prints,
electronics). Each font family carries `match: observed | closest` — `observed`
only when the saved post names the family or shows that specimen.

`GET /api/inspire/{job_id}/brief.md` returns the same brief as markdown.

## Sparks schema

`sparks()` starts a job on the same engine as `brief`, with `mode=sparks`; poll
`brief_status(job_id)` (or `export_brief`) for the result:
`{ mode: "sparks", about, count, sparks[], refs[], seed_ids }`. Each spark is
`{title, one_liner, why_now, refs[]}`.

The schema is enforced in the engine, not in the client. A spark without a name
or a one-liner is dropped, duplicate names collapse, and a ref id outside this
job's references is dropped. Fewer than three surviving sparks is a job error
rather than a half-empty page. `count` is clamped to 3–10 in both the REST route
and the tool.

## Settings trap

Settings are per-user, keyed by the Basic-auth username. The MCP handler reads
the identity the auth middleware inserted and passes it into `McpState`; a tool
that invents its own username writes to a row the website never reads.

## Schema trap

Tool schemas are hand-written JSON in `backend/src/mcp.rs`. Every
`properties.X` must be a dict and `required` is a ROOT-level string array. A
`required` inside `properties` makes strict clients reject the whole
`ListToolsResult`, the server parks, and the desktop Connectors page sits on
"Connecting…" forever.

After any `mcp.rs` edit: rebuild, restart the container, then
`hermes mcp test taste-engine` must show `✓ Connected` and `✓ Tools discovered: 35`.

## Transport notes

- The Rust server accepts sessionless POSTs. Python FastMCP needed
  `Accept: application/json, text/event-stream` plus a session id.
- Some Python tools returned SSE text without `structuredContent`; the Rust
  server includes it. That is a superset and harmless.
