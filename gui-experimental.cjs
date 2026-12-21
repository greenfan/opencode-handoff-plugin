"use strict";

/* opencode-handoff v1.0.0 — streaming handoff modal (preview + edit + archive + continue).
 *
 * Features:
 * - ComposerPill ("Handoff") + /handoff slash command.
 * - Opens a native OpenCode Desktop modal (`ctx.dialogs.open` + `ctx.ui.Dialog`)
 *   styled with the app's native `--v2-*` theme tokens via `Style`.
 * - Streams the handoff summary in real time via a temporary archived fork
 *   (`session.fork` -> `PATCH archived:true` + SSE `/api/event` `session.text.delta`
 *   & `session.reasoning.delta` -> `DELETE` on finish/abort), with seamless
 *   fallback to one-shot `session.generate` (e.g. for empty sessions).
 * - Renders live Markdown during streaming with smart auto-scroll, then switches
 *   to a full-height Markdown editor so the user can review & edit before
 *   clicking Continue (or Ctrl/Cmd+Enter).
 * - Saves `<projectDir>/.opencode/handoffs/<UTC-timestamp>-handoff.md` via typed
 *   Electron main IPC (`opencode-handoff.fs`), creates a fresh session in the
 *   same project directory, opens & focuses its tab, and auto-sends the handoff.
 */

const { Show, createEffect, createSignal, onCleanup } = require("solid-js");
const { createComponent, insert } = require("solid-js/web");
const { Schema } = require("effect");
const {
  Command,
  ComposerPill,
  Ipc,
  Plugin,
  Style,
} = require("@opencode/plugin/gui");

/* Fixed handoff template, per locked plan. Dense, no filler. */
const TEMPLATE = [
  "Write a handoff summary for this conversation so work can continue in a fresh chat with zero prior context. Do not call any tools.",
  "",
  "Use exactly these markdown headings, in this order:",
  "## Goal",
  "## Decisions & rationale",
  "## Files touched",
  "## Current state",
  "## Next steps",
  "## Key facts",
  "",
  "Rules:",
  "- Files touched: absolute paths only; never copy file contents.",
  "- Current state: what exists right now (working, broken, half-done), stated exactly.",
  "- Next steps: ordered and concrete.",
  "- Key facts: names, versions, paths, hosts, ports, commands, config values that would be expensive to rediscover.",
  "- Be dense and concrete. No filler, no pleasantries, no meta-commentary.",
].join("\n");

const HANDOFF_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none">' +
  '<path d="M2.8 12.5a6.5 6.5 0 1 1 10.4 0" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>' +
  '<path d="M4.6 7.2l.7.4M8 4.4v.9M11.4 7.2l-.7.4M3.9 10.4h.9M12.1 10.4h-.9" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"/>' +
  '<path d="M8 9.5V4.9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" transform="rotate(-15 8 9.5)"/>' +
  '<circle cx="8" cy="9.5" r="1.1" fill="currentColor"/>' +
  '<path d="M5.5 13.6h5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>' +
  "</svg>";

const MODAL_CSS = `
[data-scrollable]:has(> .oc-handoff-body) {
  display: flex;
  flex-direction: column;
  overflow: hidden !important;
  padding: 0 16px 4px !important;
}

.oc-handoff-body {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
  gap: 10px;
  font-family: var(--v2-font-family-sans, ui-sans-serif, system-ui, sans-serif);
}

.oc-handoff-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-shrink: 0;
  padding: 2px 0;
}

.oc-handoff-status-group {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.oc-handoff-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 24px;
  padding: 0 9px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  border: 1px solid var(--v2-border-border-base);
  background: var(--v2-background-bg-layer-01);
  color: var(--v2-text-text-muted);
  white-space: nowrap;
}

.oc-handoff-badge[data-tone="streaming"] {
  background: var(--v2-state-bg-info);
  border-color: var(--v2-state-border-info);
  color: var(--v2-state-fg-info);
}

.oc-handoff-badge[data-tone="ready"] {
  background: var(--v2-state-bg-success);
  border-color: var(--v2-state-border-success);
  color: var(--v2-state-fg-success);
}

.oc-handoff-badge[data-tone="warning"] {
  background: var(--v2-state-bg-warning);
  border-color: var(--v2-state-border-warning);
  color: var(--v2-state-fg-warning);
}

.oc-handoff-badge[data-tone="error"] {
  background: var(--v2-state-bg-danger);
  border-color: var(--v2-state-border-danger);
  color: var(--v2-state-fg-danger);
}

.oc-handoff-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: currentColor;
  flex-shrink: 0;
}

.oc-handoff-badge[data-tone="streaming"] .oc-handoff-dot {
  animation: oc-handoff-pulse 1.2s ease-in-out infinite;
}

@keyframes oc-handoff-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.35; transform: scale(0.75); }
}

.oc-handoff-meta {
  font-size: 12px;
  color: var(--v2-text-text-faint);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.oc-handoff-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.oc-handoff-segmented {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: 7px;
  background: var(--v2-background-bg-layer-01);
  border: 1px solid var(--v2-border-border-base);
}

.oc-handoff-seg-btn {
  appearance: none;
  border: none;
  background: transparent;
  color: var(--v2-text-text-muted);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  height: 22px;
  padding: 0 10px;
  border-radius: 5px;
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease;
}

.oc-handoff-seg-btn:hover:not(:disabled) {
  color: var(--v2-text-text-base);
}

.oc-handoff-seg-btn[data-active="true"] {
  background: var(--v2-background-bg-layer-03, var(--v2-overlay-simple-overlay-pressed));
  color: var(--v2-text-text-base);
  box-shadow: var(--v2-elevation-elements);
}

.oc-handoff-seg-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.oc-handoff-copy-btn {
  appearance: none;
  border: 1px solid var(--v2-border-border-base);
  background: var(--v2-background-bg-layer-01);
  color: var(--v2-text-text-muted);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  height: 26px;
  padding: 0 10px;
  border-radius: 6px;
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
}

.oc-handoff-copy-btn:hover:not(:disabled) {
  background: var(--v2-overlay-simple-overlay-hover);
  color: var(--v2-text-text-base);
  border-color: var(--v2-border-border-strong);
}

.oc-handoff-copy-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.oc-handoff-error {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--v2-state-border-danger);
  background: var(--v2-state-bg-danger);
  color: var(--v2-state-fg-danger);
  font-size: 12.5px;
  line-height: 1.45;
  flex-shrink: 0;
  word-break: break-word;
}

.oc-handoff-surface {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
  border-radius: 10px;
  border: 1px solid var(--v2-border-border-base);
  background: var(--v2-background-bg-deep);
  box-shadow: var(--v2-elevation-input);
  overflow: hidden;
  transition: border-color 140ms ease;
}

.oc-handoff-surface:focus-within {
  border-color: var(--v2-border-border-focus, var(--v2-border-border-strong));
}

.oc-handoff-preview {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 18px 22px;
  color: var(--v2-text-text-base);
  font-size: 13.5px;
  line-height: 1.62;
  user-select: text;
}

.oc-handoff-preview-cursor {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
  padding: 4px 10px;
  border-radius: 999px;
  background: var(--v2-background-bg-layer-01);
  border: 1px solid var(--v2-border-border-muted);
  color: var(--v2-text-text-muted);
  font-size: 12px;
}

.oc-handoff-caret {
  display: inline-block;
  width: 7px;
  height: 13px;
  border-radius: 1.5px;
  background: var(--v2-state-fg-info, var(--v2-text-text-accent));
  animation: oc-handoff-blink 0.9s steps(2, start) infinite;
}

@keyframes oc-handoff-blink {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.15; }
}

.oc-handoff-skeleton {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 6px 0;
}

.oc-handoff-skeleton-head {
  display: flex;
  align-items: center;
  gap: 10px;
  color: var(--v2-text-text-muted);
  font-size: 13px;
  font-weight: 500;
}

.oc-handoff-skeleton-lines {
  display: flex;
  flex-direction: column;
  gap: 9px;
  margin-top: 4px;
}

.oc-handoff-skeleton-bar {
  height: 11px;
  border-radius: 5px;
  background: var(--v2-background-bg-layer-02, var(--v2-overlay-simple-overlay-hover));
  animation: oc-handoff-shimmer 1.5s ease-in-out infinite;
}

.oc-handoff-skeleton-bar.heading {
  height: 14px;
  width: 28%;
  margin-top: 8px;
  background: var(--v2-background-bg-layer-03, var(--v2-overlay-simple-overlay-pressed));
}

@keyframes oc-handoff-shimmer {
  0%, 100% { opacity: 0.45; }
  50% { opacity: 0.9; }
}

.oc-handoff-editor {
  flex: 1 1 auto;
  width: 100%;
  height: 100%;
  min-height: 0;
  resize: none;
  border: none;
  outline: none;
  background: transparent;
  color: var(--v2-text-text-base);
  font-family: var(--v2-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 13px;
  line-height: 1.62;
  padding: 16px 20px;
  tab-size: 2;
  box-sizing: border-box;
  overflow-y: auto;
}

.oc-handoff-editor::placeholder {
  color: var(--v2-text-text-faint);
}

.oc-handoff-editor:disabled {
  opacity: 0.65;
  cursor: wait;
}

.oc-handoff-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
}

.oc-handoff-footer-left,
.oc-handoff-footer-right {
  display: flex;
  align-items: center;
  gap: 8px;
}

.oc-handoff-hint {
  font-size: 11.5px;
  color: var(--v2-text-text-faint);
  user-select: none;
  padding-left: 4px;
}
`;

const HandoffFs = Ipc.define({
  id: "opencode-handoff.fs",
  methods: {
    write: {
      input: Schema.Struct({
        directory: Schema.String,
        filename: Schema.String,
        content: Schema.String,
      }),
      output: Schema.Struct({
        path: Schema.String,
      }),
    },
    writeArchive: {
      input: Schema.Struct({
        directory: Schema.String,
        filename: Schema.String,
        content: Schema.String,
      }),
      output: Schema.Struct({
        path: Schema.String,
      }),
    },
  },
});

function utcTimestamp(d) {
  const p = (n) => String(n).padStart(2, "0");
  return (
    d.getUTCFullYear() +
    "-" + p(d.getUTCMonth() + 1) +
    "-" + p(d.getUTCDate()) + "T" +
    p(d.getUTCHours()) +
    p(d.getUTCMinutes()) +
    p(d.getUTCSeconds()) + "Z"
  );
}

function errorMessage(e) {
  if (!e) return "Unknown error";
  if (typeof e === "string") return e;
  if (e.message) return String(e.message);
  try {
    return JSON.stringify(e);
  } catch (_err) {
    return String(e);
  }
}

function isAbortError(e) {
  if (!e) return false;
  if (e.name === "AbortError") return true;
  const msg = String(e.message || e);
  return /abort/i.test(msg);
}

function formatDuration(ms) {
  if (!ms || ms < 100) return "0.0s";
  return (ms / 1000).toFixed(1) + "s";
}

function formatCounts(text) {
  const trimmed = (text || "").trim();
  if (!trimmed) return "";
  const words = trimmed.split(/\s+/).length;
  return words + (words === 1 ? " word" : " words") + " · " + trimmed.length.toLocaleString() + " chars";
}

function deriveSessionTitle(sourceTitle, ts) {
  const clean = String(sourceTitle || "")
    .replace(/^(?:Handoff:\s*)+/i, "")
    .trim();
  if (!clean) return "Handoff " + ts;
  const clipped = clean.length > 56 ? clean.slice(0, 55).trimEnd() + "…" : clean;
  return "Handoff: " + clipped;
}

/* Browser-safe Basic auth headers using `session.server.{url,password}`. */
function serverHeaders(server, extra) {
  const headers = Object.assign({}, extra);
  if (server && server.password) {
    headers["authorization"] = "Basic " + btoa("opencode:" + server.password);
  }
  return headers;
}

function serverUrl(server, pathname) {
  return ((server && server.url) || "").replace(/\/+$/, "") + pathname;
}

async function serverFetchJson(server, method, pathname, body, signal) {
  const headers = serverHeaders(server, { "content-type": "application/json" });
  const init = { method, headers, signal };
  if (body !== undefined && body !== null) init.body = JSON.stringify(body);
  const res = await fetch(serverUrl(server, pathname), init);
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error("HTTP " + res.status + (detail ? ": " + detail.slice(0, 180) : ""));
  }
  if (res.status === 204) return undefined;
  const txt = await res.text().catch(() => "");
  if (!txt) return undefined;
  return JSON.parse(txt);
}

const MAX_TOOL_LOG_ITEMS = 50;
const MAX_TOOL_LOG_CHARS = 4000;
const ARCHIVE_TOOL_INPUT_LIMIT = 2048;
const ARCHIVE_TOOL_OUTPUT_LIMIT = 2048;
const ARCHIVE_SHELL_OUTPUT_LIMIT = 4096;

function clipText(str, max) {
  const s = String(str == null ? "" : str);
  if (s.length <= max) return s;
  const omitted = s.length - max;
  return s.slice(0, max) + "\n... [truncated " + omitted.toLocaleString() + " chars]";
}

function oneLine(str, max) {
  const s = String(str == null ? "" : str).replace(/\s+/g, " ").trim();
  if (s.length <= max) return s;
  return s.slice(0, Math.max(0, max - 1)).trimEnd() + "…";
}

function safeJsonStringify(val, indent) {
  try {
    return JSON.stringify(val, null, indent);
  } catch (_e) {
    return String(val);
  }
}

function isoTime(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "";
  try {
    return new Date(ms).toISOString();
  } catch (_e) {
    return "";
  }
}

function formatModelRef(model) {
  if (!model) return "";
  if (typeof model === "string") return model;
  const id = model.id || model.modelID || "";
  const prov = model.providerID || "";
  return prov && id ? prov + "/" + id : id || prov;
}

/* Fetches the complete session transcript (all messages including pre-compaction
 * history and tool calls). Prefers the single-call `/export` endpoint and falls
 * back to cursor-paginated `/message` listing if unavailable.
 */
async function fetchSessionTranscript(server, sid, signal) {
  if (!server || !server.url || !sid) return { info: null, messages: [] };
  try {
    const res = await serverFetchJson(
      server,
      "GET",
      "/api/experimental/session/" + encodeURIComponent(sid) + "/export",
      undefined,
      signal,
    );
    const data = (res && res.data) || res;
    if (data && Array.isArray(data.messages)) {
      return { info: data.info || null, messages: data.messages };
    }
  } catch (e) {
    if (signal && signal.aborted) throw e;
  }

  let info = null;
  try {
    const infoRes = await serverFetchJson(
      server,
      "GET",
      "/api/session/" + encodeURIComponent(sid),
      undefined,
      signal,
    );
    info = (infoRes && infoRes.data) || infoRes || null;
  } catch (e) {
    if (signal && signal.aborted) throw e;
  }

  const messages = [];
  let cursor = null;
  for (let page = 0; page < 50; page++) {
    if (signal && signal.aborted) throw new DOMException("Aborted", "AbortError");
    const qs = cursor
      ? "limit=100&cursor=" + encodeURIComponent(cursor)
      : "limit=100&order=asc";
    const pageRes = await serverFetchJson(
      server,
      "GET",
      "/api/session/" + encodeURIComponent(sid) + "/message?" + qs,
      undefined,
      signal,
    );
    const items = (pageRes && Array.isArray(pageRes.data) && pageRes.data) || [];
    for (let i = 0; i < items.length; i++) messages.push(items[i]);
    const nextCursor = pageRes && pageRes.cursor && pageRes.cursor.next;
    if (!nextCursor || !items.length) break;
    cursor = nextCursor;
  }

  return { info, messages };
}

function summarizeToolPart(part) {
  const name = (part && part.name) || "tool";
  const state = (part && part.state) || {};
  const input = (state && state.input && typeof state.input === "object") ? state.input : {};
  const meta = (state && state.metadata && typeof state.metadata === "object") ? state.metadata : {};
  const status = state.status || "unknown";

  let detail = "";
  if (name === "read" || name === "write" || name === "edit") {
    detail = input.path || "";
    if (name === "read" && (input.offset || input.limit)) {
      detail += " (offset=" + (input.offset || 1) + (input.limit ? ", limit=" + input.limit : "") + ")";
    } else if (name === "edit" && input.replaceAll) {
      detail += " (replaceAll)";
    }
  } else if (name === "glob") {
    detail = (input.pattern || "") + (input.path ? " in " + input.path : "");
  } else if (name === "grep") {
    detail =
      (input.pattern ? "/" + oneLine(input.pattern, 60) + "/" : "") +
      (input.path ? " in " + input.path : "") +
      (input.include ? " (" + input.include + ")" : "");
  } else if (name === "shell") {
    detail = oneLine(input.command || "", 120) + (input.workdir ? " [cwd: " + input.workdir + "]" : "");
  } else if (name === "webfetch") {
    detail = input.url || "";
  } else if (name === "websearch") {
    detail = oneLine(input.query || "", 100);
  } else if (name === "skill") {
    detail = input.id || "";
  } else if (name === "subagent") {
    detail = (input.agent || "") + (input.description ? ": " + oneLine(input.description, 80) : "");
  } else if (name === "execute") {
    if (Array.isArray(meta.toolCalls) && meta.toolCalls.length) {
      const sub = meta.toolCalls.slice(0, 4).map((tc) => {
        const tn = (tc && tc.tool) || "call";
        const ti = tc && tc.input;
        if (tn === "fetch" && ti && ti.url) {
          return (ti.method || "GET") + " " + oneLine(ti.url, 80);
        }
        return tn;
      });
      detail = sub.join(", ") + (meta.toolCalls.length > 4 ? " (+" + (meta.toolCalls.length - 4) + " more)" : "");
    } else if (input.code) {
      const firstLine = String(input.code)
        .split("\n")
        .map((l) => l.trim())
        .find((l) => l && !l.startsWith("//"));
      detail = oneLine(firstLine || input.code, 120);
    }
  } else {
    detail = oneLine(safeJsonStringify(input), 120);
  }

  let suffix = "";
  if (status === "error") {
    const errMsg = state.error && (state.error.message || state.error.name || safeJsonStringify(state.error));
    suffix = " [error" + (errMsg ? ": " + oneLine(errMsg, 80) : "") + "]";
  } else if (status !== "completed") {
    suffix = " [" + status + "]";
  }

  return "[" + name + "]" + (detail ? " " + detail : "") + suffix;
}

/* Builds a compact, capped ground-truth tool activity log from session messages
 * to inject into the handoff prompt for accurate Files touched / Current state.
 */
function buildToolCallAppendix(messages) {
  if (!Array.isArray(messages) || !messages.length) return "";

  const entries = [];
  const modifiedFiles = new Set();

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (!msg) continue;

    if (msg.type === "shell") {
      const cmd = oneLine(msg.command || "", 120);
      const exitStr = msg.exit !== undefined && msg.exit !== null ? " exit=" + msg.exit : "";
      entries.push("[shell] " + cmd + " (" + (msg.status || "done") + exitStr + ")");
      continue;
    }

    if (msg.type !== "assistant") continue;

    if (msg.snapshot && Array.isArray(msg.snapshot.files)) {
      for (let f = 0; f < msg.snapshot.files.length; f++) {
        if (msg.snapshot.files[f]) modifiedFiles.add(String(msg.snapshot.files[f]));
      }
    }

    const parts = Array.isArray(msg.content)
      ? msg.content
      : Array.isArray(msg.parts)
        ? msg.parts
        : [];
    for (let j = 0; j < parts.length; j++) {
      const part = parts[j];
      if (!part || part.type !== "tool") continue;
      if (
        (part.name === "write" || part.name === "edit") &&
        part.state &&
        part.state.input &&
        typeof part.state.input.path === "string" &&
        part.state.input.path.trim()
      ) {
        modifiedFiles.add(part.state.input.path.trim());
      }
      entries.push(summarizeToolPart(part));
    }
  }

  if (!entries.length && !modifiedFiles.size) return "";

  const sections = [];
  let budget = MAX_TOOL_LOG_CHARS;

  if (modifiedFiles.size) {
    const fileLines = Array.from(modifiedFiles)
      .slice(-40)
      .map((f) => "- " + f);
    const modBlock = "Modified files observed via tools/snapshots:\n" + fileLines.join("\n");
    if (modBlock.length < budget - 400) {
      sections.push(modBlock);
      budget -= modBlock.length + 2;
    }
  }

  if (entries.length) {
    const total = entries.length;
    const recent = entries.slice(-MAX_TOOL_LOG_ITEMS);
    const kept = [];
    let used = 0;
    for (let k = recent.length - 1; k >= 0; k--) {
      const line = "- " + recent[k];
      if (used + line.length + 1 > budget - 80 && kept.length > 0) break;
      kept.push(line);
      used += line.length + 1;
    }
    kept.reverse();
    const header =
      kept.length < total
        ? "Tool calls (showing latest " + kept.length + " of " + total + "):"
        : "Tool calls (" + total + "):";
    sections.push(header + "\n" + kept.join("\n"));
  }

  return sections.join("\n\n");
}

function buildHandoffPrompt(toolLog) {
  if (!toolLog) return TEMPLATE;
  return (
    TEMPLATE +
    "\n\n---\n" +
    "Recent tool activity (ground truth from this session — use for ## Files touched and ## Current state; do not copy this log verbatim):\n" +
    toolLog
  );
}

function extractToolOutputText(contentArr) {
  if (!Array.isArray(contentArr) || !contentArr.length) return "";
  const chunks = [];
  for (let i = 0; i < contentArr.length; i++) {
    const item = contentArr[i];
    if (!item) continue;
    if (item.type === "text" && typeof item.text === "string") {
      chunks.push(item.text);
    } else if (item.type === "file") {
      chunks.push("[File: " + (item.filename || item.mime || "attachment") + "]");
    } else if (item.type === "resource") {
      const header = "[Resource: " + (item.uri || "") + "]";
      chunks.push(item.text ? header + "\n" + item.text : header);
    } else if (typeof item === "string") {
      chunks.push(item);
    } else {
      chunks.push(safeJsonStringify(item));
    }
  }
  return chunks.join("\n");
}

/* Renders a complete, self-contained plain-text archive of the full session
 * transcript (all messages, pre/post compaction history, reasoning, and tool calls).
 */
function renderPlainTextArchive(transcript, meta) {
  const info = (transcript && transcript.info) || {};
  const messages = (transcript && Array.isArray(transcript.messages) && transcript.messages) || [];
  const sid = (info && info.id) || (meta && meta.sid) || "";
  const dir = (info && info.location && info.location.directory) || (meta && meta.dir) || "";
  const ts = (meta && meta.ts) || utcTimestamp(new Date());

  let toolCount = 0;
  let compactionCount = 0;
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (!m) continue;
    if (m.type === "compaction") compactionCount++;
    if (m.type === "shell") toolCount++;
    if (m.type === "assistant") {
      const parts = Array.isArray(m.content) ? m.content : Array.isArray(m.parts) ? m.parts : [];
      for (let j = 0; j < parts.length; j++) {
        if (parts[j] && parts[j].type === "tool") toolCount++;
      }
    }
  }

  const lines = [];
  const sep = "=".repeat(80);
  const subSep = "-".repeat(80);

  lines.push(sep);
  lines.push("OPENCODE SESSION ARCHIVE");
  lines.push(sep);
  lines.push("Archived at: " + ts);
  lines.push("Session ID:  " + sid);
  if (info.title) lines.push("Title:       " + info.title);
  if (dir) lines.push("Directory:   " + dir);
  const modelStr = formatModelRef(info.model);
  if (modelStr) lines.push("Model:       " + modelStr);
  if (info.time && info.time.created) lines.push("Created:     " + isoTime(info.time.created));
  if (info.time && info.time.updated) lines.push("Updated:     " + isoTime(info.time.updated));
  if (info.tokens) {
    const t = info.tokens;
    const cache = t.cache || {};
    lines.push(
      "Tokens:      input=" + (t.input || 0) +
      " output=" + (t.output || 0) +
      " reasoning=" + (t.reasoning || 0) +
      " cache_read=" + (cache.read || 0) +
      " cache_write=" + (cache.write || 0),
    );
  }
  lines.push(
    "Messages:    " + messages.length +
    " (" + toolCount + " tool calls, " + compactionCount + " compactions)",
  );
  lines.push(sep);
  lines.push("");

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (!msg) continue;
    const idx = i + 1;
    const when = isoTime(msg.time && msg.time.created);
    const headerMeta = [when, msg.id].filter(Boolean).join(" · ");

    if (msg.type === "user") {
      lines.push(subSep);
      lines.push("#" + idx + " USER" + (headerMeta ? " [" + headerMeta + "]" : ""));
      lines.push(subSep);
      if (msg.text) lines.push(msg.text);
      if (Array.isArray(msg.files) && msg.files.length) {
        lines.push("[Attached files: " + msg.files.map((f) => (f && (f.path || f.filename || f.url)) || safeJsonStringify(f)).join(", ") + "]");
      }
      if (Array.isArray(msg.agents) && msg.agents.length) {
        lines.push("[Attached agents: " + msg.agents.map((a) => (a && (a.name || a.id)) || safeJsonStringify(a)).join(", ") + "]");
      }
      if (Array.isArray(msg.skills) && msg.skills.length) {
        lines.push("[Attached skills: " + msg.skills.map((s) => (s && (s.name || s.id)) || safeJsonStringify(s)).join(", ") + "]");
      }
      lines.push("");
    } else if (msg.type === "assistant") {
      const mInfo = [msg.agent, formatModelRef(msg.model)].filter(Boolean).join(" · ");
      lines.push(subSep);
      lines.push(
        "#" + idx + " ASSISTANT" +
        (mInfo ? " (" + mInfo + ")" : "") +
        (headerMeta ? " [" + headerMeta + "]" : ""),
      );
      lines.push(subSep);

      const parts = Array.isArray(msg.content) ? msg.content : Array.isArray(msg.parts) ? msg.parts : [];
      if (!parts.length && typeof msg.text === "string" && msg.text) {
        lines.push(msg.text);
      }
      for (let j = 0; j < parts.length; j++) {
        const part = parts[j];
        if (!part) continue;
        if (part.type === "reasoning") {
          if (part.text) {
            lines.push("[Reasoning]");
            lines.push(part.text);
            lines.push("[/Reasoning]");
            lines.push("");
          }
        } else if (part.type === "text") {
          if (part.text) {
            lines.push(part.text);
            lines.push("");
          }
        } else if (part.type === "tool") {
          const st = part.state || {};
          const status = st.status || "unknown";
          const dur =
            part.time && part.time.completed && (part.time.ran || part.time.created)
              ? formatDuration(part.time.completed - (part.time.ran || part.time.created))
              : "";
          lines.push(
            "[Tool: " + (part.name || "tool") +
            " | status=" + status +
            (dur ? " | " + dur : "") +
            (part.id ? " | id=" + part.id : "") +
            "]",
          );
          if (st.input !== undefined) {
            const inputStr = typeof st.input === "string" ? st.input : safeJsonStringify(st.input, 2);
            lines.push("Input:");
            lines.push(clipText(inputStr, ARCHIVE_TOOL_INPUT_LIMIT));
          }
          if (st.metadata && Array.isArray(st.metadata.toolCalls) && st.metadata.toolCalls.length) {
            const nested = st.metadata.toolCalls.map((tc) => {
              const tn = (tc && tc.tool) || "call";
              const ts2 = (tc && tc.status) || "";
              const ti = tc && tc.input ? " " + oneLine(safeJsonStringify(tc.input), 160) : "";
              return "  - " + tn + (ts2 ? " (" + ts2 + ")" : "") + ti;
            });
            lines.push("Nested calls:");
            lines.push(nested.join("\n"));
          }
          const outText = extractToolOutputText(st.content);
          if (outText) {
            lines.push("Output:");
            lines.push(clipText(outText, ARCHIVE_TOOL_OUTPUT_LIMIT));
          }
          if (status === "error" && st.error) {
            const errStr = typeof st.error === "string" ? st.error : safeJsonStringify(st.error, 2);
            lines.push("Error:");
            lines.push(clipText(errStr, ARCHIVE_TOOL_OUTPUT_LIMIT));
          }
          lines.push("[/Tool]");
          lines.push("");
        }
      }

      if (msg.snapshot && Array.isArray(msg.snapshot.files) && msg.snapshot.files.length) {
        lines.push("[Snapshot files: " + msg.snapshot.files.join(", ") + "]");
      }
      if (msg.error) {
        lines.push("[Assistant error: " + clipText(safeJsonStringify(msg.error), 1024) + "]");
      }
      lines.push("");
    } else if (msg.type === "compaction") {
      lines.push(subSep);
      lines.push(
        "#" + idx + " COMPACTION (" +
        [msg.reason, msg.status].filter(Boolean).join(", ") +
        ")" +
        (headerMeta ? " [" + headerMeta + "]" : ""),
      );
      lines.push(subSep);
      if (msg.summary) lines.push(msg.summary);
      lines.push("");
    } else if (msg.type === "shell") {
      const exitStr = msg.exit !== undefined && msg.exit !== null ? ", exit=" + msg.exit : "";
      lines.push(subSep);
      lines.push(
        "#" + idx + " SHELL (" + (msg.status || "done") + exitStr + ")" +
        (headerMeta ? " [" + headerMeta + "]" : ""),
      );
      lines.push(subSep);
      lines.push("$ " + (msg.command || ""));
      if (msg.output && msg.output.output) {
        lines.push(clipText(msg.output.output, ARCHIVE_SHELL_OUTPUT_LIMIT));
      }
      lines.push("");
    } else if (msg.type === "skill") {
      lines.push(subSep);
      lines.push(
        "#" + idx + " SKILL: " + (msg.name || msg.skill || "") +
        (headerMeta ? " [" + headerMeta + "]" : ""),
      );
      lines.push(subSep);
      if (msg.text) lines.push(msg.text);
      lines.push("");
    } else if (msg.type === "system" || msg.type === "synthetic") {
      lines.push(subSep);
      lines.push(
        "#" + idx + " " + msg.type.toUpperCase() +
        (msg.description ? " (" + msg.description + ")" : "") +
        (headerMeta ? " [" + headerMeta + "]" : ""),
      );
      lines.push(subSep);
      if (msg.text) lines.push(msg.text);
      lines.push("");
    } else {
      lines.push(
        "#" + idx + " EVENT (" + (msg.type || "unknown") + ")" +
        (headerMeta ? " [" + headerMeta + "]" : "") +
        ": " + oneLine(safeJsonStringify(msg), 300),
      );
      lines.push("");
    }
  }

  return lines.join("\n") + "\n";
}

async function generateSummaryOneShot(client, server, sid, signal, promptText) {
  const prompt = promptText || TEMPLATE;
  try {
    if (client && client.session && typeof client.session.generate === "function") {
      const res = await client.session.generate(
        { sessionID: sid, prompt },
        { signal },
      );
      const text = (res && (res.text || (res.data && res.data.text))) || "";
      if (text) return text;
    }
  } catch (e) {
    if (signal && signal.aborted) throw e;
    if (!server || !server.url) throw e;
  }
  const res = await serverFetchJson(
    server,
    "POST",
    "/api/session/" + encodeURIComponent(sid) + "/generate",
    { prompt },
    signal,
  );
  const text = (res && ((res.data && res.data.text) || res.text)) || "";
  if (!text) throw new Error("Summary generation returned empty text");
  return text;
}

async function readLastAssistantText(server, sid) {
  try {
    const res = await serverFetchJson(
      server,
      "GET",
      "/api/session/" + encodeURIComponent(sid) + "/message",
      undefined,
      undefined,
    );
    const list = (res && (Array.isArray(res.data) ? res.data : Array.isArray(res) ? res : [])) || [];
    for (let i = list.length - 1; i >= 0; i--) {
      const msg = list[i];
      if (!msg || (msg.type && msg.type !== "assistant" && msg.role !== "assistant")) continue;
      if (typeof msg.text === "string" && msg.text.trim()) return msg.text;
      if (Array.isArray(msg.parts)) {
        const joined = msg.parts
          .filter((p) => p && p.type === "text" && typeof p.text === "string")
          .map((p) => p.text)
          .join("");
        if (joined.trim()) return joined;
      }
    }
  } catch (_e) {}
  return "";
}

function cleanupForkInBackground(server, forkId, shouldInterrupt) {
  if (!server || !server.url || !forkId) return;
  void (async () => {
    if (shouldInterrupt) {
      await serverFetchJson(
        server,
        "POST",
        "/api/session/" + encodeURIComponent(forkId) + "/interrupt",
        {},
        undefined,
      ).catch(() => {});
    }
    await serverFetchJson(
      server,
      "DELETE",
      "/api/session/" + encodeURIComponent(forkId),
      undefined,
      undefined,
    ).catch(() => {});
  })();
}

/* Streams summary tokens in real time using a temporary archived fork + SSE
 * `/api/event`, falling back to one-shot `session.generate` if forking is not
 * available (e.g., an empty session).
 */
async function streamSummary(opts) {
  const { client, server, sid, signal, onReasoning, onDelta } = opts;

  if (!server || !server.url) {
    const text = await generateSummaryOneShot(client, server, sid, signal, TEMPLATE);
    if (onDelta) onDelta(text, text);
    return text;
  }

  let promptText = TEMPLATE;
  try {
    const transcript = await fetchSessionTranscript(server, sid, signal);
    const toolLog = buildToolCallAppendix(transcript.messages);
    promptText = buildHandoffPrompt(toolLog);
  } catch (e) {
    if (signal && signal.aborted) throw e;
  }

  let forkId = null;
  let running = false;

  try {
    const forked = await serverFetchJson(
      server,
      "POST",
      "/api/session/" + encodeURIComponent(sid) + "/fork",
      {},
      signal,
    );
    forkId = forked && ((forked.data && forked.data.id) || forked.id);
    if (!forkId) throw new Error("Fork did not return a session ID");
  } catch (e) {
    if (signal && signal.aborted) throw e;
    // Empty session or fork unsupported: seamlessly fall back to one-shot generate.
    const text = await generateSummaryOneShot(client, server, sid, signal, promptText);
    if (onDelta) onDelta(text, text);
    return text;
  }

  const sseAbort = new AbortController();
  const onOuterAbort = () => sseAbort.abort();
  if (signal) {
    if (signal.aborted) {
      cleanupForkInBackground(server, forkId, false);
      throw new DOMException("Aborted", "AbortError");
    }
    signal.addEventListener("abort", onOuterAbort, { once: true });
  }

  try {
    // Archive immediately so the temporary fork stays hidden from active lists,
    // and deny tool calls so the summary stays strictly text-only.
    await serverFetchJson(
      server,
      "PATCH",
      "/api/session/" + encodeURIComponent(forkId),
      {
        archived: true,
        title: "[Handoff draft]",
        permissions: [{ action: "*", resource: "*", effect: "deny" }],
      },
      signal,
    ).catch(() =>
      serverFetchJson(
        server,
        "PATCH",
        "/api/session/" + encodeURIComponent(forkId),
        { archived: true, title: "[Handoff draft]" },
        signal,
      ).catch(() => {}),
    );

    if (signal && signal.aborted) throw new DOMException("Aborted", "AbortError");

    const eventUrl = serverUrl(
      server,
      "/api/event" +
        "?types=session.text.delta" +
        "&types=session.reasoning.delta" +
        "&types=session.execution.succeeded" +
        "&types=session.execution.failed" +
        "&types=session.execution.interrupted",
    );

    const sseRes = await fetch(eventUrl, {
      method: "GET",
      headers: serverHeaders(server, { accept: "text/event-stream" }),
      signal: sseAbort.signal,
    });
    if (!sseRes.ok || !sseRes.body) {
      throw new Error("Event stream HTTP " + sseRes.status);
    }

    let fullText = "";
    let connectedResolve;
    const connectedPromise = new Promise((resolve) => {
      connectedResolve = resolve;
    });
    const connectTimer = setTimeout(() => connectedResolve(), 450);

    let doneResolve;
    let doneReject;
    const donePromise = new Promise((resolve, reject) => {
      doneResolve = resolve;
      doneReject = reject;
    });

    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();

    const readLoop = (async () => {
      let buf = "";
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          buf = buf.replace(/\r\n/g, "\n");
          let sep;
          while ((sep = buf.indexOf("\n\n")) >= 0) {
            const raw = buf.slice(0, sep);
            buf = buf.slice(sep + 2);
            const dataLines = raw
              .split("\n")
              .filter((line) => line.startsWith("data:"))
              .map((line) => line.slice(5).trim());
            if (!dataLines.length) continue;
            let evt;
            try {
              evt = JSON.parse(dataLines.join("\n"));
            } catch (_parseErr) {
              continue;
            }
            if (evt.type === "server.connected") {
              connectedResolve();
              continue;
            }
            if (!evt.data || evt.data.sessionID !== forkId) continue;

            if (evt.type === "session.reasoning.delta") {
              if (onReasoning) onReasoning();
            } else if (evt.type === "session.text.delta") {
              const delta = evt.data.delta || "";
              if (delta) {
                fullText += delta;
                if (onDelta) onDelta(delta, fullText);
              }
            } else if (evt.type === "session.execution.succeeded") {
              running = false;
              doneResolve("succeeded");
              sseAbort.abort();
              return;
            } else if (evt.type === "session.execution.interrupted") {
              running = false;
              doneResolve("interrupted");
              sseAbort.abort();
              return;
            } else if (evt.type === "session.execution.failed") {
              running = false;
              const errMsg =
                (evt.data && (evt.data.error || evt.data.message)) ||
                "Summary generation failed";
              doneReject(new Error(errorMessage(errMsg)));
              sseAbort.abort();
              return;
            }
          }
        }
        doneResolve("eof");
      } catch (err) {
        if (sseAbort.signal.aborted) {
          doneResolve("aborted");
        } else {
          doneReject(err);
        }
      } finally {
        clearTimeout(connectTimer);
        connectedResolve();
        try {
          reader.releaseLock();
        } catch (_e) {}
      }
    })();

    await connectedPromise;
    if (signal && signal.aborted) throw new DOMException("Aborted", "AbortError");

    running = true;
    await serverFetchJson(
      server,
      "POST",
      "/api/session/" + encodeURIComponent(forkId) + "/prompt",
      { text: promptText },
      signal,
    );

    const outcome = await donePromise;
    await readLoop.catch(() => {});

    if (signal && signal.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }

    if (!fullText.trim() && outcome === "succeeded") {
      fullText = await readLastAssistantText(server, forkId);
      if (fullText && onDelta) onDelta(fullText, fullText);
    }

    if (!fullText.trim()) {
      throw new Error("Summary generation returned empty text");
    }

    return fullText;
  } finally {
    if (signal) signal.removeEventListener("abort", onOuterAbort);
    sseAbort.abort();
    cleanupForkInBackground(server, forkId, running || Boolean(signal && signal.aborted));
  }
}

async function createFreshSession(client, server, dir, title, signal) {
  const payload = { title };
  if (dir) payload.location = { directory: dir };
  try {
    if (client && client.session && typeof client.session.create === "function") {
      const created = await client.session.create(payload, { signal });
      const id = created && (created.id || (created.data && created.data.id));
      if (id) return id;
    }
  } catch (e) {
    if (signal && signal.aborted) throw e;
    if (!server || !server.url) throw e;
  }
  const res = await serverFetchJson(server, "POST", "/api/session", payload, signal);
  const id = res && ((res.data && res.data.id) || res.id);
  if (!id) throw new Error("Failed to create new session");
  return id;
}

async function sendPrompt(client, server, sid, text, signal) {
  try {
    if (client && client.session && typeof client.session.prompt === "function") {
      await client.session.prompt({ sessionID: sid, text }, { signal });
      return;
    }
  } catch (e) {
    if (signal && signal.aborted) throw e;
    if (!server || !server.url) throw e;
  }
  await serverFetchJson(
    server,
    "POST",
    "/api/session/" + encodeURIComponent(sid) + "/prompt",
    { text },
    signal,
  );
}

/* Native OpenCode modal: live-streams Markdown summary, then opens for editing
 * before saving & continuing in a fresh clean-context session.
 */
function openHandoffModal(ctx, fsIpc, session, onClosed) {
  const sid = session.id;
  const server = session.server;
  const client = (server && server.client) || ctx.client;
  const info =
    server &&
    server.data &&
    server.data.session &&
    typeof server.data.session.get === "function"
      ? server.data.session.get(sid)
      : undefined;
  const dir =
    (session.location && session.location.directory) ||
    session.directory ||
    (info && info.location && info.location.directory) ||
    "";
  const sourceTitle = (info && info.title) || "";

  ctx.dialogs.open((dialogHandle) => {
    const [phase, setPhase] = createSignal("starting"); // starting | thinking | streaming | ready | stopped | error | sending
    const [mode, setMode] = createSignal("preview"); // preview | edit
    const [draft, setDraft] = createSignal("");
    const [errorText, setErrorText] = createSignal("");
    const [elapsedMs, setElapsedMs] = createSignal(0);
    const [copied, setCopied] = createSignal(false);

    let runSeq = 0;
    let activeAbort = null;
    let stoppedByUser = false;
    let timer = null;
    let copyTimer = null;
    let userScrolledUp = false;
    let disposed = false;

    const isGenerating = () => {
      const p = phase();
      return p === "starting" || p === "thinking" || p === "streaming";
    };
    const isSending = () => phase() === "sending";
    const canContinue = () => {
      const p = phase();
      return (p === "ready" || p === "stopped" || p === "error") && draft().trim().length > 0;
    };

    function stopClock() {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    }

    function abortGeneration() {
      if (activeAbort) {
        try {
          activeAbort.abort();
        } catch (_e) {}
        activeAbort = null;
      }
      stopClock();
    }

    // Build DOM elements for the modal body once and drive them reactively.
    const bodyEl = document.createElement("div");
    bodyEl.className = "oc-handoff-body";

    // --- Toolbar ---
    const toolbarEl = document.createElement("div");
    toolbarEl.className = "oc-handoff-toolbar";

    const statusGroupEl = document.createElement("div");
    statusGroupEl.className = "oc-handoff-status-group";

    const badgeEl = document.createElement("span");
    badgeEl.className = "oc-handoff-badge";
    const dotEl = document.createElement("span");
    dotEl.className = "oc-handoff-dot";
    const badgeLabelEl = document.createElement("span");
    badgeEl.appendChild(dotEl);
    badgeEl.appendChild(badgeLabelEl);

    const metaEl = document.createElement("span");
    metaEl.className = "oc-handoff-meta";

    statusGroupEl.appendChild(badgeEl);
    statusGroupEl.appendChild(metaEl);

    const controlsEl = document.createElement("div");
    controlsEl.className = "oc-handoff-controls";

    const segEl = document.createElement("div");
    segEl.className = "oc-handoff-segmented";
    segEl.setAttribute("role", "tablist");

    const previewBtn = document.createElement("button");
    previewBtn.type = "button";
    previewBtn.className = "oc-handoff-seg-btn";
    previewBtn.textContent = ctx.t("modal.preview");
    previewBtn.addEventListener("click", () => setMode("preview"));

    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "oc-handoff-seg-btn";
    editBtn.textContent = ctx.t("modal.edit");
    editBtn.addEventListener("click", () => {
      setMode("edit");
      queueMicrotask(() => textareaEl.focus());
    });

    segEl.appendChild(previewBtn);
    segEl.appendChild(editBtn);

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "oc-handoff-copy-btn";
    copyBtn.addEventListener("click", () => {
      const text = draft().trim();
      if (!text || !ctx.system || typeof ctx.system.copy !== "function") return;
      void ctx.system.copy(text).then(
        () => {
          setCopied(true);
          if (copyTimer) clearTimeout(copyTimer);
          copyTimer = setTimeout(() => setCopied(false), 1600);
        },
        () => {},
      );
    });

    controlsEl.appendChild(segEl);
    controlsEl.appendChild(copyBtn);

    toolbarEl.appendChild(statusGroupEl);
    toolbarEl.appendChild(controlsEl);
    bodyEl.appendChild(toolbarEl);

    // --- Error banner ---
    const errorBannerEl = document.createElement("div");
    errorBannerEl.className = "oc-handoff-error";
    errorBannerEl.setAttribute("role", "alert");
    errorBannerEl.style.display = "none";
    bodyEl.appendChild(errorBannerEl);

    // --- Main Surface (Preview / Editor) ---
    const surfaceEl = document.createElement("div");
    surfaceEl.className = "oc-handoff-surface";

    // Preview pane (live Markdown via native `ctx.ui.Markdown`)
    const previewScrollEl = document.createElement("div");
    previewScrollEl.className = "oc-handoff-preview";
    previewScrollEl.addEventListener("scroll", () => {
      const gap = previewScrollEl.scrollHeight - previewScrollEl.scrollTop - previewScrollEl.clientHeight;
      userScrolledUp = gap > 40;
    });

    // Mount reactive preview content (skeleton before first token, Markdown once streaming)
    insert(previewScrollEl, () =>
      createComponent(Show, {
        get when() {
          return draft().length > 0;
        },
        get fallback() {
          const skel = document.createElement("div");
          skel.className = "oc-handoff-skeleton";

          const head = document.createElement("div");
          head.className = "oc-handoff-skeleton-head";
          insert(head, () =>
            createComponent(ctx.ui.Loader, { size: "small" }),
          );
          const headText = document.createElement("span");
          createEffect(() => {
            const p = phase();
            headText.textContent =
              p === "thinking"
                ? ctx.t("modal.skeleton.thinking")
                : p === "error"
                  ? ctx.t("modal.skeleton.empty")
                  : ctx.t("modal.skeleton.starting");
          });
          head.appendChild(headText);
          skel.appendChild(head);

          const lines = document.createElement("div");
          lines.className = "oc-handoff-skeleton-lines";
          const widths = [
            { cls: "heading", w: "22%" },
            { cls: "", w: "92%" },
            { cls: "", w: "78%" },
            { cls: "heading", w: "34%" },
            { cls: "", w: "88%" },
            { cls: "", w: "84%" },
            { cls: "", w: "61%" },
            { cls: "heading", w: "26%" },
            { cls: "", w: "74%" },
          ];
          for (const spec of widths) {
            const bar = document.createElement("div");
            bar.className = "oc-handoff-skeleton-bar" + (spec.cls ? " " + spec.cls : "");
            bar.style.width = spec.w;
            lines.appendChild(bar);
          }
          skel.appendChild(lines);
          return skel;
        },
        children: () => {
          const wrap = document.createElement("div");
          insert(wrap, () =>
            createComponent(ctx.ui.Markdown, {
              get text() {
                return draft();
              },
            }),
          );
          insert(wrap, () =>
            createComponent(Show, {
              get when() {
                return isGenerating();
              },
              children: () => {
                const pill = document.createElement("div");
                pill.className = "oc-handoff-preview-cursor";
                const caret = document.createElement("span");
                caret.className = "oc-handoff-caret";
                const lbl = document.createElement("span");
                lbl.textContent = ctx.t("modal.streaming.live");
                pill.appendChild(caret);
                pill.appendChild(lbl);
                return pill;
              },
            }),
          );
          return wrap;
        },
      }),
    );

    // Editor pane (<textarea>)
    const textareaEl = document.createElement("textarea");
    textareaEl.className = "oc-handoff-editor";
    textareaEl.spellcheck = true;
    textareaEl.placeholder = ctx.t("modal.placeholder");
    textareaEl.setAttribute("aria-label", ctx.t("modal.title"));
    textareaEl.addEventListener("input", () => {
      setDraft(textareaEl.value);
    });
    textareaEl.addEventListener("keydown", (ev) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key === "Enter") {
        ev.preventDefault();
        if (canContinue() && !isSending()) void handleContinue();
      }
    });

    surfaceEl.appendChild(previewScrollEl);
    surfaceEl.appendChild(textareaEl);
    bodyEl.appendChild(surfaceEl);

    // Reactive DOM bindings
    createEffect(() => {
      const p = phase();
      const tone =
        p === "starting" || p === "thinking" || p === "streaming" || p === "sending"
          ? "streaming"
          : p === "ready"
            ? "ready"
            : p === "stopped"
              ? "warning"
              : "error";
      badgeEl.setAttribute("data-tone", tone);
      badgeLabelEl.textContent =
        p === "starting"
          ? ctx.t("status.starting")
          : p === "thinking"
            ? ctx.t("status.thinking")
            : p === "streaming"
              ? ctx.t("status.streaming")
              : p === "ready"
                ? ctx.t("status.ready")
                : p === "stopped"
                  ? ctx.t("status.stopped")
                  : p === "sending"
                    ? ctx.t("status.sending")
                    : ctx.t("status.error");
    });

    createEffect(() => {
      const parts = [];
      const counts = formatCounts(draft());
      if (counts) parts.push(counts);
      if (elapsedMs() > 0) parts.push(formatDuration(elapsedMs()));
      metaEl.textContent = parts.join(" · ");
    });

    createEffect(() => {
      const m = mode();
      const gen = isGenerating();
      const send = isSending();
      previewBtn.setAttribute("data-active", m === "preview" ? "true" : "false");
      editBtn.setAttribute("data-active", m === "edit" ? "true" : "false");
      editBtn.disabled = gen || send;
      previewBtn.disabled = send;

      previewScrollEl.style.display = m === "preview" ? "block" : "none";
      textareaEl.style.display = m === "edit" ? "block" : "none";
      textareaEl.disabled = send;
    });

    createEffect(() => {
      copyBtn.textContent = copied() ? ctx.t("modal.copied") : ctx.t("modal.copy");
      copyBtn.disabled = !draft().trim();
    });

    createEffect(() => {
      const err = errorText();
      errorBannerEl.style.display = err ? "flex" : "none";
      errorBannerEl.textContent = err;
    });

    createEffect(() => {
      const text = draft();
      if (textareaEl.value !== text) textareaEl.value = text;
      if (mode() === "preview" && !userScrolledUp) {
        requestAnimationFrame(() => {
          previewScrollEl.scrollTop = previewScrollEl.scrollHeight;
        });
      }
    });

    // --- Streaming lifecycle ---
    function startGeneration() {
      abortGeneration();
      const mySeq = ++runSeq;
      const controller = new AbortController();
      activeAbort = controller;
      stoppedByUser = false;
      userScrolledUp = false;

      setDraft("");
      setErrorText("");
      setMode("preview");
      setPhase("starting");

      const startedAt = Date.now();
      setElapsedMs(0);
      timer = setInterval(() => {
        setElapsedMs(Date.now() - startedAt);
      }, 100);

      const combinedSignal =
        typeof AbortSignal !== "undefined" && typeof AbortSignal.any === "function"
          ? AbortSignal.any([ctx.signal, controller.signal])
          : controller.signal;

      void streamSummary({
        client,
        server,
        sid,
        signal: combinedSignal,
        onReasoning: () => {
          if (disposed || mySeq !== runSeq) return;
          if (phase() === "starting") setPhase("thinking");
        },
        onDelta: (_delta, full) => {
          if (disposed || mySeq !== runSeq) return;
          if (phase() !== "streaming") setPhase("streaming");
          setDraft(full);
        },
      }).then(
        (finalText) => {
          if (disposed || mySeq !== runSeq) return;
          stopClock();
          setElapsedMs(Date.now() - startedAt);
          activeAbort = null;
          setDraft(finalText.trim());
          setPhase("ready");
          setMode("edit");
          queueMicrotask(() => {
            if (!disposed) {
              textareaEl.focus();
              textareaEl.setSelectionRange(0, 0);
              textareaEl.scrollTop = 0;
            }
          });
        },
        (err) => {
          if (disposed || mySeq !== runSeq) return;
          stopClock();
          setElapsedMs(Date.now() - startedAt);
          activeAbort = null;

          if (stoppedByUser) {
            if (draft().trim()) {
              setPhase("stopped");
              setMode("edit");
              queueMicrotask(() => {
                if (!disposed) textareaEl.focus();
              });
            } else {
              setPhase("error");
              setErrorText(ctx.t("modal.error.stoppedEmpty"));
            }
            return;
          }

          if (ctx.signal.aborted || isAbortError(err)) return;

          setPhase("error");
          setErrorText(errorMessage(err));
          if (draft().trim()) setMode("edit");
        },
      );
    }

    function handleStop() {
      if (!isGenerating()) return;
      stoppedByUser = true;
      abortGeneration();
    }

    async function handleContinue() {
      const edited = draft().trim();
      if (!edited || isSending()) return;
      setPhase("sending");
      setErrorText("");

      try {
        const ts = utcTimestamp(new Date());

        // Best-effort full plain-text archive (messages + compacted history + tool calls).
        // Written first so the handoff file can link directly to it; non-fatal on error.
        let archivePath = "";
        if (server && server.url) {
          try {
            const transcript = await fetchSessionTranscript(server, sid, ctx.signal);
            if (ctx.signal.aborted) return;
            const archiveText = renderPlainTextArchive(transcript, { sid, dir, ts });
            const safeSid = String(sid || "session").replace(/[^a-zA-Z0-9_-]/g, "");
            const archiveFilename = ts + "-" + safeSid + ".txt";
            const writtenArchive = await fsIpc.writeArchive(
              { directory: dir, filename: archiveFilename, content: archiveText },
              { signal: ctx.signal },
            );
            archivePath = (writtenArchive && writtenArchive.path) || "";
          } catch (e) {
            if (ctx.signal.aborted) return;
          }
        }
        if (ctx.signal.aborted) return;

        const filename = ts + "-handoff.md";
        const body =
          "# Handoff — " + ts + "\n\n" +
          "Source session: `" + sid + "`\n" +
          (dir ? "Directory: `" + dir + "`\n" : "") +
          (archivePath ? "Archive: `" + archivePath + "`\n" : "") +
          "\n" + edited + "\n";

        let savedPath = "";
        try {
          const written = await fsIpc.write(
            { directory: dir, filename, content: body },
            { signal: ctx.signal },
          );
          savedPath = (written && written.path) || "";
        } catch (e) {
          if (ctx.signal.aborted) return;
          throw new Error("Could not write handoff file: " + errorMessage(e));
        }
        if (ctx.signal.aborted) return;

        const newTitle = deriveSessionTitle(sourceTitle, ts);
        const newSid = await createFreshSession(
          client,
          server,
          dir,
          newTitle,
          ctx.signal,
        );
        if (ctx.signal.aborted) return;

        if (ctx.tabs && typeof ctx.tabs.open === "function" && server && server.id) {
          ctx.tabs.open({ server: server.id, id: newSid }, { focus: true });
        }

        const promptText =
          "Continue from this handoff (saved at `" + savedPath + "`):\n\n" + body;
        await sendPrompt(client, server, newSid, promptText, ctx.signal);
        if (ctx.signal.aborted) return;

        dialogHandle.close();

        ctx.toast.show({
          variant: "success",
          title: ctx.t("toast.title"),
          description: archivePath
            ? "Saved " + savedPath + " (+ full archive)"
            : "Saved " + savedPath,
          duration: 6000,
        });
      } catch (e) {
        if (ctx.signal.aborted || disposed) return;
        const msg = errorMessage(e);
        setPhase("ready");
        setErrorText(msg);
        ctx.toast.show({
          variant: "error",
          title: ctx.t("toast.error"),
          description: msg,
          duration: 7000,
        });
      }
    }

    onCleanup(() => {
      disposed = true;
      abortGeneration();
      if (copyTimer) clearTimeout(copyTimer);
      if (onClosed) onClosed();
    });

    // Kick off real-time streaming immediately as the modal mounts.
    startGeneration();

    // --- Footer ---
    const footerEl = document.createElement("div");
    footerEl.className = "oc-handoff-footer";

    const footerLeftEl = document.createElement("div");
    footerLeftEl.className = "oc-handoff-footer-left";

    insert(footerLeftEl, () =>
      createComponent(Show, {
        get when() {
          return isGenerating();
        },
        get fallback() {
          return createComponent(ctx.ui.Button, {
            variant: "ghost",
            get disabled() {
              return isSending();
            },
            onClick: () => startGeneration(),
            get children() {
              return ctx.t("modal.regenerate");
            },
          });
        },
        children: () =>
          createComponent(ctx.ui.Button, {
            variant: "ghost",
            onClick: () => handleStop(),
            get children() {
              return ctx.t("modal.stop");
            },
          }),
      }),
    );

    const hintEl = document.createElement("span");
    hintEl.className = "oc-handoff-hint";
    const isMac =
      ctx.desktop && ctx.desktop.os === "macos";
    hintEl.textContent = isMac ? "⌘↵ to continue" : "Ctrl+Enter to continue";
    createEffect(() => {
      hintEl.style.display = canContinue() && !isSending() ? "inline" : "none";
    });
    footerLeftEl.appendChild(hintEl);

    const footerRightEl = document.createElement("div");
    footerRightEl.className = "oc-handoff-footer-right";

    insert(footerRightEl, () =>
      createComponent(ctx.ui.Button, {
        variant: "neutral",
        get disabled() {
          return isSending();
        },
        onClick: () => dialogHandle.close(),
        get children() {
          return ctx.t("modal.cancel");
        },
      }),
    );

    insert(footerRightEl, () =>
      createComponent(ctx.ui.Button, {
        variant: "contrast",
        get busy() {
          return isSending();
        },
        get disabled() {
          return !canContinue() || isSending();
        },
        onClick: () => {
          void handleContinue();
        },
        get children() {
          return isSending() ? ctx.t("modal.continuing") : ctx.t("modal.continue");
        },
      }),
    );

    footerEl.appendChild(footerLeftEl);
    footerEl.appendChild(footerRightEl);

    return createComponent(ctx.ui.Dialog, {
      size: "x-large",
      closable: true,
      get title() {
        return ctx.t("modal.title");
      },
      get description() {
        if (isGenerating()) return ctx.t("modal.desc.streaming");
        if (isSending()) return ctx.t("modal.desc.sending");
        return dir
          ? ctx.t("modal.desc.readyDir", { dir })
          : ctx.t("modal.desc.ready");
      },
      footer: footerEl,
      children: bodyEl,
    });
  });
}

exports.default = Plugin.define({
  os: ["linux", "macos", "windows"],
  icons: { handoff: HANDOFF_SVG },
  i18n: {
    en: {
      "cmd.handoff": "Handoff — summarize into a fresh chat",
      "pill.label": "Handoff",
      "pill.busy": "Handoff…",
      "pill.title":
        "Summarize this chat in a review modal, save to .opencode/handoffs/, and continue in a fresh session",
      "toast.title": "Handoff",
      "toast.error": "Handoff failed",
      "modal.title": "Handoff Summary",
      "modal.desc.streaming":
        "Generating summary from this conversation in real time…",
      "modal.desc.ready":
        "Review and edit the handoff summary before continuing in a fresh session.",
      "modal.desc.readyDir":
        "Review and edit before continuing in a fresh session · {{dir}}/.opencode/handoffs/",
      "modal.desc.sending":
        "Saving handoff & archive and opening fresh session…",
      "modal.preview": "Preview",
      "modal.edit": "Edit",
      "modal.copy": "Copy",
      "modal.copied": "Copied",
      "modal.stop": "Stop",
      "modal.regenerate": "Regenerate",
      "modal.cancel": "Cancel",
      "modal.continue": "Continue",
      "modal.continuing": "Continuing…",
      "modal.placeholder": "Handoff summary markdown…",
      "modal.streaming.live": "Streaming summary…",
      "modal.skeleton.starting": "Preparing handoff summary…",
      "modal.skeleton.thinking": "Thinking through conversation…",
      "modal.skeleton.empty": "No summary generated yet. Click Regenerate to try again.",
      "modal.error.stoppedEmpty":
        "Generation stopped before any text arrived. Click Regenerate to try again.",
      "status.starting": "Starting…",
      "status.thinking": "Thinking…",
      "status.streaming": "Streaming",
      "status.ready": "Ready to edit",
      "status.stopped": "Stopped — editable",
      "status.sending": "Continuing…",
      "status.error": "Error",
    },
  },

  main(ctx) {
    const fs = require("node:fs");
    const os = require("node:os");
    const path = require("node:path");

    ctx.provide(HandoffFs, {
      write: ({ directory, filename, content }) => {
        const base = (directory && directory.trim()) || os.homedir();
        const dir = path.join(base, ".opencode", "handoffs");
        fs.mkdirSync(dir, { recursive: true });
        const abs = path.join(dir, path.basename(filename));
        fs.writeFileSync(abs, content, "utf8");
        ctx.log.write("info", "opencode-handoff: wrote handoff", { path: abs });
        return { path: abs };
      },
      writeArchive: ({ directory, filename, content }) => {
        const base = (directory && directory.trim()) || os.homedir();
        const dir = path.join(base, ".opencode", "archives");
        fs.mkdirSync(dir, { recursive: true });
        const abs = path.join(dir, path.basename(filename));
        fs.writeFileSync(abs, content, "utf8");
        ctx.log.write("info", "opencode-handoff: wrote archive", { path: abs });
        return { path: abs };
      },
    });

    ctx.log.write("info", "opencode-handoff: main ready");
  },

  setup(ctx) {
    const fsIpc = ctx.main(HandoffFs);
    const [open, setOpen] = createSignal(false);

    ctx.add(Style, MODAL_CSS);

    const trigger = (session) => {
      if (open()) return;
      const s = session || (ctx.sessions && ctx.sessions.current());
      if (!s || !s.id) {
        ctx.toast.show({
          variant: "error",
          title: ctx.t("toast.error"),
          description: "No active session",
          duration: 4000,
        });
        return;
      }
      setOpen(true);
      openHandoffModal(ctx, fsIpc, s, () => setOpen(false));
    };

    ctx.add(Command, () => ({
      id: "handoff",
      title: ctx.t("cmd.handoff"),
      keywords: "handoff summary fresh chat transfer context new session",
      section: "session",
      slash: { name: "handoff" },
      featured: false,
      run: () => trigger(),
    }));

    ctx.add(ComposerPill, {
      id: "handoff",
      order: 10,
      show: (input) => {
        const session = input && input.session;
        if (!session || !session.id) return undefined;
        const isOpen = open();
        return {
          icon: ctx.icons.handoff,
          tone: isOpen ? "warning" : undefined,
          label: isOpen ? ctx.t("pill.busy") : ctx.t("pill.label"),
          title: ctx.t("pill.title"),
          run: () => trigger(session),
        };
      },
    });
  },
});
