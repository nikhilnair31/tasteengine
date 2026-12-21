# Changelog

All notable changes to this project. Format follows Keep a Changelog, versions
follow semantic versioning.

## [Unreleased]

### Added

- **The slop scorer gained 19 rules.** `backend/src/slop` now has 34 HTML rules
  (was 15). New ids: `side-tab`, `accent-border-rounded`, `overused-font`,
  `cream-palette`, `bounce-easing`, `blinking-cursor`, `marquee`, `pulsing-dot`,
  `em-dash-overuse`, `negative-tracking`, `repeating-stripes`, `grid-background`,
  `hairline-wide-shadow`, `tiny-text`, `tight-leading`, `skipped-heading`,
  `justified-text`, `broken-image`, `kicker-above-heading`; `filler-copy` also
  takes the wider buzzword list. Rules are markup/CSS only (no browser), follow
  pbakaus/impeccable's catalog (Apache-2.0), and keep its ids where the check
  moves over unchanged.

- **A card says whether its media actually moves.** The list payload now carries
  `has_video` (aggregated over the media rows it already fetches, so no extra
  query), and the corner badge uses it: a gallery of pictures gets the
  stacked-frames mark and count, a post with any video in it gets the accent play
  mark. Before
  this the badge only knew the *cover*, so a reel whose first frame was a still
  read as pictures. Detail view already used the real media kinds.
- **Refresh is on the card hover row.** It sits right after the bolt — zap,
  refresh, open, copy, delete — and fires the same
  `POST /api/items/{id}/refresh` the card head uses. The icon spins while the
  worker runs and only that card is rebuilt when it settles, so the grid never
  re-renders under the reader; wired in both the posts grid and a group.
- **A post now says up front how much media it holds.** Grid cards carry a badge
  in the top-left corner — stacked frames plus the count for a gallery, a play
  mark for a video — and the card view repeats it as a muted chip beside the
  follow-up chip and in the collapsed bar. It reads `media_count` and
  `cover.kind` straight off the list payload, so no extra request; a post whose
  first picture is a video gets the accent-coloured play badge.
- **Deleting briefs is a real verb on every write surface.** The website's
  selection tray gained a `delete` button scoped to the briefs gallery
  (ctrl/shift-click cards, confirm once, `POST /api/inspire/delete`), MCP gained
  `delete_briefs(job_ids[])` returning `{deleted, skipped}`, and the CLI gained
  `te briefs rm <job_id>...`. Same route as the app's long-press tray, so a job
  the worker still holds is skipped everywhere rather than half-deleted.

- **Sparks reach both clients.** Web: a `1 build` / `sparks` toggle inside the
  steer sheet (press and hold a card's bolt). Android 0.15.0: the same two chips
  in the inspire sheet. A sparks run renders as a numbered scan sheet — name, one
  line, why it fits — and a tap (app) or a ref chip (web) opens the saved post it
  came from. Spark sheets also reopen from the Inspire gallery:
  `/api/inspire/recent` now returns spark jobs beside briefs.

- **MCP preview, and `export_brief` in three formats.** New `preview` and
  `preview_status` tools render the 2 preview samples for a finished job. The server folds the
  job's own brief into the render direction (`inspire::direction_for_job`) instead
  of trusting a client to invent one, and defaults the subject to the brief's
  title plus one-liner. The REST twin is `POST /api/inspire/{job_id}/preview`
  (422 for a sparks sheet, which has no single build). `export_brief` now takes
  `format` = `json` | `md` | `html`. MCP 32 → 34 tools, and `te preview <job>`
  covers the CLI.

### Changed

- **Pictures and video now read at a glance.** The badge inverts: near-white pill
  with a play mark when the post holds any video, dark grey pill with stacked
  frames when it is pictures only. Both carry the count and neither uses the
  accent, which still belongs to the follow-up count. Outline dropped from the
  badge and from the card-view chip.
- **Media badge lost its outline and its accent colour.** No border, and nothing
  crimson — the accent stays the follow-up count in the bottom-right corner. Same
  for the card-view chip.
- **No close button in a card, and no title on the collapsed bar.** Clicking
  outside the card and ESC (which now actually closes the detail — it never did,
  the handler only cleared a bulk selection) are the ways out, so the X is gone
  from both the panel head and the floating minibar. The collapsed bar is
  icon-only again: seed, refresh, delete, open original, expand.
- **The collapsed card bar carries every action.** The floating minibar used to
  show only seed, expand and close, so a reader with the info panel collapsed had
  to open the panel to refresh, delete or open the source. The bar now carries
  the same buttons as the panel head; both copies bind by class
  (`.js-re-expl`, `.js-delete`, `.js-open-url`), and on narrow screens the buttons
  drop to 36px so the bar still fits.
- **Colours in a post act like a filter, not just a clipboard.** Clicking a
  swatch copies the hex and now says so (a tick for 1.5s; the 2px ring was
  invisible). Shift/cmd-click collects colours into the palette filter, so
  several swatches make a multi-colour search and each selected one keeps a ring.
- **Follow-ups load a page at a time, filtered and sorted by the server.** The
  view used to pull 300 rows and mount them 60 at a time — a 300-row payload and
  ~1500 listeners for a list nobody scrolls to the bottom of. `/api/followups`
  now takes `limit`/`offset`/`sort` and returns `total`, so the view asks for 60
  and fetches the next page when the tail comes into reach, like the wall. Kind
  chips and the search box go through the server too: a browser-side filter only
  ever saw the rows it had already fetched, which is also why the kind counts now
  appear only once the whole filtered set is loaded.
- **A post's follow-up chip shows *that post's* follow-ups.** It opens the
  follow-ups view scoped to the item (`item_id`) with the post's title in the
  search box, so a post with four follow-ups shows four cards and clearing the ×
  returns the whole list. An earlier pass searched a single follow-up's title
  instead, which showed one card for a post that had four. The first card pulses
  so the eye lands. The scope bar with "follow-ups from …" and "show all
  follow-ups" stays gone.
- **Explainer prose no longer repeats hex codes.** The palette row already shows
  them, so `(almost #000000)` and `(#8B0000 to #DC143C)` are stripped from
  summary, visuals, mood, style dna and why-it-fits.

### Added

- **A clear (×) inside every search and ask bar.** Posts, follow-ups, the inspire
  ask bar and both bars in the phone's command sheet show a 26px × at the right
  end of the field while there is text. Clearing re-runs the search so the list
  actually comes back (posts, follow-ups, trash, cleanup); the inspire ask bars
  only empty, because submitting an empty ask builds nothing. The browser's own
  `::-webkit-search-cancel-button` is switched off so there is never a double ×.
  The handler is delegated on `document` — the inspire bar and the command sheet
  are rebuilt on view switches, and a per-node listener died with the node.

### Fixed

- **A follow-up older than the newest 300 could not be found.** `/api/followups`
  was capped at 300 rows and the browser searched that page, so typing a real
  follow-up's name (`blood vial`) returned "no follow-ups match this filter"
  while the row existed. `q` and `item_id` are now SQL clauses over the whole
  table, so search covers all ~1630 open follow-ups, not one page of them.

- **The URL rewound under a view opened straight after closing a post.**
  `closeDetail()` pops a history entry and the pop is async, so the follow-ups
  push landed first and the URL fell back to `/posts` a frame later. The chip
  path now awaits the pop before pushing the view.

- **Returning from a post no longer throws you to the top of the app (Android
  0.18.1).** Tabs were exclusive branches of one `when`, so opening a post removed
  the tab subtree and every scroll state inside it. A `SaveableStateHolder` keyed
  per tab keeps each tab's scroll offset and search text across that round trip.

- **The phone site is one sheet behind one button.** The bottom bar is posts /
  follow-ups / inspire; the floating button opens a sheet that takes its verb from
  the open tab (vault search, a scoped search in follow-ups / trash / cleanup, or
  "ask for an idea" with a brief/sparks toggle on inspire) and carries the same
  filters / sort / density / cleanup / trash / settings chips below it. Filters and
  sort drill into the sheet and one `back` returns. Density now actually changes
  the column count on a phone (3 / 2 / 1) — every masonry host used to clamp the
  card target to 150px, so all three presets produced the same layout. Cards on a
  phone are the picture alone; press and hold opens the action row.

- **Follow-ups, inspire and cleanup could not be opened on a phone.** The
  document click-outside handler closed any view whose id or button was not in its
  whitelist, and the bottom bar (and the floating button, and the drawer's parked
  panel host) were not in it: the view opened and was closed inside the same
  click. Settings only worked because it is not in that close list.

- **Sparks sheets could come back empty.** The schema wall required exactly
  `title` / `one_liner` / `why_now`, so a model that answered with `name` / `line`
  / `why` had every row dropped and the job failed with a bare count. Field reads
  now accept those aliases, and the failure message quotes the model's actual
  output (first 240 chars) instead of only a number.

- **Brief Gates.** Five deterministic checks now run on every brief, each with one
  corrective retry and no second model call:
  seeds are handed to the model as labelled evidence (`seed_evidence_block`) with
  the rotating lens kept on seeded runs; the returned JSON is validated against
  the picked kind (`briefcheck::validate` — required sections present, forbidden
  absent); the last ten brief titles and theme words are injected as "do not
  repeat" (`briefcheck::overlap`, retry past 40%); and two new per-line slop rules
  fire on briefs — `adjective-only` (a theme/part/step that carries no number, name
  or ref id) and `ungrounded` (a themes or parts section where nothing cites a
  ref). `score_brief` reports `rules: 9` and `vague_lines`.

- **Android 0.14.1: briefs can be deleted from the gallery, and the selection bar wears the same outline as its neighbours.** Long-press an inspire brief to pick it (tap toggles while picking); the tray shows `N selected` and one square outlined trash button, then `x`. New aggregate route `POST /api/inspire/delete` takes `{job_ids[]}` (max 200), skips jobs the worker still holds (`queued` / `working`), drops their preview runs, and answers `{deleted, skipped}`. The posts and follow-ups selection bars use the same outlined icon slot (`SelectionIcon`), matching the `x` button's hairline, and the inspire gallery card lost its small muted echo line under the title. versionCode 74.

- **Sparks: many ideas, not one build.** `mode=sparks` on `POST /api/inspire`
  returns 3–10 (default 8) one-line ideas off the same sampled references a
  brief would use — `{title, one_liner, why_now, refs}` each, no palette, no
  type, no steps. The schema is enforced in the engine: a row with no name or no
  line is dropped, duplicate titles collapse, a ref id outside the job's
  references is dropped, and fewer than three survivors fails the job instead of
  rendering a half page. `count` is clamped 3–10 on both sides.

- **MCP went from 25 tools to 32.** `inspire` now takes `seed_ids` like `brief`;
  new tools are `sparks`, `export_brief`, `delete_items`, `get_settings`,
  `set_settings`, `pause_source` and `resume_source`. Settings resolve to the
  authenticated username the auth middleware injects, so a tool write lands on
  the same row the website reads.

- **CLI operator parity.** `te brief --seed <id,id>` and `te inspire --seed`
  (plus `--kind`), `te sparks [--count N]` which prints a numbered scan sheet,
  `te rm <id>...` for bulk delete, `te settings [key=value ...]` which merges into
  the current settings, `te sources pause|resume <source>`, and
  `te export <job> [--json|--md|--html]` (JSON by default).

- **JSON brief artifact.** `GET /api/inspire/{job_id}/brief.json` returns
  `{job_id, state, updated_at, mode, result}` — the machine-readable sibling of
  the HTML and markdown exports.

- **Renders survive a reopen.** `GET /api/inspire/{job_id}` now carries
  `renders` (the last finished preview run for that job), so a brief reopened
  later still shows the samples generated for it.

- **Android 0.14.0: seeding, recipe reader, HTML export.** The selection bar
  carries a bolt and a trash button instead of wide text buttons: one long-press
  tray both builds and deletes, and the ids go into `runBrief(about, seedIds)`.
  The detail view has the bolt; the inspire tab fires the seeded brief the moment
  it opens. Recipe follow-ups open a reader sheet (body text, copy, `add to wiki`
  through `POST /api/followups/{fid}/wiki`, which finishes the follow-up) instead
  of the post detail, and a brief exports as the server's HTML
  (`GET /api/inspire/{job}/export`) through the system share sheet. versionCode
  73.

- **Extension options page is four blocks, two buttons.** Server, shortcuts,
  pull sources and auto-sync are collapsible and each one remembers whether it
  is open (`optionsOpen` in `storage.local`). The four pull-source URLs share
  one column width, the stop threshold moved to its own full-width row, the
  auto-sync checkbox sits on its label's baseline, and its helper copy is one
  line. Four buttons became two: `pull now`, which becomes `stop` while a pull
  runs, and `save settings`, which also proves the server answers; `run
  auto-sync now` is a quiet text action inside the auto-sync block. Every field
  is pre-filled for a single-user build from `defaults.js` — `null` in this
  repo, baked from `~/.secrets/taste-engine/extension-defaults.json` into a
  throwaway copy by `scripts/sign-extension.sh`. v1.7.1.

- **Groups.** k-means clusters over one fused image+text vector space, so a
  caption sits next to its picture instead of in a separate region. `GET
  /api/groups`, `/api/groups/random` (one coherent group the caller has not
  seen lately), `/api/groups/{id}`, and the `list_groups`, `random_group`,
  `get_group` MCP tools. No model call at request time: a fit takes about 3 s
  for 5300 items and runs at boot when the vault moves more than 10%.

### Fixed

- **Android: the inspire bar exists again.** It never rendered: InspireGallery
  dropped the caller's `weight(1f)` modifier and applied a fresh
  `fillMaxSize()`, so the brief grid claimed the whole column height and the
  bar (and every version of it before it) was pushed below the screen. The
  modifier is threaded through now. The bar itself is the posts bar exactly:
  search field, an arrow button that generates the brief, hamburger for
  filter/sort, and it stays visible while a brief or error is on screen. The
  arrow button came back out — the keyboard's enter fires the brief — and the
  duplicate navigation-inset padding that left a crimson gap between the bar
  and the tab bar is gone. v0.13.10 (versionCode 67).

- **Android: follow-ups got the vault search.** The bottom bar's "N open"
  label is now the same search field the posts bar uses, with the website's
  placeholder (`search the vault…`), and it filters the loaded follow-ups
  client-side on title/why/kind/item title — the exact fields web's
  `doSearch` branch filters. An empty match shows web's "no follow-ups match
  this filter." note. v0.13.11 (versionCode 68).

- **Android: per-surface search placeholders and sticky overflow sheets.**
  Posts keeps `search the vault…`, follow-ups reads `search follow-ups…`, the
  inspire ask field reads `ask for an idea…` (the web brief input's own
  placeholder). Tapping any chip in the inspire sort/kind sheet or the
  follow-ups status/kind sheet applies it and KEEPS the sheet open — the posts
  sheet already behaved this way, so all three now let you change sort, kind,
  status and grid back to back without reopening. Inspire gallery cards
  always render their cover image at the reference's real aspect (the payload
  already carried `thumb` + `aspect`; the app hid the image above two columns
  and squashed it to a square). One holdout left: the GridMenuSheet's grid
  chips still called `onDismiss()` after applying, so picking a column count
  closed the menu. They stay open now. v0.13.13 (versionCode 70).

- **Detail sections track their collapse state.** Toggling meta / explainer /
  similar on a card now writes the choice into the row settings, so the next
  card opens the way you left the last one instead of resetting to defaults.
  The state rides the existing settings sync (localStorage + `/api/settings`).

- **Inspire status text is centred on the page.** "writing the brief…" /
  "sampling your vault…" used to sit in the top-left of the inspire toolbar,
  above the ask bar. It now renders centred in the view (both axes) and the ask
  bar keeps its place. Cache-buster `?v=20261206-stagecenter3`.

- **Android 0.13.15: brief parity with the web.** The app brief drops the
  `type_system` block and the `build` section, and gains three things: a Logo
  Modernism mark with its one-line rationale, five font candidates from the local
  font engine with the TTF downloaded and rendered as the real face, and a
  `renders` section that is collapsed until you press "render 2 samples" (posts
  to `/api/inspire/preview`, polls, shows the two images). versionCode 72.

- **Font previews actually load now.** `@font-face` pointed at
  `/api/fontfile/{id}`, which needs the Basic header a font `src` cannot send, so
  every baked face silently fell back to the system stack (obvious on mobile).
  The route is now public `/fontfile/{id}`, the client only claims the face when
  `document.fonts.check` says it loaded, and `/api/fonts/pick` prefers dafont rows
  (real TTF) over Google rows (HTML specimen only). Cache-buster
  `?v=20261206-fontfile`.

- **Renders: two samples, real button.** The build-kind chip row is gone (kind
  comes from the ask text again). The render button is a white plate with a
  crimson label — an accent-filled button is crimson on crimson on the grid and
  read as plain text — and it renders two samples (`PREVIEW_COUNT = 2`).
  Cache-buster `?v=20261206-render2`.

- **Inspire brief is inspiration-only, with a renders button.** The horizontal
  "what should this direction become" bar is gone. The brief now carries a
  `renders` section, collapsed by default, with one button: press it and three
  samples are generated from the brief already on screen (no prompt to type),
  and the section expands when the pictures land. The `build` section is removed
  from the output. Fonts are now five real faces pulled from the local font
  engine (dafont / Google sources, baked into their own @font-face) instead of a
  model-guessed family name. Website and app briefs also carry a logo mark
  picked from the Logo Modernism archive with a one-line rationale, and a
  one-click `build` kind row (auto / website / app / game / object / electronics
  / 3d print / interior / print) so a brief no longer has to guess the kind from
  the phrasing. Cache-buster `?v=20261206-renderpick2`.

- **The panel collapse button holds its state.** Collapse or expand the side
  panel on one card and the next card opens the same way. The buttons used to
  only toggle `panel-open` on the current card; they now write `sidebarOpen` —
  the same setting behind "sidebar open by default" — so the choice syncs to
  localStorage, `/api/settings` and other devices. Cache-buster
  `?v=20261206-panelstate`.

- **Android: long-press a detail image to copy it.** The picture in an open
  card goes to the system clipboard as an image — fetch through the app's
  authed loader, a FileProvider-backed cache file, a `content://` URI on the
  clipboard — so any app can paste it. Tap still opens the full-screen
  viewer. v0.13.14 (versionCode 71).

- Follow-up cards clip their own content. The source-title line was a `<button>`,
  so it sized to its text and a YouTube-length title ran past the card's right
  edge; the card now caps and wraps every text block and clips anything that
  still cannot fit, and the DONE/DISMISS row shrinks and wraps at the tightest
  column width instead of overflowing.

- Groups no longer cluster screenshots by their chrome. A bulk-imported
  screenshot carries the title `screenshot · <date> · <platform>` and an image
  vector that describes a phone UI, so hundreds of unrelated saves shared both
  vectors. Import titles are now dropped from the text side, the explainer
  digest (summary, mood, style DNA, color words, tags) joins it, and screenshot
  items blend 0.2 image / 0.8 text while scenes keep 0.7 / 0.3. A finished
  explainer now re-fuses its item.

### Changed

- **One grid control for every tab.** Inspire's grid button now drives
  `settings.gridSize` instead of a private column counter: dense = 6 columns,
  regular = 3, exploded = 2, with the vault's own glyphs. The inspire gallery
  uses `column-count`, so the column number it advertises is the one that
  renders (a `column-width` calculation against a hardcoded 1100px produced 3
  columns on narrow windows while the button said 4).
- **Inspire wears the vault's clothes.** Its toolbar is geometrically the posts
  toolbar (72px, 12/18 padding, 48px controls, hairline before the tool cluster,
  no rule beneath), the filter and sort drawers are the same `--surface2` slab
  with merged chips and the posts transition curve, the brief body no longer
  nests a second 24px gutter inside the results gutter, and the submit button is
  an arrow because it builds rather than searches.
- **The rail needs a deliberate hover.** Expanding 60 -> 236px used to fire on
  any pass of the pointer, so sweeping the cursor to the left edge flashed the
  sidebar open and shut with the content snapping 176px sideways. It now opens
  after 160ms of rest and closes 220ms after the pointer leaves, and the wall is
  invisible (not merely covered) while a full-page view is open, so nothing
  shows through the strip the animated rail uncovers.
- **Follow-ups header is just the title.** The per-view refresh button, the
  "N follow-ups waiting" line and the rule under the header are gone; the
  toolbar's refresh slot stays hidden for follow-ups (trash and cleanup keep
  theirs) instead of leaving an empty ghost button.
- **View transitions are one path.** Every full-page view reveals through
  `fadeInView()` / `revealView()`: unhide at opacity 0, let the loader say when
  its first chunk is mounted, then fade 160ms over a layout that is already
  final. Previously each opener built its list inside the same task that
  unhid the element, so heavy tabs (follow-ups, trash, settings) finished their
  `viewIn` animation before the first painted frame and snapped while light
  tabs looked smooth. The vault wall is hidden for the frames a view spends
  held invisible, so a slow tab no longer flashes the posts grid first.

- Item vectors now blend the image mean (0.7) with the CLIP text embedding of
  title and body (0.3). Search and similar cards use the blended vector, so
  text on a saved post improves its neighbours. `POST
  /api/admin/recompute-fused` performs the one-time rewrite and is idempotent.
- `ORT_LIB_DIR` accepts a versioned soname (`libonnxruntime.so.1.30.0`); it
  previously required an unversioned `libonnxruntime.so`.

## [0.1.0] - 2026-10-18

First public release. Self-hosted single-user vault: one Rust binary serves the
SPA, the REST API and the MCP server on port 8770.

### Added

- **Capture.** Browser extension for Chrome, Edge, Brave, Firefox and Zen. One
  click saves a post, or pulls a whole saved collection on a schedule. Android
  app with grid, detail and share target.
- **Thirteen sources** in a declarative registry (`sources.rs`): X, Instagram,
  Pinterest, Reddit, YouTube, TikTok, Threads, Bluesky, Tumblr, Are.na, Cosmos,
  Steam, Spotify. Adding one is a row plus an extractor.
- **Search.** Keyword (exact, stemmed, explainer full-text) plus CLIP visual
  similarity in one vector space. Hue, source, kind and tag filters.
- **Color profiling.** Dominant palette, hue bucket and color words per item.
- **Explainers and follow-ups.** Per-item summary with style DNA, mood, visuals
  and tags, plus extracted actions with real store, map and stream links.
- **Inspire.** Design directions synthesized from your own references.
- **Cleanup.** Duplicate and near-duplicate detection with bulk delete.
- **20 MCP tools** over HTTP on the same port, sharing one code path with REST.
- **`te` CLI** for scripted use: `ls`, `search`, `save`, `sources`, `gates`,
  `origin`, `token`.
- **API tokens.** Revocable bearer credentials, SHA-256 at rest, plaintext shown
  once. Basic auth stays for the browser.
- **Per-source gate.** Persisted 429 cooldowns, `Retry-After` honoured, 30-minute
  challenge stop, 15-minute breaker, hourly and daily budgets, manual pause.
  A crash or restart cannot re-hammer a rate-limited platform.
- **Lossless originals.** Media is stored byte-identical. Previews are the only
  derivatives, and `GET /api/media/{id}/origin` returns a verifiable hash.

### Changed

- The container builds from source in a multi-stage image, so a clean clone
  needs no host Rust toolchain. The runtime base matches the builder's glibc.
- The SPA is baked into the image. `docker run` alone serves the UI, and Compose
  bind-mounts `web/` over it for hot editing.
- `PORT` defaults to 8770 inside the image, matching `EXPOSE` and the healthcheck.

### Removed

- Screen capture and rewind moved to a separate project (LifeLog). This repo
  never records your screen.
- The Android screenshot listener and the accessibility service went with it.

[Unreleased]: https://github.com/nikhilnair31/tasteengine/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/nikhilnair31/tasteengine/releases/tag/v0.1.0
