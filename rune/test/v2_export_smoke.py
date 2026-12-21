#!/usr/bin/env python3
"""Start an isolated V2 server and verify the session export boundary."""

import argparse
import base64
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
import uuid


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", required=True, help="Absolute path to the OpenCode 2.6.6 executable")
    parser.add_argument("--confirm-isolated", required=True, action="store_true")
    args = parser.parse_args()
    binary = Path(args.binary)
    if not binary.is_absolute() or not binary.is_file():
        parser.error("binary must be an existing absolute path")

    # Every server directory and the project are created for this test alone.
    with tempfile.TemporaryDirectory(prefix="opencode-handoff-export-") as temporary:
        root = Path(temporary)
        for name in ("home", "config", "data", "cache", "state", "tmp", "project"):
            (root / name).mkdir(mode=0o700)
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        password = secrets.token_urlsafe(32)
        env = {
            "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
            "HOME": str(root / "home"),
            "XDG_CONFIG_HOME": str(root / "config"),
            "XDG_DATA_HOME": str(root / "data"),
            "XDG_CACHE_HOME": str(root / "cache"),
            "XDG_STATE_HOME": str(root / "state"),
            "TMPDIR": str(root / "tmp"),
            "OPENCODE_PASSWORD": password,
        }
        config = root / "config" / "opencode"
        config.mkdir(mode=0o700)
        (config / "opencode.json").write_text('{"update":"disable"}')
        auth = base64.b64encode(("opencode:" + password).encode()).decode()
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

        def request(method, path, body=None):
            req = urllib.request.Request(
                f"http://127.0.0.1:{port}" + path,
                data=None if body is None else json.dumps(body).encode(),
                method=method,
                headers={"Authorization": "Basic " + auth, "Content-Type": "application/json"},
            )
            with opener.open(req, timeout=10) as response:
                return json.load(response)

        with (root / "server.log").open("w") as log:
            proc = subprocess.Popen(
                [str(binary), "serve", "--hostname", "127.0.0.1", "--port", str(port)],
                cwd=root / "project", env=env, stdout=log, stderr=subprocess.STDOUT,
            )
            try:
                for _ in range(100):
                    if proc.poll() is not None:
                        raise RuntimeError("Isolated server exited before becoming ready")
                    try:
                        request("GET", "/api/info")
                        break
                    except (urllib.error.URLError, ConnectionError, TimeoutError):
                        time.sleep(0.1)
                else:
                    raise RuntimeError("Isolated server did not become ready")

                info = request("POST", "/api/session", {
                    "title": "Export test template",
                    "location": {"directory": str(root / "project")},
                })["data"]
                info["id"] = "ses_" + uuid.uuid4().hex
                markers = ["first synthetic test message", "second synthetic test message"]
                messages = [
                    {"id": "msg_" + uuid.uuid4().hex, "time": {"created": 1000 + i},
                     "type": "user", "text": text}
                    for i, text in enumerate(markers)
                ]
                imported = request("POST", "/api/experimental/session/import", {
                    "info": info, "messages": messages, "location": {"directory": str(root / "project")},
                })["data"]
                sid = imported["id"]
                exported = request("GET", f"/api/experimental/session/{sid}/export")["data"]
                if exported["info"]["id"] != sid or [m["text"] for m in exported["messages"]] != markers:
                    raise RuntimeError("Export did not include the expected test transcript")
                request("POST", f"/api/session/{sid}/prompt", {"text": "queued test only", "resume": False})
                again = request("GET", f"/api/experimental/session/{sid}/export")["data"]
                inbox = request("GET", f"/api/session/{sid}/inbox")["data"]
                if any(m.get("text") == "queued test only" for m in again["messages"]):
                    raise RuntimeError("Queued message unexpectedly appeared in export")
                if "queued test only" not in json.dumps(inbox):
                    raise RuntimeError("Queued test message was not found in inbox")
                print("PASS: isolated export contains imported messages and excludes queued input")
            finally:
                proc.terminate()
                try:
                    proc.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=10)


if __name__ == "__main__":
    main()
