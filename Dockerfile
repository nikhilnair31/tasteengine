# Taste Engine — one image for the backend, the website and MCP.
#
# Two stages, so a clean clone builds with no host toolchain:
#   build   rust:1-bookworm    compiles the crate inside the image
#   runtime debian:bookworm-slim   ffmpeg, tesseract, yt-dlp, and both binaries
#
# The runtime base matches the builder's glibc, so the binary never depends on
# the host's libc. Data, the SPA and the CLIP weights are bind mounts.
#
#   docker compose build && docker compose up -d

# ---------------------------------------------------------------- build stage
FROM rust:1-bookworm AS build

WORKDIR /src

# Cargo files first: the dependency layer survives source edits.
COPY backend/Cargo.toml backend/Cargo.lock ./
# Compile the whole dependency graph into the cargo cache once, before any real
# source exists. A stub main.rs links quickly; nothing here gets shipped.
RUN mkdir -p src && printf 'fn main() {}\n' > src/main.rs
RUN cargo build --release --locked

# Real sources now: only the crate itself recompiles, the deps layer above is
# reused from the cargo cache (saves ~242s per run).
COPY backend/src ./src
# src/vault.rs does include_str!("../schema.sql"), so it must exist to compile.
COPY backend/schema.sql ./
# Prove the real source landed before compiling (the stub phase created a
# placeholder src/main.rs that this COPY must replace). Diagnostics print the
# source count and main.rs size so the build log shows the state.
RUN grep -q 'mod cluster' src/main.rs \
    && echo "real src present: $(find src -name '*.rs' | wc -l) .rs files" \
    && ls -la src/main.rs src/bin/te.rs \
    || { echo "FAIL: src/main.rs is not the real source"; exit 1; }
# The stub phase compiled a placeholder crate unit; purge its crate artifacts,
# fingerprints and binaries so this build is FORCED to recompile from the real
# sources (without this, cargo can hand back the stub binary and the image
# serves nothing). Dependency artifacts stay cached. -v leaves the rustc
# command line in the build log so the compiled crate root is auditable; touch
# breaks any mtime-based freshness assumption.
RUN rm -rf target/release/.fingerprint/taste-engine-rs-* target/release/.fingerprint/te-* \
       target/release/deps/taste_engine_rs-* target/release/deps/te-* \
       target/release/taste-engine-rs target/release/te \
    && touch src/main.rs src/bin/te.rs \
    && cargo build -v --release --locked --bins
# Fail fast if the stub binary ever slips through: real code embeds routes the
# stub cannot. The container smoke test would catch it too, but this pins it to
# the build step.
RUN strings target/release/taste-engine-rs | grep -qF /api/items \
    || { echo "FAIL: taste-engine-rs looks like the stub binary"; exit 1; }

# -------------------------------------------------------------- runtime stage
FROM debian:bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \
    HOME=/home/app \
    TMPDIR=/tmp \
    LANG=C.UTF-8 \
    PORT=8770

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
      ffmpeg \
      libgomp1 \
      python3 \
      python3-pip \
      tesseract-ocr \
      tesseract-ocr-eng \
      tini \
 && pip3 install --no-cache-dir --break-system-packages yt-dlp \
 && rm -rf /var/lib/apt/lists/* /root/.cache

RUN useradd -m -u 1000 -d /home/app app

# ONNX Runtime, pinned and checksummed. The embedder loads it with
# `load-dynamic`, so a missing library does not stop the server: it starts, then
# panics on the first search. This used to arrive as a bind mount from a path on
# the author's own machine, which meant a fresh clone had search that crashed.
# Source is the pinned PyPI wheel because the GitHub release tarball is gone:
# github.com/microsoft/onnxruntime answers 404 (checked 2026-12-02). Only the
# shared objects are taken from the wheel; its cp tag does not matter, they are
# plain ELF files loaded by dlopen.
ARG ORT_VERSION=1.30.0
ARG ORT_WHEEL=onnxruntime-1.30.0-cp312-cp312-manylinux_2_28_x86_64.whl
ARG ORT_WHEEL_SHA256=fa688e7891a6aa206636fe7372e27ee75fd17713289f6b4fc7b190e0a7de9328
RUN set -eux; \
    mkdir -p /opt/ort; \
    curl -fsSL -o /tmp/ort.whl \
      "https://files.pythonhosted.org/packages/34/35/e7f862dbacbc99fadd9b14a614e49c99bf0f35fd9927a82f096e3de33531/${ORT_WHEEL}"; \
    echo "${ORT_WHEEL_SHA256}  /tmp/ort.whl" | sha256sum -c -; \
    python3 -c "import zipfile; zipfile.ZipFile('/tmp/ort.whl').extractall('/tmp/ortw')"; \
    cp "/tmp/ortw/onnxruntime/capi/libonnxruntime.so.${ORT_VERSION}" \
       /tmp/ortw/onnxruntime/capi/libonnxruntime_providers_shared.so /opt/ort/; \
    ln -sf "libonnxruntime.so.${ORT_VERSION}" /opt/ort/libonnxruntime.so.1; \
    ln -sf libonnxruntime.so.1 /opt/ort/libonnxruntime.so; \
    rm -rf /tmp/ort.whl /tmp/ortw; \
    ls -l /opt/ort

WORKDIR /app
COPY --from=build /src/target/release/taste-engine-rs /app/taste-engine-rs
# CLI: docker exec taste-engine /app/te sources
COPY --from=build /src/target/release/te /app/te
# The SPA ships inside the image so `docker run` alone serves a UI. Compose still
# bind-mounts ./web over this for hot editing.
COPY web/ /app/frontend/
COPY backend/app/ /app/prompts/

# Paths belong in the image: without them a bare `docker run` looks for the SPA
# under $HOME/Projects/taste-engine and serves nothing. Compose sets the same
# names (it wins over these) so hot editing keeps working.
ENV TV_BASE=/app \
    TV_DATA_DIR=/data \
    TV_FRONTEND_DIR=/app/frontend \
    TV_MODELS_DIR=/app/models \
    TV_PROMPTS_DIR=/app/prompts \
    ORT_DYLIB_PATH=/opt/ort/libonnxruntime.so.1.30.0

USER 1000:1000
EXPOSE 8770

HEALTHCHECK --interval=30s --timeout=5s --start-period=25s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${PORT:-8770}/healthz" || exit 1

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["/app/taste-engine-rs"]