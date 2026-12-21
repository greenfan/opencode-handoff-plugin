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
  if(apiAuthorization && server.url===location.origin) headers.authorization=apiAuthorization;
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

  promptText += "\n\n" + (opts.guidance || "");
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
    if (opts.model) throw Error("Could not create a draft with the selected model.");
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
    if (opts.model) {
      const url = "/api/session/" + encodeURIComponent(forkId) + "/model";
      await serverFetchJson(server, "POST", url, { model: opts.model }, signal);
    }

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
