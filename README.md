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
| REST API | `backend/src/main.rs` | `http://localhost:8770/api/*`, see `docs/api.md` |
| MCP server | `backend/src/mcp.rs` | `http://localhost:8770/mcp`, 35 tools, see `docs/mcp.md` |
| Browser extension | `extension/chrome/`, `extension/firefox/` | load unpacked, or `make ext` |
| Android app | `android/` | `./gradlew :app:assembleRelease` (sign with your own keystore) |
| CLI | `backend/src/bin/te.rs` | `docker exec taste-engine /app/te`, see below |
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
make test                       # 50 contract checks against the live stack
```

Open http://localhost:8770 and sign in with `TV_USER` / `TV_PASS`.

The container needs a user-defined Docker network for DNS to work reliably, which
the Compose file defines. `mem_limit` is 2 GB: the CLIP ONNX sessions dominate
RSS. Bind it to localhost and put a reverse proxy in front if it faces the
internet.

### From source, without Docker

```bash
cargo build --release --manifest-path backend/Cargo.toml
set -a && . ./.env && set +a
./backend/target/release/taste-engine-rs
```

`make build` wraps the same command in a 7 GB memory scope on Linux, which keeps
the compile from thrashing a small box. On macOS, run cargo directly.

### CLIP weights

Search compares a saved image, or a typed phrase, against a 512-number vector.
Both sides of that comparison come from CLIP ViT-B/32, a model OpenAI trained.
This project does not train it. `backend/scripts/export_clip.py` converts the
published PyTorch weights to ONNX once, and the server loads the two files with
ONNX Runtime.

The files are not in git: `clip_text.onnx` is 254MB, `clip_vision.onnx` is 352MB,
and GitHub rejects blobs over 100MB. Get them one of two ways:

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
tested against. Both commands verify it and refuse a mismatch, because a damaged
ONNX still loads and then answers with nonsense. A download rather than a runtime
fetch keeps a cold start off the network, keeps an offline vault working, and
pins bytes that are reproducible. The files are read once at startup and
memory-mapped.

Without them the grid, notes and the API work; search, embeddings and the inspire
preview do not.

The Docker image carries ONNX Runtime 1.30.0, pinned and checksummed at build
time, because the embedder loads it dynamically: without it the server starts and
then panics on the first search. A source build needs the library on the loader
path, or `ORT_DYLIB_PATH` pointing at it.

## The website

The wall is the default view: image-first masonry cards, one grid-size control
(dense / regular / exploded), chip filters that fold away, and a search box that
searches by words and by look. Beside it sit four full-page surfaces —
follow-ups, inspire, cleanup, trash — plus settings. They share the wall's
toolbar geometry, and each one fades in only once its first chunk of content is
mounted, so a slow tab never shows a blank page or the wall underneath it.

A card's hover cluster is bolt (inspire from this post), open, copy, delete. The
bolt fires at once on a click; press and hold 550 ms and one prefilled steer line
opens first. Ctrl/shift-click collects cards into a tray with the same verbs, and
one selection module drives the posts grid, the briefs gallery and follow-ups, so
all three behave the same way.

### Follow-ups

The follow-ups view pages like the wall: sixty rows per request, and the next
page arrives when the tail of the list comes into reach. Search, kind, status
and sort are resolved by the server, so a filter covers every open follow-up
rather than the rows already loaded. Kind counts appear only once the whole
filtered set is in, because a count that creeps up while you scroll reads as a
bug.

A post's `N follow-ups` chip opens this view scoped to that post, with the post's
title in the search box. A post with four follow-ups shows four cards, and
clearing the box returns the full list.

Every search bar and ask bar carries a small clear (×) at its right end while it
holds text. Clearing re-runs the search on the vault surfaces; on the inspire
ask bar it only empties the field.

### Colours in a post

A palette swatch copies its hex on click and confirms it with a tick for a
moment. Shift-click, cmd-click, ctrl-click or alt-click adds that colour to the
palette filter instead, so several swatches make a multi-colour search and each
chosen colour keeps a ring. The explainer prose does not repeat colour values:
the swatch row above it is the colour reference.

### On a phone

Below 561px the site becomes a three-tab app: posts, follow-ups, inspire. The bar
along the bottom switches views, and everything else hides behind one floating
button: it opens a single sheet whose first field follows the tab — vault search
on posts, a scoped search inside follow-ups, trash or cleanup, and "ask for an
idea" with a brief/sparks toggle on inspire. The same sheet carries filters, sort
and density, then cleanup, trash and settings; filters and sort take the sheet
over and one `back` returns to the list. Phone density is three columns (dense),
two (regular) or one (exploded).

Cards on a phone are the picture alone: no hover cluster, no per-card icons. Press
and hold a card to open its action row and start a selection. The inspire tab is
the same wall — briefs render as pictures, and an open brief uses the wall's
gutters rather than a second inset.

### Browser extension

Load `extension/chrome` unpacked in Chrome, Edge or Brave. For Firefox and Zen,
load `extension/firefox` or the packaged `dist/taste-engine-saver.xpi`.

The extension is save-only by design: save the tab, save an image or a rendered
selection, CSV import, pull from your saved collections, open the vault, and
settings. It never searches, tags, seeds or deletes. Those verbs stay in the
vault, so an extension bug cannot destroy a library.

The options page is four collapsible blocks — server, shortcuts, pull sources,
auto-sync — and each block remembers whether it is open. Two buttons: `pull now`,
which becomes `stop` while a pull runs, and `save settings`, which also proves the
server answers. `run auto-sync now` is a quiet text action inside the auto-sync
block. The four pull-source URLs share one column width, the stop threshold has
its own full-width row, and every field is pre-filled for a single-user build.

Those pre-filled values come from `defaults.js`, which ships as `null` in this
repo. `scripts/sign-extension.sh` rewrites it inside a throwaway build copy from
`~/.secrets/taste-engine/extension-defaults.json` right before signing, so no
server address, handle or credential is ever committed.

Auto-sync of saved collections is off by default. When enabled it runs on a
1/3/6/12/24-hour alarm, and only while the browser is open.

`make ext` packages both variants into `dist/`. `scripts/sign-extension.sh` signs
the Firefox/Zen build through the AMO unlisted API and writes
`dist/taste-engine-saver-<version>-signed.xpi`: Zen's release channel refuses an
unsigned XPI, so a signed artifact is the only permanent install.

AMO no longer guarantees five-minute auto-approval for unlisted builds.
Submissions can be held for human review, and `web-ext sign` gives up after 30
minutes even though the upload stays queued. The signing path is two steps:

```bash
./scripts/sign-extension.sh                 # upload; may stop at "awaiting approval"
./scripts/wait-signed-xpi.py <version-id>   # poll until signed, download, verify
```

`wait-signed-xpi.py` exits when the version's file status flips to `public`,
checks the `META-INF` signature, and with `--deliver` copies the artifact to
another machine and compares sha256 on both ends. Uploading again while a version
is queued does not speed it up — each upload joins the back of the same queue —
so give it time before bumping the version.

### Android app

```bash
cd android && ./gradlew :app:assembleDebug
```

For a release APK, export `KEYSTORE_PATH`, `KEYSTORE_PASSWORD`, `KEY_ALIAS` and
`KEY_PASSWORD`, then run `./gradlew :app:assembleRelease`. The app must be signed
with the same key as any earlier install, or Android refuses to update it.

The server URL is editable on the login screen and in Settings. The shipped
default is `http://localhost:8770`; from an emulator use `http://10.0.2.2:8770`.

The app is a client: grid, detail, inspire, follow-ups, cleanup, trash, and a
share target so any app's share sheet can save into the vault. Current build:
**0.18.1** (versionCode 106). Returning from a post restores the grid to the
position it was left at, on every tab. Selection bars are icon-only with the same hairline
as the buttons beside them: posts carry a bolt (build from the selection) and a
trash, follow-ups carry done and dismiss, the inspire gallery carries a trash for
long-pressed briefs. Settings stay local to the device on purpose; there is no
CSV import, tag editing or note attach on Android.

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
te briefs rm <job_id>...        # delete finished briefs from the gallery
```

Verbs: `ls`, `search`, `save`, `detail`, `delete`, `rm`, `explain`, `refresh`,
`note`, `tags`, `followup`, `trash`, `cleanup`, `inspire`, `brief`, `sparks`,
`preview`, `briefs`, `export`, `settings`, `slop`, `import`, `sources`, `gates`,
`origin`, `token`. `te` also reads `TV_USER`/`TV_PASS` when `TE_BASIC` is unset, so
`docker exec taste-engine /app/te gates` works inside the container.

## Library

- **Save anything.** A link, an image, a video, a note, or a page pulled by the
  extension. X, Instagram, Pinterest, Reddit, YouTube, TikTok, Threads, Bluesky,
  Tumblr, Are.na, Cosmos, Steam, Spotify and any OpenGraph site are recognised.
- **Search by look.** Keyword search (exact, stemmed, explainer full-text) then
  CLIP visual similarity in the same vector space.
- **Color profiling.** Dominant palette, hue bucket and color words per item; the
  grid filters by hue.
- **Explainers.** Per-item summary: style DNA, mood, visuals, tags, and the
  follow-up actions worth keeping.
- **Follow-ups.** Extracted actions with real store, map or stream links. A recipe
  follow-up opens as a reader; any follow-up can be written out as a wiki page.
- **Cleanup.** Duplicate and near-duplicate detection with bulk delete.
- **Trash.** Soft delete, restore, destroy, purge.
- **Agent access.** MCP tools to search, browse (contact sheets), read, write and
  generate, sharing one code path with the REST API.

## Inspire: briefs, sparks, renders

**A brief** is one concrete thing to make, grounded in saved refs: kind
(website / app / game / object / electronics / 3dprint / interior / print /
other), themes, palette hexes, five real typefaces from the local font engine, a
logo mark from the Logo Modernism archive for website and app briefs, parts,
build steps, what to steal, and a `build_prompt` you can hand to an agent.

On the website a brief reads ask → kind → quality: the ask is the heading and
every section (logo, themes, palette, font, renders, make, steal, build prompt,
refs) is a collapsible block with no dividers. While a brief is open the ask bar
and the filter / sort / grid-size controls step aside, because they belong to the
briefs gallery, not to one brief.

**Sparks** is the other mode: 3–10 one-line build ideas off the same sampled
references — `{title, one_liner, why_now, refs}` — with no palette, no fonts and
no steps. A scan sheet, not a plan. The schema is enforced server-side: a spark
with no name or no line is dropped, duplicate names collapse, a ref outside the
job is dropped, and fewer than three survivors fails the job instead of rendering
a half page.

**Renders** are sample images generated from a brief. The server folds the brief
itself into the render direction — palette, material language, subject — so no
client invents one, and every surface renders the same thing for the same job.
Renders are stored against the job, so a reopened brief still shows its samples.
Each render takes a `count` (1–5) and a `quality` (`low` / `medium` / `high`);
quality picks the image model, how many refs are fed and the fidelity clause.

**The brief page.** On Android a brief or a sparks run owns the screen the same
way a post's detail does: the posts / follow-ups / inspire tab bar is hidden, the
page paints on the canvas the moment loading starts (no crimson flash when the
card is tapped), a back control sits top-left, and the bottom carries the same
56dp action bar as a post — share (self-contained HTML) and delete behind a
confirm. Quality shows as an `L`/`M`/`H` chip, the count as a `− n +` stepper in
the same chip box, and renders as a photo glyph. Palette swatches and font picks
scroll sideways in one row instead of wrapping into ragged rows.

**The inspire gallery** splits the two modes at a glance: each card carries an L
bracket on its own dark ground at the top-left corner — accent rose for a brief,
amber for sparks — and the filter sheet has a `show` group (all / briefs /
sparks) for the gallery, separate from the mode of the run about to be fired.
A spark card also scrolls the posts it cites in a strip of its own.

**Where a run starts from.** An inspire can be seeded by posts instead of typed
from scratch: the hover bolt on a card, the bolt in the detail view, or a
multi-selection tray (`inspire N`). Firing a seeded run spends the tray and
restores the wall's scroll position when you come back.

Both modes live on every surface: the steer sheet on the website (`1 build` /
`sparks` chips), the inspire sheet on Android, `mode=brief|sparks` on the REST
route, `brief` / `sparks` over MCP, and `te brief` / `te sparks` in the CLI.
Spark sheets and briefs both reopen from the Inspire gallery.

### Brief gates

Nothing reaches a client unvalidated. Five deterministic checks, one corrective
retry each, no second model call:

1. **Seeds are evidence.** A seed's own text, explainer and palette are handed to
   the model as a labelled reference above the numbered refs, and the rotating
   lens stays on seeded runs so consecutive seeds cannot collapse onto one idea.
2. **Kind contract.** The returned JSON is validated against the picked kind: an
   electronics brief must carry a bill of materials, a power budget and a pin
   table and must not carry a type system; a game brief must carry a core loop,
   mechanics with input / feedback / fail states, a premise and a scope ceiling.
3. **Per-line rule.** Every theme, part and step has to carry a number, a name or
   a ref id. Lines that only name a vibe fire `adjective-only`; a section where
   nothing cites a ref fires `ungrounded`.
4. **Recency.** The last ten brief titles and theme words are injected as "do not
   repeat", with one retry when overlap passes 40%.
5. **Slop gate.** See below.

## Slop score

An idea is worth showing only if it does not read like every other model's
output. Every brief is scored against named AI-made design tells before it
reaches a client: violet-to-blue default palettes, gradient / glow / glass
surface language, filler copy ("seamless", "robust", "elevate"), emoji
decoration, all-caps eyebrows, a prompt too thin to hand to an agent, and the
per-line rules above. Nine rules score briefs; fifteen score arbitrary markup.

A brief at 31 or worse (`obvious`) gets one rewrite pass and the lower-scoring
version wins. The score travels in the job result as `slop`, and both clients
print `quality N/100 · band` with every rule that fired. `POST /api/slop` scores
arbitrary markup with the same named rules (0–100, lower is better). Pure
functions, no model call.

The rules follow the named AI-slop dimensions published with Contra Labs'
Frontier Design Benchmark, plus the markup-level entries of pbakaus/impeccable's
detector catalog (Apache-2.0). It is an audit gate, not a benchmark: weighted
rules, each one named, so a generated page can be fixed instead of just judged.

## Surface parity

| Capability | Web | Android | API | MCP | CLI `te` | Extension |
|---|---|---|---|---|---|---|
| Save a link / text / image | yes | share sheet | yes | `save_url`, `save_text` | `save` | yes (save-only) |
| Search, browse, filters, sort | yes | yes | yes | `search_vault`, `browse_vault` | `search`, `ls` | — |
| Detail, similar, explainer | yes | yes | yes | `get_item`, `similar_items`, `explain_item` | `detail`, `explain` | — |
| Note / tags | yes | — | yes | `attach_note`, `set_tags` | `note`, `tags` | — |
| Trash and cleanup | yes | yes | yes | `trash_restore`, `trash_destroy`, `cleanup_delete`, `delete_items` | `trash`, `cleanup`, `rm` | — |
| Follow-ups | yes | yes | yes | `list_followups`, `set_followup_status` | `followup` | — |
| Brief (one build) | yes | yes | `mode=brief` | `brief` | `brief` | — |
| Sparks (many ideas) | yes | yes | `mode=sparks` | `sparks` | `sparks` | — |
| Seed from saved posts | hover bolt, detail bolt, tray | detail bolt, tray | `seed_id` / `seed_ids` | `seed_ids` | `--seed` | — |
| Render samples from a job | yes | yes | `POST /api/inspire/{job}/preview` | `preview`, `preview_status` | `preview` | — |
| Export a brief | HTML, markdown | HTML share sheet, markdown to clipboard | JSON, md, HTML | `export_brief` (`json`/`md`/`html`) | `export` | — |
| Delete briefs from the gallery | yes (tray) | yes (long-press tray) | `POST /api/inspire/delete` | `delete_briefs` | `briefs rm` | — |
| Brief quality band | yes | yes | in job result | via `export_brief` | `brief` output | — |

Deliberate differences, not gaps: Android settings are local to the device and
Android has no CSV import, tag editing or note attach. Operator tooling (source
gates, tokens, slop scoring, imports, duplicate and cluster recompute) lives in
the CLI, the REST API and MCP only. The extension never writes anything but the
items you hand it.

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

35 tools. Read: `search_vault`, `browse_vault`, `retrieve_vault_context`,
`get_vault_images`, `get_item`, `similar_items`, `vault_meta`, `list_followups`,
`inspire_styles`, `import_bookmarks`, `get_settings`, `export_brief`. Jobs:
`inspire`, `inspire_status`, `brief`, `brief_status`, `sparks`, `preview`,
`preview_status`, `explain_item`. Write: `save_url`, `save_text`, `delete_item`,
`delete_items`, `delete_briefs`, `set_followup_status`, `attach_note`, `set_tags`, `trash_restore`,
`trash_destroy`, `cleanup_delete`, `set_settings`, `pause_source`,
`resume_source`. Pure: `slop_score`.

`brief`, `inspire` and `sparks` all take `seed_ids`, so an agent can start from
the same posts a person would tap. Every job tool returns `{job_id}` and takes
`wait_seconds` to block instead of polling. `preview` renders the samples for a
finished job without the caller inventing a direction. `browse_vault` answers
with one numbered contact sheet instead of N image round trips, and MCP tools and
REST routes share one code path, so search results never disagree.

## How sourcing works (and your responsibility)

Capture runs on your session, in your browser. There is no scraping server in the
middle, and no credential ever reaches this software's authors.

A save of an X, Instagram or Pinterest post is pulled by the extension inside the
tab you are already logged into. The server fetches media and OpenGraph data, and
it paces every one of those fetches through a per-source gate:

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
before you point this at your own saved collections.
`POST /api/sources/{id}/report` exists so a scraper can report what it saw and
cool the source down before the account is at risk.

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
| `OPENROUTER_API_KEY` | explainers, inspire, image analysis |
| `EXPLAINER_MODEL` | default `google/gemini-2.5-flash` |
| `ORT_DYLIB_PATH` | override the onnxruntime that ships in the image (source builds) |
| `TV_GATE_PER_HOUR`, `TV_GATE_PER_DAY` | per-source request budgets |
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
                   └── MCP         POST /mcp (34 tools, same code path as REST)
```

`/healthz` and the SPA assets are open. Every API, media and MCP call needs Basic
auth or a bearer token. The schema is created on first boot from
`backend/schema.sql`, and missing data directories are created, so a fresh clone
needs no migration step.

## Development

```bash
make build      # cargo build --release (7 GB memory scope on Linux)
make image      # build the image (compiles the crate in a build stage)
make up         # start the container
make restart    # recreate it, needed after a .env change
make logs
make test       # contract test against the running stack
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
install carries no profile of anyone else. The profile is spliced into
`explainer_prompt.txt` at the `{{TASTE_PROFILE}}` marker; with no profile the
explainer judges each item on its own evidence and states no personal facts.

### Testing

`make test` runs `scripts/smoke-image.sh`: 60 checks that assert, rather than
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
with a bearer token. The release workflow pulls the image it just pushed and runs
the same contract test against that, so the published artifact is tested rather
than assumed.

### Verify a change

The recipe is in [`.claude/skills/verify/SKILL.md`](.claude/skills/verify/SKILL.md),
cheapest step first:

```bash
docker compose ps                                        # Up (healthy)
curl -s -o /dev/null -w '%{http_code}\n' localhost:8770/healthz   # 200
docker exec taste-engine md5sum /app/taste-engine-rs     # == host build
node --check web/app.js                                  # web/ edits
hermes mcp test taste-engine                             # Connected + tools
make test                                                # 60 passed, 0 failed
```

The md5 step is not optional: `docker compose build` can exit 0 without
rebuilding and leave the previous binary in the image, which is the usual
reason a committed fix appears to do nothing. A `000` health code means the
port publish failed silently (recreate the container). A `405` on a route you
just gave a method to means the container is still running the old process.

Two traps the contract test now covers:

- **Bearer auth needs per-row verdicts.** `tokens::is_valid` used to OR the raw
  byte diffs of every hash in `api_tokens`. With two or more tokens stored, the
  accumulated diff is never zero, so every bearer request answered 401 while
  Basic auth kept working. It now folds each row to its own verdict and ORs the
  verdicts. The unit test creates two tokens.
- **The default grid is shuffled.** `GET /api/items` with no `sort` returns a
  random page, so an assertion that "the new note is in the grid" is a coin
  flip. The smoke test pins `&sort=newest`.

| Path | What it is |
|---|---|
| `backend/` | Rust service (axum): REST, MCP, pipeline, CLIP, explainers, inspire |
| `backend/app/` | explainer, brief, sparks and direction prompts |
| `backend/models/` | CLIP weights, not committed |
| `web/` | vanilla-JS SPA, no build step |
| `extension/chrome/`, `extension/firefox/` | same code, different manifest |
| `android/` | Kotlin + Compose client |
| `docs/` | API, MCP, design language, feature parity, Android handoff |
| `scripts/` | packaging, smoke test, backup, extension signing |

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
