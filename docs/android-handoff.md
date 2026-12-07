# Android handoff

State of the Android client and what the website changed on 2026-12-06 that it
should mirror. Written to be enough to start work without reading the web diffs.

## Where things are

| Thing | Path |
|---|---|
| App module | `android/app/` |
| Screens (Compose) | `android/app/src/main/java/com/niknair/tasteengine/ui/` — `GridScreen`, `DetailScreen`, `FollowupsScreen`, `InspireScreen`, `CleanupScreen`, `TrashScreen`, `SettingsScreen`, `LoginScreen`, `BottomBar`, `Components` |
| View model | `.../vm/VaultVm.kt` |
| API client | `.../net/Api.kt` (Basic auth, encoded paths — see the trap below) |
| Models | `.../net/Models.kt` |
| Local prefs | `Prefs.kt` — `Session` object, `SharedPreferences` named `taste` |
| Theme | `Theme.kt`, tokens in `ui/Palette.kt` |
| Version | `android/app/build.gradle.kts` — `versionCode 74`, `versionName 0.14.1` |

Total UI code is ~4.9k lines of Kotlin across those files.

## Build and ship

CI is dead (billing). **Build on doom-linux.** One-time setup is done:

```bash
cd ~/Projects/taste-engine
rsync -a --no-times --delete --exclude build/ --exclude .gradle/ \
  android/ doom-linux:/mnt/dbuild/taste-engine/
ssh doom-linux '~/.local/bin/build-run --log taste bash /mnt/dbuild/taste-build.sh'
# log: /run/media/nikhil/003CB60E3CB5FF2A/build/logs/taste.log (warm build ~50s)
scp doom-linux:/mnt/dbuild/taste-engine/app/build/outputs/apk/release/app-release.apk .
adb install -r -d app-release.apk
cp app-release.apk /var/www/html/public-facing/dl/taste-engine.apk
```

`/mnt/dbuild/taste-build.sh` sets JAVA 21, `/mnt/dbuild/sdk`, `GRADLE_USER_HOME`,
and the signing env (`KEYSTORE_PATH=/mnt/dbuild/tasteengine.jks`, alias
`tasteengine` — the keystore is a copy of
`~/.secrets/keystores/tasteengine-release.keystore`, password in
`~/.secrets/keystores/tasteengine-release.password`). `build.gradle.kts` signs
release only when `KEYSTORE_PATH` is set. Verify the build by checking
`output-metadata.json` versionCode/versionName and
`apksigner verify --print-certs` (CN=Taste Engine).

**Do not build on Nitro.** It is resource-tight and the Gradle daemon there has
caused OOM before.

**Signing trap.** The phone app is release-signed from
`~/.secrets/keystores/tasteengine-release.keystore` (alias `tasteengine`). A
debug-signed APK fails to install with `INSTALL_FAILED_UPDATE_INCOMPATIBLE`.

**Phone rule.** Install, say what changed, then wait — do not launch, tap or
test the app on the device unless asked.

## API surface the app talks to

`GET /api/inspire/recent?limit=`, `GET /api/inspire/{job_id}`,
`POST /api/inspire`, `GET /api/inspire/meta`, `GET/POST /api/settings`,
`GET /api/followups?status=`, `POST /api/followups/{id}` (status),
`GET /api/items?…`, `GET /api/items/{id}`, `GET /api/items/{id}/similar`,
`POST /api/items/{id}/refresh`, `GET /api/trash`, `GET /api/cleanup/groups`.
Auth is HTTP Basic on every call; media needs the same headers.

**Trap — `Api.buildRequest` escapes the whole path with `encodedPath()`.** A
query string baked into the path becomes `%3Flimit=30` → 404, and the client
swallows it. Pass query params through the builder's `query` map:
`buildRequest("api/inspire/recent", query = mapOf("limit" to "30"))`.

**Trap — `when` is a Kotlin keyword** and cannot be a property name in a data
class; the compile catches it.

## Mirror status after the 2026-12-06 session (v0.13.8–0.13.13)

Done:
- The inspire bar exists and is the posts bar exactly: search field
  (`ask for an idea…`, the web brief input's placeholder), hamburger for
  filter/sort, always visible, flush against the tab bar. Enter fires the
  brief; the arrow button came back out.
- Follow-ups has the vault search in its bottom bar (`search follow-ups…`),
  client-side over title/why/kind/item title, same fields as web.
- All overflow sheets are sticky: inspire sort/kind, follow-ups status/kind,
  and the grid column chips apply without closing the sheet.
- Inspire gallery cards render their cover at the reference's real aspect
  (`thumb` + `aspect` parsed from `/api/inspire/recent`; the app used to hide
  the image above two columns and squash it square).
- Web follow-ups got the matching in-view search box — the app led this one.

Still open (cosmetic unless noted):
1. **Grid presets.** App cycles 1–4 local columns; web has dense/regular/
   exploded (6/3/2) with preset glyphs. Mapping the app onto the three presets
   is the remaining half of this (settings stay local by owner decision).
2. **Drawer slabs.** Web drawers are `--surface2` slabs with merged chips
   (`gap: 0`, `-1px`); Android sheets use separated chips.
3. **Reveal transition.** Web views fade in once the first chunk is mounted;
   Compose equivalent is `AnimatedVisibility` driven by "first chunk loaded".
4. **Inspire card stamp.** Web shows a two-row date/time stamp on gallery
   cards (`gc-date` / `gc-time`); the Android card has none.
5. **Card clipping.** `maxLines` + `TextOverflow.Ellipsis` on every text node
   inside a follow-up tile, `FlowRow` for the action row.

## Known Android problems, in the order worth fixing

1. **No `DESIGN.md` export** — standalone HTML now exports through the share
   sheet (`Api.briefHtml` -> `GET /api/inspire/{job}/export` -> `FileProvider`),
   but the markdown artifact has no button. The endpoint exists.
2. **No CSV import, no tag editing, no note attach** — owner rejected these
   on 2026-12-06; listed only for completeness.
3. **Settings are local only** — owner accepted this on 2026-12-06; density
   and theme intentionally do not travel.

## Shipped in 0.14.1 (gallery delete, outlined selection icons)

- **Delete briefs.** The inspire gallery is multi-select: long-press picks a brief, a tap toggles
  while a selection exists, and the tray replaces the ask bar with `N selected` + one outlined
  trash + `x`. `VaultVm.deleteRecentBriefs(ids)` posts `POST /api/inspire/delete`
  (`{job_ids[]}`, max 200, skips `queued`/`working`, answers `{deleted, skipped}`), then drops
  them from the local list and reloads.
- **`SelectionIcon`** in `Components.kt`: 38dp square with the same `t.lineStrong` hairline the
  ghost `x` FlatButton draws, so icon and text actions in a tray read as one family. Used by the
  posts tray (bolt + trash), the follow-ups tray (done + dismiss) and the inspire tray (trash).
  Do not use bare `ToolIcon` in a selection bar — it has no outline.
- **Inspire gallery card** lost the muted `about` echo under the title (owner: the small line was
  not helping). Title + quality score stay.

## Shipped in 0.14.0 (seed / recipe reader / export)

- **Seeds.** `VaultVm.seedInspire(ids)` queues post ids; `InspireScreen`
  consumes them in a `LaunchedEffect(vm.pendingSeeds)` and calls
  `runBrief("", seeds)` immediately — no modal between the tap and the job.
  Callers: the grid selection bar's bolt, the detail bolt. `MainActivity`
  switches the tab in the same lambda.
- **Selection bar.** "N selected", then two 38dp `ToolIcon`s — `BoltGlyph`
  (inspire from the selection) and `Icons.Default.Delete` in `t.danger` — then a
  ghost `x`. Icon-only on purpose: the owner rejected both the text buttons and
  any per-card `•••` menu, so cards stay image-only (the owner's call,
  2026-12-06; the card menu existed briefly in 0.14.0's first build).
- **Recipe reader.** In `FollowupsScreen`, a follow-up with
  `kind == "recipe"` and a body opens `RecipeReaderSheet` instead of the post
  detail. `add to wiki` posts `/api/followups/{fid}/wiki`; on success the app
  also sets the follow-up to `done` (the server writes the file, it does not
  change status) and closes the sheet.
- **Export.** `copy markdown` and `export html` sit at the end of every brief;
  export writes the server HTML into `cacheDir/shared` and shares it as
  `text/html` through the existing `com.niknair.tasteengine.files` provider.

Full capability matrix: `docs/feature-parity.md`. Do not trust this doc over
that file — update both when something ships.

## Compose pitfalls already paid for

- **A composable that takes a `modifier` param must USE it.** `InspireGallery`
  applied a fresh `Modifier.fillMaxSize()` and dropped the caller's
  `weight(1f)`, so the grid claimed the whole column and the inspire bar sat
  off-screen for every release until 0.13.9. When a screen renders but a bar
  below it is missing, suspect a swallowed `modifier` first.
- **Appending composables at the end of a file is safe; slicing in the middle
  is not.** Replacing a gallery composable with a Python string slice once
  clipped every composable defined after it (`BriefTitle`, `BriefCard`,
  `PaletteRow`) and CI caught the unresolved refs.
- **`navigationBarsPadding()` goes outside a fixed-height bottom bar**, not
  inside it, or the bar sits tall and the icons ride up.
- **Chips:** paint the shape and the border with the same `RoundedCornerShape`;
  a square `Modifier.background` behind a rounded border reads as a bug.
- **Back with a brief open** must clear the brief and stay on the list; it used
  to jump to the posts tab.

## First moves

```bash
git pull
# then, in app/src/main/java/com/niknair/tasteengine/:
#   ui/InspireScreen.kt  → grid presets, card stamp
#   ui/FollowupsScreen.kt → drawer slabs, card clipping
#   ui/Components.kt     → shared SearchRow / glyphs / BottomBarHeight
```

Version bump belongs in `android/app/build.gradle.kts`; the changelog entry goes
under `[Unreleased]` in `CHANGELOG.md`.
