#!/usr/bin/env python3
"""Opt-in lifecycle smoke test against an explicitly selected isolated V2 server."""

import argparse
import base64
import json
import os
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import uuid


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", required=True, help="Loopback-only standalone server URL")
    parser.add_argument("--project-root", required=True, help="Existing test-only directory on this server")
    parser.add_argument("--confirm-isolated", action="store_true", required=True)
    args = parser.parse_args()

    url = urllib.parse.urlsplit(args.url)
    if url.scheme != "http" or url.hostname not in ("127.0.0.1", "localhost", "::1"):
        parser.error("url must be an HTTP loopback address")
    if url.username or url.password or url.path not in ("", "/") or url.query or url.fragment:
        parser.error("url must not contain credentials, path, query or fragment")
    password = os.environ.get("OPENCODE_PASSWORD")
    if not password:
        parser.error("set OPENCODE_PASSWORD in the environment")
    root = os.path.realpath(args.project_root)
    if not os.path.isdir(root):
        parser.error("project-root must exist on the server's host")

    base = args.url.rstrip("/")
    authorization = base64.b64encode(("opencode:" + password).encode()).decode()
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())

    def request(method, path, body=None):
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request(
            base + path,
            data=data,
            method=method,
            headers={"Authorization": "Basic " + authorization, "Content-Type": "application/json"},
        )
        # Do not forward credentials through a proxy or redirect.
        with opener.open(req, timeout=30) as response:
            result = response.read()
            return json.loads(result) if result else None

    project = tempfile.mkdtemp(prefix="handoff-v2-smoke-", dir=root)
    ids = []
    failure = None
    try:
        location = {"directory": project}
        for label in ("source", "continuation"):
            result = request("POST", "/api/session", {
                "title": "Handoff isolated smoke " + label + " " + uuid.uuid4().hex,
                "location": location,
            })
            session = result["data"]
            ids.append(session["id"])
            print("Created test session:", session["id"], flush=True)
            if session["location"]["directory"] != project:
                raise RuntimeError("server created session in an unexpected location")
        source, continuation = ids
        if source == continuation:
            raise RuntimeError("continuation is not a fresh session")
        text = "Synthetic Handoff test only: " + uuid.uuid4().hex
        request("POST", f"/api/session/{continuation}/prompt", {"text": text, "resume": False})
        inbox = request("GET", f"/api/session/{continuation}/inbox")
        if text not in json.dumps(inbox):
            raise RuntimeError("queued continuation was not found")
        if request("GET", f"/api/session/{source}")["data"]["id"] != source:
            raise RuntimeError("source session was not preserved")
        print("PASS: fresh session, queued continuation, and preserved source")
    except Exception as exc:
        failure = exc
    finally:
        for sid in reversed(ids):
            try:
                request("DELETE", f"/api/session/{sid}")
                print("Removed test session:", sid)
            except Exception as exc:
                print("WARNING: failed to remove test session:", sid, type(exc).__name__)
                failure = failure or exc
        try:
            os.rmdir(project)
        except OSError:
            print("WARNING: test project was not empty; retained:", project)
            failure = failure or RuntimeError("test project cleanup incomplete")
    if failure:
        raise failure


if __name__ == "__main__":
    main()
