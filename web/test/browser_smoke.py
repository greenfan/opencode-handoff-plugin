"""Optional browser smoke test against a mock upstream; never touches OpenCode."""
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
HTML = """<html><head><meta charset="utf-8"><title>Fixture</title></head><body>
<form><div data-component="composer-editor" contenteditable="true"></div></form>
<script>fetch('/api/info', {headers:{authorization:'Bearer fixture'}})</script>
</body></html>"""


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def main():
    streaming = "--stream" in sys.argv
    with tempfile.TemporaryDirectory(prefix="handoff-browser-") as directory:
        prompts = []
        draft_prompted = threading.Event()

        class Upstream(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def send(self, data, status=200, content_type="application/json"):
                encoded = data.encode() if isinstance(data, str) else json.dumps(data).encode()
                self.send_response(status)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(encoded)))
                self.end_headers()
                self.wfile.write(encoded)

            def do_GET(self):
                route = self.path.split("?")[0]
                if route == "/sw.js":
                    return self.send('url:"index.html",revision:"old",integrity:"old"',
                                     content_type="application/javascript")
                if route == "/index.html" or route.startswith("/server/"):
                    return self.send(HTML, content_type="text/html")
                if self.headers.get("Authorization") != "Bearer fixture":
                    return self.send({}, 401)
                if route == "/api/info":
                    return self.send({"data": {}})
                if route == "/api/event":
                    self.send_response(200)
                    self.send_header("Content-Type", "text/event-stream")
                    self.end_headers()
                    try:
                        self.wfile.write(b'data: {"type":"server.connected"}\n\n')
                        self.wfile.flush()
                        if draft_prompted.wait(10):
                            for event in [
                                {"type": "session.text.delta",
                                 "data": {"sessionID": "ses_fork", "delta": "## Goal\nFixture summary"}},
                                {"type": "session.execution.succeeded", "data": {"sessionID": "ses_fork"}},
                            ]:
                                self.wfile.write(("data: " + json.dumps(event) + "\n\n").encode())
                                self.wfile.flush()
                    except (BrokenPipeError, ConnectionResetError):
                        pass
                    return
                if route == "/api/model":
                    return self.send({"data": []})
                if route == "/api/session":
                    return self.send({"data": []})
                if route == "/api/session/ses_1":
                    return self.send({"data": {"id": "ses_1", "title": "Fixture",
                                               "location": {"directory": directory}}})
                if route == "/api/experimental/session/ses_1/export":
                    return self.send({"data": {"messages": [{"type": "user", "text": "Fixture conversation"}]}})
                return self.send({"data": []})

            def do_POST(self):
                if self.headers.get("Authorization") != "Bearer fixture":
                    return self.send({}, 401)
                body = self.rfile.read(int(self.headers.get("Content-Length", "0")))
                data = json.loads(body or b"{}")
                if self.path == "/api/session/ses_1/fork":
                    return self.send({"data": {"id": "ses_fork"}}) if streaming else self.send({}, 503)
                if self.path == "/api/session/ses_fork/prompt":
                    draft_prompted.set()
                    return self.send({"data": {}})
                if self.path == "/api/session/ses_1/generate":
                    return self.send({"data": {"text": "## Goal\nFixture summary"}})
                if self.path == "/api/session":
                    return self.send({"data": {"id": "ses_new"}})
                if self.path == "/api/session/ses_new/prompt":
                    prompts.append(data["text"])
                    return self.send({"data": {}})
                return self.send({}, 404)

            def do_PATCH(self):
                self.rfile.read(int(self.headers.get("Content-Length", "0")))
                if self.headers.get("Authorization") != "Bearer fixture":
                    return self.send({}, 401)
                return self.send({"data": {}})

            def do_DELETE(self):
                return self.send({"data": {}})

        upstream = ThreadingHTTPServer(("127.0.0.1", 0), Upstream)
        thread = threading.Thread(target=upstream.serve_forever, daemon=True)
        thread.start()
        port = free_port()
        env = os.environ | {
            "OPENCODE_UPSTREAM": f"http://127.0.0.1:{upstream.server_port}",
            "HANDOFF_PORT": str(port),
        }
        adapter = subprocess.Popen(
            ["node", "cli.cjs"], cwd=ROOT, env=env,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
        )
        try:
            line = adapter.stdout.readline()
            if "listening" not in line:
                raise RuntimeError(f"adapter failed to start: {adapter.stderr.read()}")
            with sync_playwright() as playwright:
                browser = playwright.chromium.launch(headless=True, args=["--no-sandbox"])
                page = browser.new_page()
                page.goto(f"http://127.0.0.1:{port}/server/test/session/ses_1")
                page.get_by_role("button", name="◴ Handoff").click(timeout=10000)
                page.get_by_role("button", name="Generate handoff").click()
                page.get_by_label("Editable handoff").wait_for(state="visible")
                page.get_by_role("button", name="Save & continue").click()
                page.wait_for_url("**/session/ses_new")
                assert prompts and "Fixture summary" in prompts[0]
                assert list((Path(directory) / ".opencode" / "handoffs").glob("*.md"))
                assert list((Path(directory) / ".opencode" / "archives").glob("*.txt"))
                browser.close()
            print(f"Mocked browser handoff passed ({'streaming' if streaming else 'one-shot'}).")
        finally:
            adapter.terminate()
            adapter.wait(timeout=5)
            upstream.shutdown()
            upstream.server_close()


if __name__ == "__main__":
    main()
