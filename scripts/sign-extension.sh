#!/usr/bin/env bash
# Sign the Firefox/Zen extension through the AMO unlisted API so it installs
# permanently in Zen (release channel rejects unsigned XPIs).
#
#   scripts/sign-extension.sh
#
# Two things make this reproducible:
#   * the manifest's `version` is the only source of the artifact name, so a
#     stale build can never be renamed into a new version;
#   * the private single-user defaults are baked into a THROWAWAY copy of the
#     source dir, never into the working tree, so `defaults.js` in git stays
#     `null` and no server address, handle or credential is ever committed.
#
# Inputs:
#   ~/.hermes/.env            AMO_JWT_ISSUER / AMO_JWT_SECRET
#   ~/.secrets/taste-engine/extension-defaults.json   (optional, chmod 600)
set -euo pipefail
cd "$(dirname "$0")/.."

SRC=extension/firefox
BUILD=dist/ext-sign
OUTDIR=dist/ext-sign-out
DEFAULTS="${HOME}/.secrets/taste-engine/extension-defaults.json"

if [ -f "${HOME}/.hermes/.env" ]; then
  # shellcheck disable=SC1090
  set -a; . "${HOME}/.hermes/.env"; set +a
fi
: "${AMO_JWT_ISSUER:?AMO_JWT_ISSUER is not set}"
: "${AMO_JWT_SECRET:?AMO_JWT_SECRET is not set}"

VERSION=$(python3 -c "import json,sys;print(json.load(open('${SRC}/manifest.json'))['version'])")
NAME=taste-engine-saver-${VERSION}-signed.xpi
echo "signing ${NAME}"

rm -rf "$BUILD" "$OUTDIR"
mkdir -p "$BUILD" "$OUTDIR"
cp -r "${SRC}/." "$BUILD/"
rm -rf "$BUILD"/web-ext-artifacts "$BUILD"/*.xpi "$BUILD"/.amo-upload-uuid

if [ -f "$DEFAULTS" ]; then
  python3 - "$DEFAULTS" "$BUILD/defaults.js" <<'PY'
import json, sys
data = json.load(open(sys.argv[1]))
with open(sys.argv[2], "w") as fh:
    fh.write("self.TE_DEFAULTS = " + json.dumps(data, indent=2, sort_keys=True) + ";\n")
PY
  echo "defaults: baked from private file"
else
  echo "defaults: none (public build, fields start empty)"
fi

npx --yes web-ext@8 sign \
  --source-dir "$BUILD" \
  --channel unlisted \
  --api-key "$AMO_JWT_ISSUER" \
  --api-secret "$AMO_JWT_SECRET" \
  --artifacts-dir "$OUTDIR" \
  --no-input

PRODUCED=$(ls -1t "$OUTDIR"/*.xpi 2>/dev/null | head -1)
[ -n "$PRODUCED" ] || { echo "no xpi produced" >&2; exit 1; }

# A version marker from the changed code must be inside the archive before it
# is renamed: the file name alone proves nothing.
unzip -p "$PRODUCED" options.html | grep -q 'data-block="autosync"' ||
  { echo "archive does not contain the new options markup" >&2; exit 1; }
unzip -p "$PRODUCED" options.js | grep -q 'const LOCAL = ' ||
  { echo "archive does not contain the new options script" >&2; exit 1; }

SIGS=$(unzip -l "$PRODUCED" | grep -cE 'META-INF/(mozilla\.(rsa|sf)|cose\.sig)' || true)
[ "$SIGS" -ge 2 ] || { echo "archive is not signed (${SIGS} META-INF entries)" >&2; exit 1; }

cp "$PRODUCED" "dist/${NAME}"
rm -rf "$BUILD"
echo "signed: dist/${NAME}"
sha256sum "dist/${NAME}"
