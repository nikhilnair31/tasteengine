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
| Version | `android/app/build.gradle.kts` — `versionCode 64`, `versionName 0.13.7` |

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
class; CI catches it at compile time.

## What the website changed today (mirror candidates)

1. **Grid size is now one control with three presets, not a column count.**
   Web: `dense = 6 columns`, `regular = 3`, `exploded = 2`, driven by
   `settings.gridSize` and rotating `dense → regular → exploded`. The icon is
   the preset's glyph (`ICONS["grid-" + preset]`), so the button shows how dense
   the wall is. Android currently keeps `Session.gridColumns` (1–4) in local
   prefs with `GridGlyph(columns)` drawing 1–3. Either map the app onto the
   same three presets and the same glyph set, or lift `gridColumns` into
   `/api/settings` so web and phone agree — right now they do not.
2. **The follow-ups header is gone.** Web: no title, no refresh button, no
   "N waiting" count, no rule under the bar — the list starts straight under the
   toolbar. Check `FollowupsScreen` for the same furniture and delete it.
3. **Drawers are slabs with merged chips.** Web filter/sort drawers: `--surface2`
   fill, hairline with no top edge, drop shadow, `12/20` (filter) and `4/20`
   (sort) padding, chips merged (`gap: 0`, `-1px` margin), active chip white with
   crimson text, sort rendered as `.sort-option` buttons. Android's
   `GridMenuSheet` is the equivalent surface.
4. **One reveal transition.** Web views unhide at opacity 0 and fade in only
   once their first chunk is mounted, and the wall behind is hidden for the
   frames the view spends invisible. In Compose this is an `AnimatedVisibility`
   / `animateFloatAsState` around the list container driven by "first chunk
   loaded", not by "screen selected".
5. **Inspire card stamp is two rows**: date above, time below, right aligned,
   `nowrap` (`gc-date` / `gc-time`). Split the `MM-DD HH:MM` string the same way.
6. **Cards clip their own content.** Web follow-up cards cap every text block,
   wrap, and `overflow: hidden` on the card; the DONE/DISMISS row shrinks and
   wraps at the tightest column width. Compose equivalent: `maxLines` +
   `TextOverflow.Ellipsis` on every text node inside a tile, and a `FlowRow` for
   the action buttons.

## Known Android problems, in the order worth fixing

1. **Inspire tab is unreliable.** Card opening was removed (no crash anymore)
   but the tab still misbehaves. The web side of inspire is now settled
   (gallery → brief, gallery stamp, drawers, grid presets), so it is a good time
   to make the app match it screen for screen.
2. **Settings are local only.** `Session.gridColumns` and `darkTheme` never reach
   `GET/POST /api/settings`, so density and theme do not travel between web and
   phone. This is parity gap #5 in `docs/feature-parity.md`.
3. **No CSV import, no tag editing, no note attach** (gap #1).
4. **No brief preview / export** (gap #1).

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
gh run list -L 1                     # confirm CI is green before touching anything
# then, in app/src/main/java/com/niknair/tasteengine/:
#   Prefs.kt        → decide gridColumns vs gridSize presets
#   ui/InspireScreen.kt → the tab that needs the most work
#   ui/FollowupsScreen.kt → header removal + card clipping
```

Version bump belongs in `android/app/build.gradle.kts`; the changelog entry goes
under `[Unreleased]` in `CHANGELOG.md`.
