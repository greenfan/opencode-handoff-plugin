"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const net = require("node:net");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Readable } = require("node:stream");
const config = require("../config.cjs");
const { createAdapter } = require("../server.cjs");
const saveHandoff = require("../save-handler.cjs");

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}
function close(server) {
  server.closeAllConnections?.();
  return new Promise((resolve) => server.close(resolve));
}

test("configuration rejects ambiguous origins and upstream credentials", () => {
  assert.throws(() => config({ HANDOFF_ORIGINS: "http://example.test/path" }));
  assert.throws(() => config({ HANDOFF_ORIGINS: "http://example.test,https://example.test" }));
  assert.throws(() => config({ OPENCODE_UPSTREAM: "http://user:pass@localhost:1" }));
  assert.equal(config({}).origins.get("127.0.0.1:49375"), "http://127.0.0.1:49375");
});

test("adapter injects UI, authenticates saves, validates origin, and proxies upgrades", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-web-test-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const html = "<html><head><title>OpenCode</title></head><body></body></html>";
  const upstream = http.createServer((req, res) => {
    if (req.url === "/sw.js") return res.end('url:"index.html",revision:"old",integrity:"old"');
    if (req.url === "/index.html" || req.url === "/server/test/session/ses_1") {
      res.setHeader("content-type", "text/html");
      res.setHeader("etag", '"old"');
      return res.end(html);
    }
    if (req.url === "/api/session/ses_1") {
      if (req.headers.authorization !== "Bearer test") {
        res.writeHead(401);
        return res.end();
      }
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({ data: { location: { directory } } }));
    }
    res.end("proxied");
  });
  upstream.on("upgrade", (_req, socket) => {
    socket.end("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n");
  });
  const upstreamPort = await listen(upstream);
  t.after(() => close(upstream));
  const adapter = await createAdapter({
    upstream: `http://127.0.0.1:${upstreamPort}`,
    origins: new Map([["adapter.test", "http://adapter.test"]]),
  });
  const port = await listen(adapter);
  t.after(() => close(adapter));
  const base = `http://127.0.0.1:${port}`;
  // Modern Node fetch replaces Host. Exercise the proxy's actual Host checks.
  function fetch(url, { method, headers, body } = {}) {
    return new Promise((resolve, reject) => {
      const req = http.request(url, { method, headers }, (res) => {
        resolve(new Response(Readable.toWeb(res), { status: res.statusCode, headers: res.headers }));
      });
      req.on("error", reject);
      req.end(body);
    });
  }
  const headers = { host: "adapter.test" };
  const page = await fetch(base + "/index.html", { headers });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<script src="\/_oc\/handoff\.js"><\/script><\/head>/);
  assert.equal(page.headers.get("etag"), null);
  assert.match(await (await fetch(base + "/sw.js", { headers })).text(), /integrity:"sha256-/);
  assert.match(await (await fetch(base + "/_oc/handoff.js", { headers })).text(), /async function handoff/);
  assert.equal(await (await fetch(base + "/api/example", { headers })).text(), "proxied");
  assert.equal((await fetch(base + "/", { headers: { host: "evil.test" } })).status, 403);

  const body = JSON.stringify({ sid: "ses_1", archive: "test transcript", text: "test summary" });
  const saveHeaders = { ...headers, origin: "http://adapter.test", "content-type": "application/json" };
  assert.equal((await fetch(base + "/_oc/save", {
    method: "POST", headers: { ...saveHeaders, origin: "http://evil.test", authorization: "Bearer test" }, body,
  })).status, 400);
  assert.equal((await fetch(base + "/_oc/save", { method: "POST", headers: saveHeaders, body })).status, 401);
  const saved = await fetch(base + "/_oc/save", {
    method: "POST", headers: { ...saveHeaders, authorization: "Bearer test" }, body,
  });
  assert.equal(saved.status, 200);
  const files = await saved.json();
  assert.equal(fs.readFileSync(files.file, "utf8"), "test transcript");
  assert.match(fs.readFileSync(files.note, "utf8"), /test summary/);
  assert.equal(fs.statSync(files.file).mode & 0o777, 0o600);

  const response = await new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1", () => {
      socket.write("GET /socket HTTP/1.1\r\nHost: adapter.test\r\nOrigin: http://adapter.test\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n");
    });
    let data = "";
    socket.setTimeout(5000, () => socket.destroy(Error("upgrade timeout")));
    socket.on("data", (chunk) => { data += chunk; });
    socket.on("end", () => resolve(data));
    socket.on("error", reject);
  });
  assert.match(response, /^HTTP\/1\.1 101/);
});

test("adapter refuses unknown service-worker format", async (t) => {
  const upstream = http.createServer((req, res) => {
    res.end(req.url === "/index.html" ? "<html><head></head></html>" : "// unknown worker");
  });
  const port = await listen(upstream);
  t.after(() => close(upstream));
  await assert.rejects(createAdapter({
    upstream: `http://127.0.0.1:${port}`, origins: new Map(),
  }), /Unsupported service-worker/);
});

test("save handler rejects a symlinked project metadata directory", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-symlink-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, "project");
  const outside = path.join(root, "outside");
  fs.mkdirSync(project);
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(project, ".opencode"));
  const req = Readable.from([Buffer.from(JSON.stringify({
    sid: "ses_1", archive: "transcript", text: "summary",
  }))]);
  req.method = "POST";
  req.headers = { "content-type": "application/json" };
  let status;
  const res = { setHeader() {}, writeHead(code) { status = code; }, end() {} };
  await saveHandoff(req, res, { isLocal: () => true, authenticateSession: () => project });
  assert.equal(status, 400);
  assert.deepEqual(fs.readdirSync(outside), []);
});
