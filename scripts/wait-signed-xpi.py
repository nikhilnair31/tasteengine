#!/usr/bin/env python3
"""Wait for an AMO-unlisted version to be approved, then deliver the signed XPI.

`web-ext sign` gives up after 30 minutes with

    Approval: timeout exceeded. When approved the signed XPI file can be
    downloaded from https://addons.mozilla.org/en-US/developers/addon/<slug>/versions/<id>

but the upload stays queued, and AMO signs it later on its own schedule. This
polls that version until its file goes public, downloads the signed artifact,
verifies the signature, names it `dist/taste-engine-saver-<version>-signed.xpi`
and copies it to the Zen machine.

    scripts/wait-signed-xpi.py <version-id> [--deliver]

`--deliver` also scp's the artifact to doom-linux and compares sha256 on both
ends. Reads AMO keys from ~/.hermes/.env.
"""
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile

GUID = "taste-engine-saver@local"
POLL_SECONDS = 120
MAX_HOURS = 12
DELIVER_TARGET = "doom-linux:~/Projects/extensions/taste-engine-saver/"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def env(name):
    path = os.path.expanduser("~/.hermes/.env")
    if os.path.exists(path):
        with open(path) as fh:
            for line in fh:
                m = re.match(r"^([A-Za-z_][A-Za-z0-9_]*)=(.*)$", line.strip())
                if m and m.group(1) == name:
                    return m.group(2).strip().strip('"').strip("'")
    return os.environ.get(name, "")


def jwt_token():
    import jwt  # PyJWT

    now = int(time.time())
    payload = {"iss": env("AMO_JWT_ISSUER"), "iat": now, "exp": now + 120}
    return jwt.encode(payload, env("AMO_JWT_SECRET"), algorithm="HS256")


def get_json(url):
    req = urllib.request.Request(url, headers={"Authorization": "JWT " + jwt_token()})
    with urllib.request.urlopen(req, timeout=30) as res:
        return json.loads(res.read())


def version_state(version_id):
    url = f"https://addons.mozilla.org/api/v4/addons/addon/{urllib.parse.quote(GUID, safe='')}/versions/{version_id}/"
    data = get_json(url)
    files = data.get("files") or [data.get("file") or {}]
    f = files[0] or {}
    return data.get("version"), f.get("status"), f.get("url")


def signed_ok(path):
    with zipfile.ZipFile(path) as zf:
        names = zf.namelist()
    marks = [n for n in names if re.match(r"META-INF/(mozilla\.(rsa|sf)|cose\.sig)$", n)]
    return len(marks) >= 2


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    version_id = sys.argv[1]
    deliver = "--deliver" in sys.argv[2:]

    deadline = time.time() + MAX_HOURS * 3600
    while time.time() < deadline:
        try:
            version, status, url = version_state(version_id)
        except Exception as exc:  # transient: keep polling
            print(f"poll failed: {exc}", flush=True)
            time.sleep(POLL_SECONDS)
            continue

        print(f"{time.strftime('%H:%M:%S')} version {version} file status: {status}", flush=True)
        if status == "public" and url:
            out = os.path.join(ROOT, "dist", f"taste-engine-saver-{version}-signed.xpi")
            os.makedirs(os.path.dirname(out), exist_ok=True)
            tmp = out + ".part"
            with urllib.request.urlopen(url, timeout=120) as res, open(tmp, "wb") as fh:
                fh.write(res.read())
            if not signed_ok(tmp):
                os.unlink(tmp)
                print("downloaded archive is not signed; leaving it alone", flush=True)
                return 1
            os.replace(tmp, out)
            print(f"signed: {out}", flush=True)
            print(subprocess.run(["sha256sum", out], capture_output=True, text=True).stdout.strip(), flush=True)

            if deliver:
                subprocess.run(["ssh", "doom-linux", "mkdir -p ~/Projects/extensions/taste-engine-saver"], check=False)
                subprocess.run(["scp", "-q", out, DELIVER_TARGET], check=True)
                local_sum = subprocess.run(["sha256sum", out], capture_output=True, text=True).stdout.split()[0]
                remote = subprocess.run(
                    ["ssh", "doom-linux", f"sha256sum ~/Projects/extensions/taste-engine-saver/{os.path.basename(out)}"],
                    capture_output=True, text=True, check=True,
                ).stdout.split()[0]
                print(f"delivered: {'MATCH' if local_sum == remote.split('/')[0] else 'MISMATCH'} ({remote.split('/')[0]})", flush=True)
            return 0

        time.sleep(POLL_SECONDS)

    print("gave up waiting for approval", flush=True)
    return 1


if __name__ == "__main__":
    sys.exit(main())
