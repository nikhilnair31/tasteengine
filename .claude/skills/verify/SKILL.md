---
name: verify
description: Prove a Taste Engine change works end to end before saying it is done.
---

# Verify

Run these in order, cheapest first. A step that does not print the expected
output is a failure — do not move on.

Repo root: `~/Projects/taste-engine` (the repo IS the deploy unit; the Docker
stack is a symlink to it from `/mnt/storage/dockge/stacks/taste-engine`).

## 1. Is the thing up?

```bash
docker compose ps                       # taste-engine  Up ... (healthy)
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8770/healthz
```

Expect `200`. `000` means no listener — the port publish can silently fail
after a failed start; `docker compose up -d --force-recreate` fixes it.

## 2. Is the RUNNING binary the one you just built?

```bash
docker exec taste-engine md5sum /app/taste-engine-rs
md5sum backend/target/release/taste-engine-rs
```

The two hashes must match. `docker compose build -q` can exit 0 without
rebuilding; a stale image is the most common "my fix did nothing" cause.

## 3. Frontend syntax (web/ edits only)

```bash
node --check web/app.js
```

`node --check` catches the duplicate-`const` / TDZ class of boot failures that
otherwise blank the whole SPA. Then confirm the cache-buster in `index.html`
was bumped (`style.css?v=` and `app.js?v=`) — a browser will keep serving the
old file otherwise.

## 4. MCP surface

```bash
hermes mcp test taste-engine
```

Expect `✓ Connected` and a non-zero `✓ Tools discovered: N`. A parked server
shows `No tools` / a pydantic ValidationError — hand-written schemas in
`mcp.rs` are the usual fault (each `properties.X` is a dict; `required` is a
root-level string array).

## 5. Contract test (the real proof)

```bash
make test
```

`make test` sources `.env` and runs `scripts/smoke-image.sh` against the live
stack: auth, SPA, grid list, note save, image upload, CLIP similar, API token
create/use/revoke, 404 + traversal, trash, log scan, non-root uid, healthcheck.
It writes a note and an image, then trashes them. Exit code must be 0 and the
tail must read `60 passed, 0 failed`.

Traps this test already encodes:

- two API tokens in `api_tokens` must both authenticate (`tokens::is_valid`
  ORs per-row verdicts, not raw byte diffs — ORing the diffs made every token
  401 as soon as a second existed);
- the grid assertion pins `sort=newest`, because the default grid is shuffled
  and a fresh note lands on page 1 only by luck.

## 6. After a route or prompt change

- A route edit needs a container restart before the path answers: a `405` on a
  path you just added a method to means the route is not loaded, not that the
  client is wrong.
- Prompt files (`backend/app/*.txt`) are read at boot; restart after editing.
  A missing prompt fails SILENTLY into a generic one — check the explainer JSON
  keys (`style_dna`, `visuals`, `color_words`) afterwards.

## Never report done without

The command you ran and its real output — `make test` exit 0, or the exact
`curl` status line. Source reading is not verification.
