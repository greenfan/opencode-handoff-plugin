"use strict";

module.exports = function config(env = process.env) {
  const upstream = new URL(env.OPENCODE_UPSTREAM || "http://127.0.0.1:49374");
  if (!["http:", "https:"].includes(upstream.protocol) || upstream.username ||
      upstream.password || upstream.pathname !== "/" || upstream.search || upstream.hash) {
    throw Error("OPENCODE_UPSTREAM must be an HTTP(S) origin without credentials or a path");
  }
  const host = env.HANDOFF_HOST || "127.0.0.1";
  const port = Number(env.HANDOFF_PORT || 49375);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error("Invalid HANDOFF_PORT");
  const entries = (env.HANDOFF_ORIGINS || `http://127.0.0.1:${port}`).split(",");
  const origins = new Map();
  for (const entry of entries) {
    const value = entry.trim();
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
        url.pathname !== "/" || url.search || url.hash || value.replace(/\/$/, "") !== url.origin) {
      throw Error("HANDOFF_ORIGINS must contain exact HTTP(S) origins");
    }
    if (origins.has(url.host) && origins.get(url.host) !== url.origin) {
      throw Error("Each allowed host must use exactly one scheme");
    }
    origins.set(url.host, url.origin);
  }
  return { upstream: upstream.origin, host, port, origins };
};
