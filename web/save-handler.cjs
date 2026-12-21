"use strict";

const fs = require("node:fs");
const path = require("node:path");

const MAX_BODY = 25_000_000;

// The host supplies both the same-origin check and authenticated session lookup.
module.exports = async function saveHandoff(req, res, { isLocal, authenticateSession }) {
  try {
    if (!isLocal(req) || req.method !== "POST" ||
        req.headers["content-type"] !== "application/json") throw Error("input");
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) throw Error("input");
      chunks.push(chunk);
    }
    const { sid, archive, text } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (typeof sid !== "string" || !/^ses_[\w-]+$/.test(sid) ||
        typeof text !== "string" || !text.trim() ||
        typeof archive !== "string" || !archive.trim()) throw Error("input");
    const root = fs.realpathSync(await authenticateSession(req, sid));
    const stamp = new Date().toISOString().replace(/:/g, "-") + "-" + sid;
    function write(folder, ext, body) {
      let base = root;
      for (const part of [".opencode", folder]) {
        base = path.join(base, part);
        try { fs.mkdirSync(base, { mode: 0o700 }); }
        catch (error) { if (error.code !== "EEXIST") throw error; }
        if (!fs.lstatSync(base).isDirectory()) throw Error("unsafe path");
      }
      const file = path.join(base, stamp + ext);
      fs.writeFileSync(file, body, { flag: "wx", mode: 0o600 });
      return file;
    }
    const file = write("archives", ".txt", archive);
    const note = write("handoffs", ".md", `# Handoff\nSource: ${sid}\nArchive: ${file}\n\n${text}\n`);
    res.setHeader("content-type", "application/json");
    res.setHeader("cache-control", "no-store");
    return res.end(JSON.stringify({ file, note }));
  } catch (error) {
    res.writeHead(error.message === "auth" ? 401 : 400, { "cache-control": "no-store" });
    return res.end("Unable to save handoff");
  }
};
