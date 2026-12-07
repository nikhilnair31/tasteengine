# Taste Engine

> A vault that remembers how a thing looked, not just what it was called.

Self-hosted visual bookmark vault. Save a post from your browser, then find it
again by look and feel: CLIP similarity search, the dominant palette, a hue
filter, and an AI explainer written against your own saved taste. One Rust
binary serves the website, the REST API and the MCP server on **:8770**. Your
library lives on your disk, in SQLite and a media folder you can copy.

![Taste Engine: a crimson grid of saved references, search by look and feel](docs/screenshot.jpg)

## What is in the box

| Piece | Where | How you run it |
|---|---|---|
| Backend: REST API, pipeline, CLIP search, MCP | `backend/` | one Docker container (`make image && make up`) |
| Website | `web/` | served by the backend, no build step |
| REST API | `backend/src/main.rs` | `http://localhost:8770/api/*`, documented in `docs/api.md` |
| MCP server | `backend/src/mcp.rs` | `http://localhost:8770/mcp`, 34 tools, documented in `docs/mcp.md` |
| Browser extensions | `extension/chrome/`, `extension/firefox/` | load unpacked, or `make ext` |
| Android app | `android/` | release APK from `./gradlew :app:assembleRelease` (sign with your own keystore) |
| CLI | `backend/src/bin/te.rs` | `docker exec taste-engine /app/te` — `ls`, `search`, `save`, `detail`, `delete`, `rm`, `explain`, `refresh`, `note`, `tags`, `followup`, `trash`, `cleanup`, `inspire`, `brief`, `sparks`, `preview`, `export`, `settings`, `slop`, `import`, `sources`, `gates`, `origin`, `token` |
| Slop score | `backend/src/slop/` | `POST /api/slop` with raw HTML |

Every piece talks to the one backend with HTTP Basic (`TV_USER` / `TV_PASS`) or a
bearer token from `te token create`.

## Install

### Docker (the normal path)

```bash
git clone https://github.com/nikhilnair31/tasteengine.git && cd tasteengine
cp .env.example .env            # set TV_USER, TV_PASS, OPENROUTER_API_KEY
make weights                    # 580MB of CLIP weights, checksum-verified
make image && make up           # compiles inside the image: no host toolchain
                                # cold build ~9 min on 4 cores, then cached
make test                       # 50 contract checks against the live stack
```

Open http://localhost:8770 and sign in with `TV_USER` / `TV_PASS`.

The container needs a user-defined Docker network for DNS to work reliably. The
Compose file defines one. `mem_limit` is 2 GB: the CLIP ONNX sessions dominate
RSS. Bind it to localhost and put a reverse proxy in front if it faces the
internet.

### From source, without Docker

```bash
cargo build --release --manifest-path backend/Cargo.toml
set -a && . ./.env && set +a
./backend/target/release/taste-engine-rs
```

`make build` wraps the same command in a 7 GB memory scope on Linux, which
keeps the compile from thrashing a small box. On macOS, run cargo directly.

### CLIP weights

Search compares a saved image, or a typed phrase, against a 512-number vector.
Both sides of that comparison come from CLIP ViT-B/32, a model OpenAI trained.
This project does not train it. `backend/scripts/export_clip.py` converts the
published PyTorch weights to ONNX once, and the server loads the two files with
ONNX Runtime.

They are not in git. `clip_text.onnx` is 254MB, `clip_vision.onnx` is 352MB, and
GitHub rejects blobs over 100MB. Get them one of two ways:

```bash
make weights     # download from this repo's release assets, checksummed
```

or build them yourself, which needs PyTorch:

```bash
pip install torch transformers sentence-transformers onnxruntime numpy
python3 backend/scripts/export_clip.py
make models
```

`backend/models/CHECKSUMS.txt` holds the sha256 of the exact bytes this code is
tested against. Both commands verify it and refuse a mismatch. That check
matters because a damaged ONNX still loads and then answers with nonsense.

Why a download, and not a fetch at run time? Three reasons. A cold start would
block on 580MB. An offline vault has to keep working. And a pinned sha256 is
reproducible, while whatever the model hub serves next month is not. The files
are read once at startup and memory-mapped.

Without them the grid, notes and the API work. Search, embeddings and the
inspire preview do not.

The Docker image also carries ONNX Runtime 1.30.0, pinned and checksummed at
build time, because the embedder loads it dynamically: without it the server
starts and then panics on the first search. A source build needs the library on
the loader path, or `ORT_DYLIB_PATH` pointing at it.

### Browser extension

Load `extension/chrome` unpacked in Chrome, Edge or Brave. For Firefox and Zen,
load `extension/firefox` or the packaged `dist/taste-engine-saver.xpi`.

The extension is save-only by design: save the tab, save an image or a rendered
selection, CSV import, pull from your saved collections, open the vault, and
settings. It never searches, tags, seeds or deletes — those verbs stay in the
vault, so an extension bug cannot destroy a library.

The options page is four collapsible blocks — server, shortcuts, pull sources,
auto-sync — and each block remembers whether it is open. There are two buttons:
`pull now`, which becomes `stop` while a pull runs, and `save settings`, which
also proves the server answers. `run auto-sync now` is a quiet text action
inside the auto-sync block. The four pull-source URLs share one column width,
the stop threshold has its own full-width row, and every field is pre-filled
for a single-user build.

Those pre-filled values come from `defaults.js`, which ships as `null` in this
repo. `scripts/sign-extension.sh` rewrites it inside a throwaway build copy
from `~/.secrets/taste-engine/extension-defaults.json` right before signing, so
no server address, handle or credential is ever committed.

Auto-sync of saved collections is off by default. When enabled it runs on a
1/3/6/12/24-hour alarm, and only while the browser is open.

`make ext` packages both variants into `dist/`. `scripts/sign-extension.sh`
signs the Firefox/Zen build through the AMO unlisted API and writes
`dist/taste-engine-saver-<version>-signed.xpi`: Zen's release channel refuses an
unsigned XPI, so a signed artifact is the only permanent install.

AMO no longer guarantees the old five-minute auto-approval for unlisted builds.
Submissions can be held for human review for days before they are signed, and
`web-ext sign` gives up after 30 minutes even though the upload stays queued. So
the signing path is two steps: sign, then wait.

```bash
./scripts/sign-extension.sh                 # upload; may stop at "awaiting approval"
./scripts/wait-signed-xpi.py <version-id>   # poll until signed, download, verify
```

`wait-signed-xpi.py` exits when the version's file status flips to `public`,
checks the `META-INF` signature, and with `--deliver` copies the artifact to
another machine and compares sha256 on both ends. Uploading again while a
version is queued does not speed it up — each upload joins the back of the same
queue — so give it time before bumping the version.

### Android

```bash
cd android && ./gradlew :app:assembleDebug
```

For a release APK, export `KEYSTORE_PATH`, `KEYSTORE_PASSWORD`, `KEY_ALIAS` and
`KEY_PASSWORD`, then run `./gradlew :app:assembleRelease`. The app must be signed
with the same key as any earlier install, or Android refuses to update it.

The server URL is editable on the login screen and in Settings. The shipped
default is `http://localhost:8770`, which reaches a server on the same device.
From an emulator, use `http://10.0.2.2:8770`.

The app is a client: grid, detail, and a share target, so any app's share sheet
can save into the vault. Selection bars are icon-only with the same hairline as
the buttons beside them: posts carry a bolt (build from the selection) and a
trash, follow-ups carry done and dismiss, and the inspire gallery carries a
trash for the long-pressed briefs. Current build: 0.15.0 (versionCode 75). There is no desktop app and no screen capture in this
repo. Capture happens only where you point it: the extension, the share sheet,
the CLI, or an agent over MCP.

### CLI

```bash
te token create my-laptop      # prints the token once
export TE_URL=http://localhost:8770 TE_TOKEN=te_...
te save https://x.com/user/status/1
te search "moody industrial" --limit 10
te ls --kind image --source pinterest
te brief "a handheld synth" --seed <item_id>   # one concrete build, seeded
te sparks --count 6                            # six one-line ideas instead
te preview <job_id>                            # render 2 samples from that brief
te export <job_id> --json                      # the machine-readable artifact
te settings gridSize=6                         # merge, not replace
te sources pause x                             # stop pulling one source
te gates                        # per-source cooldowns and budgets
te origin <media_id>            # proves the stored original is byte-identical
```

`te` also reads `TV_USER`/`TV_PASS` when `TE_BASIC` is unset, so
`docker exec taste-engine /app/te gates` works inside the container.

## Library

- **Save anything.** A link, an image, a video, a note, or a page pulled by the
  extension. X, Instagram, Pinterest, Reddit, YouTube, TikTok, Threads,
  Bluesky, Tumblr, Are.na, Cosmos, Steam, Spotify and any OpenGraph site are
  recognised.
- **Search by look.** Keyword search (exact, stemmed, explainer full-text) then
  CLIP visual similarity in the same vector space.
- **Color profiling.** Dominant palette, hue bucket and color words per item.
  The grid filters by hue.
- **Explainers.** Per-item summary: style DNA, mood, visuals, tags, and
  follow-up actions.
- **Follow-ups.** Extracted actions with real store, map or stream links.
- **Cleanup.** Duplicate and near-duplicate detection with bulk delete.
- **Inspire.** Design directions synthesized from your own references.
- **Agent access.** MCP tools to search, browse (contact sheets), read and
  save, sharing one code path with the REST API.

The website has four full-page surfaces beside the wall: follow-ups, inspire,
cleanup and trash, plus settings. They share the wall's toolbar geometry, one
grid-size control (dense / regular / exploded) and one reveal transition — a
view fades in only once its first chunk of content is mounted, so a slow tab
never shows a blank page or the wall underneath it.

Inspire briefs are inspiration, not a spec: pick a build kind with one click,
read themes / palette / five real typefaces from the local font engine, and press
`renders` to generate two samples from the brief itself — no prompt to type.
Website and app briefs also get a logo mark from the Logo Modernism archive with
a one-line reason it fits.

On the website a brief reads ask → kind → quality: the ask is the heading, and
every section (logo, themes, palette, font, renders, make, steal, build prompt,
refs) is a collapsible block with no dividers between them. With a brief open the
ask bar and the filter / sort / grid-size controls step aside, because they belong
to the briefs gallery, not to a single brief. Renders are stored per job, so
reopening a brief still shows the samples you generated.

The gallery is also where briefs are cleaned up: `POST /api/inspire/delete` takes
`job_ids[]` and drops finished jobs (a job the worker still holds is skipped).
The Android app drives it from a long-press selection in the gallery.

What a card looks like stays put: the detail panel's collapse button and the
meta / explainer / similar section toggles write into the same settings the
settings page edits, so the next card opens exactly the way you left the last
one. On the inspire page the build status ("writing the brief…") sits centred in
the view rather than in a corner of the toolbar.

### Where an inspire starts from

An inspire can be seeded by posts rather than typed from scratch:

- **Website, mouse.** A card's hover cluster starts with a 40px bolt. A click
  fires a brief from that post immediately; press and hold (550ms) opens one
  prefilled steer line — `build around <title> — keep <trait>` — you can edit
  before firing. The detail view carries the same bolt with the same two
  gestures, and ctrl/shift-click collects cards into a tray with
  `inspire from N`, which opens the same steer sheet with every card as a seed.
- **Android.** The detail view has the bolt, and long-press collects cards into a
  selection bar with a bolt button (build from the selection) and a trash button
  (delete it). The inspire tab fires the brief the moment it opens — the tap and
  the job have nothing in between.
- **Website, touch.** Every card carries one 40px bolt, so mobile web seeds a
  brief from the grid instead of the detail view alone. Long-press a card to
  reveal its full action row and start a selection; taps then add or remove
  cards from the tray, which needs no modifier key, and the tray's `inspire N`
  fires the seeds and clears itself.

Firing a seeded inspire spends the tray and restores the wall's scroll position
when you come back, so a detour through inspire does not cost you your place.

### Surface parity

The three interaction surfaces do not yet do the same things, and knowing which
one you are on matters:

| Capability | Desktop web | Mobile web | Android |
|---|---|---|---|
| Seed a post into an inspire | hover bolt (hold to steer), detail bolt, bulk "inspire from N" | bolt on the card, detail bolt, tray "inspire N" | detail bolt, tray bolt |
| Bulk selection | ctrl/shift-click on posts, the briefs grid and follow-ups | long-press a card, then tap to add or remove | long-press, then tap |
| Card corner actions | bolt, open, copy, delete on hover; delete separated by a gap | one 40px bolt; full row on long-press | — |
| Follow-up status filter | yes | yes | yes (view sheet: open / done / dismissed) |
| Delete briefs from the gallery | — | — | long-press + tray delete |
| Recipe reader, follow-up → wiki | yes | yes | yes (reader sheet, copy, add to wiki) |
| Brief export | HTML file + copy | HTML file + copy | HTML through the share sheet + copy markdown |

The agent surfaces follow the same rule, and now match the API: `POST /api/inspire`
accepts `seed_id` and `seed_ids`, and so do the MCP `inspire` and `brief` tools
and `te brief --seed` / `te inspire --seed`. A direction job can therefore be
seeded from the website, from an agent and from the CLI alike.

Deliberate differences, not gaps: Android settings stay local to the device, and
Android has no note attach, tag editing or CSV import. Operator tooling (source
gates, tokens, slop scoring, imports, duplicate and cluster recompute) lives in
the CLI, the REST API and MCP only, on every platform.

### Brief quality and seeding (shipped, Dec 6 2026)

Five deterministic gates run on every brief before it reaches a client. No second
model call, one corrective retry each:

1. **Seeds are evidence.** A seeded run hands the model the seed's own text,
   explainer and palette as a labelled reference, above the numbered vault refs,
   and keeps the rotating lens so consecutive seeds cannot collapse onto the same
   face value.
2. **A kind contract.** The returned JSON is validated against the kind that was
   picked: an electronics brief must carry a bill of materials, a power budget and
   a pin table and must not carry a type system; a game brief must carry a core
   loop, mechanics with input/feedback/fail states, a premise and a scope ceiling.
   A violation gets one corrective retry, then fails loudly.
3. **A per-line slop rule.** Every theme, part and step must carry a number, a
   name or a ref id; adjective-only lines and ungrounded sections fire named rules
   (`adjective-only`, `ungrounded`) and count against the slop score.
4. **Recency dedupe.** The last ten brief titles and theme words are injected as
   "do not repeat", with one retry when overlap passes 40%.
5. **Slop gate.** A brief scoring 31 or worse gets one rewrite pass and the
   lower-scoring version wins.

### Sparks (shipped, Dec 6 2026)

`mode=sparks` on `POST /api/inspire` returns 3–10 (default 8) one-line ideas off
the same sampled references a brief would use — `{title, one_liner, why_now,
refs}` each, no palette, no type, no steps. The schema is enforced server-side:
a spark with no name or no line is dropped, duplicate names collapse, and a ref
id that is not one of the job's references is dropped rather than rendered as a
dead chip. Clients stay dumb — whatever comes back is already valid.

Same task, five doorways: the steer sheet on the website (`1 build` / `sparks`,
press and hold a card's bolt), the inspire sheet on Android (mode chips), the
`sparks` MCP tool, `te sparks "an idea" --count 6`, and the REST mode. `count` is
clamped 3–10 on both sides. A sparks sheet reopens from the Inspire gallery on
both clients, and its refs open the saved post they came from.

### Operator parity (shipped, Dec 6 2026)

The CLI, MCP and REST now cover the same verbs:

| Verb | REST | MCP | CLI |
|---|---|---|---|
| Seed a job | `seed_id`, `seed_ids` | `seed_ids` on `brief`, `inspire`, `sparks` | `--seed id,id` |
| One build | `mode=brief` | `brief` | `te brief` |
| Ideas, not one build | `mode=sparks` | `sparks` | `te sparks` |
| Direction | `mode=direction` | `inspire` | `te inspire` |
| Bulk delete | `POST /api/cleanup/delete` | `delete_items` | `te rm <id>...` |
| Settings | `GET` / `PUT /api/settings` | `get_settings`, `set_settings` | `te settings [k=v]` |
| Source gates | `POST /api/sources/{s}/pause` / `resume` | `pause_source`, `resume_source` | `te sources pause\|resume <s>` |
| JSON export | `GET /api/inspire/{job}/brief.json` | `export_brief` | `te export <job> --json` |

`te settings key=value` merges into the current settings rather than replacing
them, because a replace would wipe every other key. `te export` defaults to the
JSON artifact, which is what an agent can consume; `--md` and `--html` reach the
markdown and the self-contained page.

### What the last pass shipped (desktop website, Dec 6 2026)

**Brief page**
- Ask → kind → quality order; the chip that echoed the ask is gone (the ask is
  the heading).
- Typography explainer line removed.
- Renders are stored per brief job, so a reopened brief shows its samples.
- Every brief section is collapsible, with no hairline dividers.
- The ask field, the build button and the filter / sort / grid-size controls hide
  while a brief is open and return with the gallery.

**Selection**
- One selection module for posts, the briefs grid and follow-ups: same modifier,
  same shift-range, same tray (`SEL_HOSTS` / `selToggle` / `selRange`).
- Ctrl/shift multi-select on the briefs grid (verb: export as markdown) and on
  follow-ups (verbs: done, dismiss).
- Follow-ups keeps the toolbar search only; its in-view search box is gone.

**Card and tabs**
- The bolt moves first in the card cluster, a gap separates delete, and every
  card button is a 40px target.
- Press and hold any seed bolt for the prefilled steer sheet; a plain click still
  fires at once. The tray clears on fire and the wall's scroll position is
  restored when you return.

All four brief jobs shipped: seeds are labelled evidence, the kind contract and
the per-line slop gate are enforced with one corrective retry, recency dedupe is in,
and `sparks` mode exists on every surface.

### What the next pass does

**Surfaces**
- Desktop web: shipped — the bolt opens an optional prefilled steer sheet while a
  plain tap still fires; bolt moves first in the card cluster with a gap before
  delete at a 40px target; selection clears on fire; grid scroll restores on
  return.
- Mobile web: shipped — `@media (hover:none), (pointer: coarse)` gives every card
  one 40px bolt (the rest of the row opens on long-press), long-press starts a
  selection, and the seed tray works with no modifier key and clears itself when
  it fires.
- Android: shipped in 0.14.0 — a bolt and a trash button in the selection bar
  feeding `seedIds`, a bolt in the detail view, the follow-up status filter, a
  recipe reader with follow-up-to-wiki, and HTML export through the share sheet.
- CLI, MCP and API: seed flags on `brief` and `inspire`, a `sparks` verb and tool,
  bulk delete verbs, settings and source pause / resume, and a JSON export per job.
- Extension: save-only by design — save tab, CSV import, autosync, open vault,
  settings. No search, seeding, delete or bulk action. Its options page is four
  collapsible blocks that remember their state, one width for the source URL
  inputs, a full-width stop-threshold row, every field pre-filled for a
  single-user setup, the schedule checkbox on its label's baseline, one-line
  auto-sync copy, and two buttons instead of four (`pull now`, which becomes
  `stop`, plus `save settings`). Shipped in 1.7.2.

## How sourcing works (and your responsibility)

Capture runs on your session, in your browser. There is no scraping server in
the middle, and no credential ever reaches this software's authors.

A save of an X, Instagram or Pinterest post is pulled by the extension inside
the tab you are already logged into. The server fetches media and OpenGraph
data, and it paces every one of those fetches through a per-source gate:

| Behaviour | Detail |
|---|---|
| Persisted cooldowns | A 429 is stored in SQLite, so a restart cannot re-hammer a rate-limited platform |
| Backoff | `Retry-After` honoured, then 300s doubling per failure, capped at 6h |
| Challenge stop | 401/403 parks the source for 30 minutes instead of retrying |
| Breaker | Three failures in a row park the source for 15 minutes |
| Budgets | `TV_GATE_PER_HOUR` (120) and `TV_GATE_PER_DAY` (1200) per source |
| Manual control | `te gates`, or `POST /api/sources/{id}/pause` |

Because that traffic comes from your account, the consequence of over-using a
platform is yours. A rate limiter is not permission: read each platform's terms
before you point this at your own saved collections. `POST /api/sources/{id}/report`
exists so a scraper can report what it saw and cool the source down before the
account is at risk.

## Configuration

`.env` at the repo root, read by Compose and by the binary.

| Key | Meaning |
|---|---|
| `PORT` | listen port, default 8770 |
| `TV_USER`, `TV_PASS` | HTTP Basic, single user |
| `TV_DATA_DIR` | SQLite database and media (`/data` in the container) |
| `TV_FRONTEND_DIR` | SPA root (`/app/frontend`) |
| `TV_MODELS_DIR` | CLIP ONNX directory (`/app/models`) |
| `TV_PROMPTS_DIR` | prompt files (`/app/prompts`) |
| `OPENROUTER_API_KEY` | explainers, Inspire, image analysis |
| `EXPLAINER_MODEL` | default `google/gemini-2.5-flash` |
| `ORT_DYLIB_PATH` | override the onnxruntime that ships in the image (source builds) |
| `TV_GATE_PER_HOUR`, `TV_GATE_PER_DAY` | per-source request budgets |
| `TV_BROWSER_USER` | user id for the optional browser-automation resolver |
| `TV_SHARE_TOKEN` | optional auth bypass for the share endpoint |

## Architecture

```
browser extension / android app / CLI / any HTTP client
        │  HTTP Basic, or Bearer token
        ▼
   backend :8770 ──┬── SQLite      data/vault.db
                   ├── media       data/media/   (originals, never re-encoded)
                   ├── CLIP        backend/models/*.onnx (text + vision)
                   ├── pipeline    ingest → media → embed → colors → OCR → explainer
                   └── MCP         POST /mcp (32 tools, same code path as REST)
```

`/healthz` and the SPA assets are open. Every API, media and MCP call needs
Basic auth or a bearer token. The schema is created on first boot from
`backend/schema.sql`, and missing data directories are created, so a fresh
clone needs no migration step.

## Development

```bash
make build      # cargo build --release (7 GB memory scope on Linux)
make image      # build the image (compiles the crate in a build stage)
make up         # start the container
make restart    # recreate it, needed after a .env change
make logs
make test       # contract test against the running stack (see below)
make ext        # package both extensions into dist/
make backup     # WAL-safe SQLite backup + media copy
```

`web/` and the prompt files are bind-mounted, so editing the SPA needs no
rebuild. A prompt change needs a restart: the file is read once at boot.

### Your taste profile

The explainer describes items in your own terms. Write those terms in
`backend/app/taste_profile.txt`: who you are, the colors you return to, the type
you collect, the moods you like, the materials you build with. Lines starting
with `#` are ignored, and the shipped file holds only comments, so a fresh
install carries no profile of anyone else.

The profile is spliced into `explainer_prompt.txt` at the `{{TASTE_PROFILE}}`
marker. With no profile, the explainer judges each item on its own evidence and
states no personal facts.

### Testing

`make test` runs `scripts/smoke-image.sh`: 50 checks that assert, rather than
print. It covers the SPA being served from the image, every JSON route and its
content type, auth on both credential types, saving a note and an image,
similarity, token create/use/revoke, an unknown `/api` path answering 404 JSON
instead of the HTML fallback, path traversal, and a panic-free log. Pass
`TV_URL`, `TV_USER`, `TV_PASS` to point it anywhere; add `TV_CONTAINER` to also
check the container user, the healthcheck and the log. `TV_STRICT_MODELS=1`
additionally requires search to return the note it just saved, so it proves the
CLIP path end to end.

CI runs four jobs: `cargo fmt` and `cargo clippy`, the unit tests, a weights job
that proves a 404 leaves no file and a checksum mismatch is rejected, and an
image job that builds the container, boots it with nothing but a data dir, runs
the contract test, restarts it to prove the data survived, and drives the CLI
with a bearer token. The release workflow pulls the image it just pushed and
runs the same contract test against that, so the published artifact is tested
rather than assumed.

| Path | What it is |
|---|---|
| `backend/` | Rust service (axum): REST, MCP, pipeline, CLIP, explainers, inspire |
| `backend/app/` | explainer and inspire prompts |
| `backend/models/` | CLIP weights, not committed |
| `web/` | vanilla-JS SPA, no build step |
| `extension/chrome/`, `extension/firefox/` | same code, different manifest |
| `android/` | Kotlin + Compose client |
| `docs/` | API, MCP, design language |
| `scripts/` | packaging, smoke test, backup, backfills |

## Assistant and MCP

Pond-style agent use, without a Pond. The MCP server speaks HTTP on the same
port, so one URL serves the app and the agent:

```json
{
  "mcpServers": {
    "taste-engine": {
      "url": "http://localhost:8770/mcp",
      "headers": { "Authorization": "Basic <base64 user:pass>" }
    }
  }
}
```

34 tools. Read: `search_vault`, `browse_vault`, `retrieve_vault_context`,
`get_vault_images`, `get_item`, `similar_items`, `vault_meta`, `list_followups`,
`inspire_styles`, `import_bookmarks`, `get_settings`, `export_brief`. Jobs:
`inspire`, `inspire_status`, `brief`, `brief_status`, `sparks`, `preview`,
`preview_status`, `explain_item`.
Write: `save_url`, `save_text`, `delete_item`, `delete_items`,
`set_followup_status`, `attach_note`, `set_tags`, `trash_restore`,
`trash_destroy`, `cleanup_delete`, `set_settings`, `pause_source`,
`resume_source`. Pure: `slop_score`.

`brief`, `inspire` and `sparks` all take `seed_ids`, so an agent can start from
the same posts a person would tap. Every job tool returns `{job_id}` and takes
`wait_seconds` to block instead of polling.

`browse_vault` answers with one numbered contact sheet instead of N image
round trips. Tools and REST routes share one code path, so search results never
disagree.

## Slop score

An idea is only worth showing if it does not read like every other model's
output. Every build brief is scored against named AI-made design tells before it
reaches a client: violet-to-blue default palettes, gradient/glow/glass surface
language, filler copy ("seamless", "robust", "elevate"), emoji decoration,
all-caps eyebrows, and a build prompt too thin to hand to an agent.

If a brief scores 31 or worse (`obvious`), one rewrite pass tries to clean it and
the lower-scoring version wins. The score travels in the job result as `slop`,
and both the website and the Android app print `quality N/100 · band` with every
rule that fired. `POST /api/slop` scores arbitrary markup with the same named
rules (0–100, lower is better). Pure functions, no model call.

The rules follow the named AI-slop dimensions published with Contra Labs' Frontier
Design Benchmark. It is an audit gate, not a benchmark: fifteen weighted rules,
each one named, so a generated page can be fixed instead of just judged.

## Documentation

- [`docs/api.md`](docs/api.md): every REST route.
- [`docs/mcp.md`](docs/mcp.md): the MCP tools and their schema rules.
- [`docs/design-language.md`](docs/design-language.md): palette, surfaces,
  dither rules.
- [`docs/feature-parity.md`](docs/feature-parity.md): what web, Android, API,
  MCP, CLI and the extension each actually do, and the real gaps.
- [`docs/android-handoff.md`](docs/android-handoff.md): the Android client's file
  map, build/ship path, the API traps, and what the website changed that the app
  should mirror.
- `backend/models/README.md`: the two ONNX files and how to build them.

## License

MIT. See [LICENSE](LICENSE).
