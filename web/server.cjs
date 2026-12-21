"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const http = require("node:http");
const https = require("node:https");
const httpProxy = require("http-proxy");
const saveHandoff = require("./save-handler.cjs");

const SCRIPT_PATH = "/_oc/handoff.js";

function inject(html) {
  if (!html.includes("</head>")) throw Error("Upstream HTML has no closing head");
  return html.replace("</head>", `<script src="${SCRIPT_PATH}"></script></head>`);
}

async function getText(url) {
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw Error(`Upstream bootstrap returned HTTP ${response.status}`);
  return response.text();
}

async function createAdapter(settings) {
  const { upstream, origins } = settings;
  const clientDir = path.join(__dirname, "client");
  const script = "(()=>{\n" + ["auth.js", "core.js", "ui.js"]
    .map((file) => fs.readFileSync(path.join(clientDir, file), "utf8"))
    .join("\n") + "\n})();";
  const index = inject(await getText(upstream + "/index.html"));
  const rawWorker = await getText(upstream + "/sw.js");
  const hash = crypto.createHash("sha256").update(index).digest();
  const entry = /url:"index\.html",revision:"[^"]+",integrity:"[^"]+"/;
  if (!entry.test(rawWorker)) throw Error("Unsupported service-worker precache format");
  const worker = rawWorker.replace(entry,
    `url:"index.html",revision:"${hash.toString("hex")}",integrity:"sha256-${hash.toString("base64")}"`) +
    "\nself.skipWaiting();self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));";

  const proxy = httpProxy.createProxyServer({ target: upstream, ws: true });
  proxy.on("error", (_error, _req, res) => {
    if (typeof res.writeHead === "function" && !res.headersSent) {
      res.writeHead(502);
      res.end("Upstream unavailable");
    } else {
      res.destroy();
    }
  });

  function allowedHost(req) {
    return origins.get(String(req.headers.host || "").toLowerCase());
  }
  async function authenticateSession(req, sid) {
    const response = await fetch(upstream + "/api/session/" + encodeURIComponent(sid), {
      headers: {
        host: req.headers.host,
        cookie: req.headers.cookie || "",
        authorization: req.headers.authorization || "",
      },
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw Error("auth");
    const body = await response.json();
    if (typeof body?.data?.location?.directory !== "string") throw Error("invalid session");
    return body.data.location.directory;
  }
  function proxyHtml(req, res) {
    const headers = { ...req.headers, "accept-encoding": "identity" };
    delete headers["if-none-match"];
    delete headers["if-modified-since"];
    const transport = upstream.startsWith("https:") ? https : http;
    const upstreamReq = transport.get(upstream + req.url, { headers }, (result) => {
      if (!result.headers["content-type"]?.startsWith("text/html")) {
        res.writeHead(result.statusCode, result.headers);
        return result.pipe(res);
      }
      if (result.headers["content-encoding"] &&
          result.headers["content-encoding"] !== "identity") {
        result.resume();
        res.writeHead(502);
        return res.end("Unsupported upstream HTML encoding");
      }
      let html = "";
      result.setEncoding("utf8");
      result.on("data", (chunk) => {
        html += chunk;
        if (html.length > 8_000_000) result.destroy();
      });
      result.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
      result.on("end", () => {
        try {
          const transformed = inject(html);
          delete result.headers["content-length"];
          delete result.headers.etag;
          res.writeHead(result.statusCode, result.headers);
          res.end(transformed);
        } catch {
          res.writeHead(502);
          res.end("Unsupported upstream HTML");
        }
      });
    });
    upstreamReq.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.end("Upstream unavailable");
    });
  }
  const server = http.createServer((req, res) => {
    const origin = allowedHost(req);
    if (!origin) { res.writeHead(403); return res.end("Unrecognized host"); }
    if (!req.url?.startsWith("/") || req.url.startsWith("//")) {
      res.writeHead(400);
      return res.end("Invalid request target");
    }
    const pathname = (req.url || "").split("?")[0];
    if (req.method === "GET" && pathname === SCRIPT_PATH) {
      res.writeHead(200, { "content-type": "application/javascript; charset=utf-8", "cache-control": "no-store" });
      return res.end(script);
    }
    if (req.method === "GET" && pathname === "/sw.js") {
      res.writeHead(200, { "content-type": "application/javascript", "cache-control": "no-cache" });
      return res.end(worker);
    }
    if (pathname === "/_oc/save") {
      return void saveHandoff(req, res, {
        isLocal: (request) => request.headers.origin === origin,
        authenticateSession,
      });
    }
    if (req.method === "GET" && !pathname.startsWith("/api/") &&
        (req.headers.accept?.includes("text/html") ||
         req.headers["sec-fetch-dest"] === "document" ||
         pathname.startsWith("/server/") || pathname === "/index.html")) {
      return proxyHtml(req, res);
    }
    proxy.web(req, res);
  });
  server.on("upgrade", (req, socket, head) => {
    const origin = allowedHost(req);
    if (!origin || !req.url?.startsWith("/") || req.url.startsWith("//") ||
        (req.headers.origin && req.headers.origin !== origin)) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    proxy.ws(req, socket, head);
  });
  return server;
}

module.exports = { createAdapter, inject };
