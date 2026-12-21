import { mkdirSync, realpathSync, writeFileSync } from "node:fs"
import { randomUUID } from "node:crypto"
import path from "node:path"

/**
 * Persist a supplied full transcript and reviewed draft, or throw.
 * The caller must obtain and verify the full transcript from the server; this
 * function cannot establish its completeness. A failure may leave a partial
 * archive, which must not be treated as success.
 */
export function writeArchive({ directory, sessionID, transcript, draft }) {
  if (typeof directory !== "string" || !path.isAbsolute(directory)) throw new TypeError("Absolute directory required")
  if (typeof sessionID !== "string" || !/^ses_[A-Za-z0-9_-]+$/.test(sessionID)) throw new TypeError("Invalid session ID")
  if (!transcript || typeof transcript !== "object" || !Array.isArray(transcript.messages) ||
      transcript.info?.id !== sessionID || typeof transcript.info?.location?.directory !== "string") {
    throw new TypeError("Transcript must match the source session and contain messages")
  }
  const rootPath = realpathSync(directory)
  if (realpathSync(transcript.info.location.directory) !== rootPath) throw new Error("Transcript location does not match")
  if (typeof draft !== "string" || !draft.trim()) throw new TypeError("Reviewed draft required")
  const json = JSON.stringify({ sessionID, transcript }, null, 2) + "\n"

  const name = `${new Date().toISOString().replaceAll(":", "-")}-${randomUUID()}`
  const archive = `.opencode/archives/${name}.json`
  const handoff = `.opencode/handoffs/${name}.md`
  for (const relative of [archive, handoff]) {
    mkdirSync(path.dirname(path.join(rootPath, relative)), { recursive: true })
  }
  writeFileSync(path.join(rootPath, archive), json, { encoding: "utf8", flag: "wx" })
  writeFileSync(path.join(rootPath, handoff), draft + "\n", { encoding: "utf8", flag: "wx" })
  return { archive, handoff }
}
