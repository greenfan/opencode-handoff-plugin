"use strict";

// Extracted from the legacy web proxy. Callbacks are supplied by the host.
const fs = require("node:fs");
const path = require("node:path");

module.exports = async function saveHandoff(request, response, { isLocal, authenticateSession }) {
  try {
    if (!isLocal(request) || request.method !== "POST" ||
        request.headers["content-type"] !== "application/json") {
      throw Error("origin");
    }
    let raw = "";
    request.setEncoding("utf8");
    for await (const chunk of request) {
      raw += chunk;
      if (raw.length > 25000000) throw Error("size");
    }
    const { sid, archive, text } = JSON.parse(raw);
    if (!/^ses_[\w-]+$/.test(sid) || !text.trim() || !archive.trim()) {
      throw Error("input");
    }
    const dir = await authenticateSession(request, sid);
    const root = fs.realpathSync(dir);
    const stamp = new Date().toISOString().replace(/:/g, "-") + "-" + sid;
    function write(folder, ext, body) {
      let base = root;
      for (const part of [".opencode", folder]) {
        base = path.join(base, part);
        if (!fs.existsSync(base)) fs.mkdirSync(base, { mode: 0o700 });
        if (!fs.lstatSync(base).isDirectory()) throw Error("unsafe path");
      }
      const file = path.join(base, stamp + ext);
      fs.writeFileSync(file, body, { flag: "wx", mode: 0o600 });
      return file;
    }
    const file = write("archives", ".txt", archive);
    const note = write("handoffs", ".md", `# Handoff\nSource: ${sid}\nArchive: ${file}\n\n${text}\n`);
    return response.end(JSON.stringify({ file, note }));
  } catch (error) {
    response.writeHead(error.message === "auth" ? 401 : 400);
    return response.end("Unable to save handoff");
  }
};
