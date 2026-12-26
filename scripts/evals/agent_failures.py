#!/usr/bin/env python3
"""Eval: recurring taste-engine agent failures, replayed against the live stack.

Mined from Hermes session history (failure classes that kept coming back).
Each case in cases.json is one check. Run:

    python3 scripts/evals/agent_failures.py            # all cases
    python3 scripts/evals/agent_failures.py skill.size # one case

Exit code 0 when every case passes, 1 otherwise. Nothing is modified.
"""
from __future__ import annotations

import base64
import glob
import json
import os
import re
import subprocess
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CASES = Path(__file__).with_name("cases.json")
BASE = os.environ.get("TV_BASE", "http://127.0.0.1:8770")
CONTAINER = os.environ.get("TV_CONTAINER", "taste-engine")


def _auth_header() -> str:
    user = os.environ.get("TV_USER")
    password = os.environ.get("TV_PASS")
    if not (user and password):
        env = ROOT / ".env"
        if env.exists():
            for line in env.read_text().splitlines():
                if line.startswith("TV_USER="):
                    user = line.split("=", 1)[1].strip()
                elif line.startswith("TV_PASS="):
                    password = line.split("=", 1)[1].strip()
    if not (user and password):
        raise RuntimeError("TV_USER / TV_PASS not set and not found in .env")
    return "Basic " + base64.b64encode(f"{user}:{password}".encode()).decode()


def _mcp_bytes(tool: str, args: dict) -> int:
    payload = json.dumps(
        {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
         "params": {"name": tool, "arguments": args}}
    ).encode()
    req = urllib.request.Request(
        BASE + "/mcp", data=payload,
        headers={"content-type": "application/json", "authorization": _auth_header()},
    )
    with urllib.request.urlopen(req, timeout=180) as resp:
        return len(resp.read())


def _log_number(pattern: str) -> int | None:
    # the engine logs to stderr (eprintln!), so merge the streams
    out = subprocess.run(
        ["docker", "logs", CONTAINER], stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        text=True, errors="replace"
    ).stdout
    hits = re.findall(pattern, out)
    return int(hits[-1]) if hits else None


def check(case: dict) -> tuple[bool, str]:
    kind = case["kind"]
    if kind == "file_size":
        size = Path(case["path"]).stat().st_size
        return size <= case["max"], f"{size} chars (max {case['max']})"
    if kind == "source_number":
        src = (ROOT / case["path"]).read_text()
        hit = re.search(case["pattern"], src)
        if not hit:
            return False, f"pattern not found in {case['path']}"
        value = int(hit.group(1))
        return value >= case["min"], f"= {value} (min {case['min']})"
    if kind == "mcp_bytes":
        size = _mcp_bytes(case["tool"], case.get("args", {}))
        return size <= case["max"], f"{size} bytes (max {case['max']})"
    if kind == "log_number":
        value = _log_number(case["pattern"])
        if value is None:
            return False, "no matching log line in container logs"
        return value <= case["max"], f"= {value} (max {case['max']})"
    raise ValueError(f"unknown kind {kind}")


def main(argv: list[str]) -> int:
    cases = json.loads(CASES.read_text())["cases"]
    wanted = set(argv)
    if wanted:
        cases = [c for c in cases if c["id"] in wanted]
    failed = 0
    print(f"{'CASE':<28} {'RESULT':<6} EVIDENCE")
    for case in cases:
        try:
            ok, evidence = check(case)
        except Exception as exc:  # a broken check is a failing case, never a crash
            ok, evidence = False, f"check error: {exc}"
        failed += 0 if ok else 1
        print(f"{case['id']:<28} {'PASS' if ok else 'FAIL':<6} {evidence}")
    total = len(cases)
    print(f"\nscore {total - failed}/{total}  ({failed} failing)")
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
