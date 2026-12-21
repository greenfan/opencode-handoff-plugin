import { constants, closeSync, fstatSync, fsyncSync, mkdirSync, openSync, realpathSync, writeFileSync } from "node:fs"
import { randomUUID } from "node:crypto"
import path from "node:path"

// Linux's /proc/self/fd lets us resolve each fixed component relative to an
// already-open directory. O_NOFOLLOW protects the final component each time.
// This does not defend against an adversary with the same OS identity renaming
// a directory after it is opened; the project and its owner must be trusted.
const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW
const fileFlags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW

function openDirectory(parent, name, privateDirectory) {
  const target = `/proc/self/fd/${parent}/${name}`
  try {
    mkdirSync(target, { mode: 0o700 })
  } catch (error) {
    if (error.code !== "EEXIST") throw error
  }
  const fd = openSync(target, directoryFlags)
  try {
    const stat = fstatSync(fd)
    if (stat.uid !== process.getuid()) throw new Error(`Unsafe owner on ${name}`)
    const forbidden = privateDirectory ? 0o077 : 0o022
    if (stat.mode & forbidden) throw new Error(`Unsafe permissions on ${name}`)
    return fd
  } catch (error) {
    closeSync(fd)
    throw error
  }
}

function writeNew(directory, name, content) {
  const fd = openSync(`/proc/self/fd/${directory}/${name}`, fileFlags, 0o600)
  try {
    writeFileSync(fd, content, "utf8")
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

/**
 * Persist a supplied full transcript and reviewed draft, or throw.
 * The caller must obtain and verify the full transcript from the server; this
 * function cannot establish its completeness. A failure may leave a partial
 * archive, which must not be treated as success.
 */
export function writeArchive({ directory, sessionID, transcript, draft }) {
  if (process.platform !== "linux" || typeof process.getuid !== "function") {
    throw new Error("Secure archive storage currently requires Linux")
  }
  if (typeof directory !== "string" || !path.isAbsolute(directory)) throw new TypeError("Absolute directory required")
  if (typeof sessionID !== "string" || !/^ses_[A-Za-z0-9_-]+$/.test(sessionID)) throw new TypeError("Invalid session ID")
  if (!transcript || typeof transcript !== "object" || !Array.isArray(transcript.messages) ||
      transcript.info?.id !== sessionID || typeof transcript.info?.location?.directory !== "string") {
    throw new TypeError("Transcript must match the source session and contain messages")
  }
  const rootPath = realpathSync(directory)
  if (realpathSync(transcript.info.location.directory) !== rootPath) throw new Error("Transcript location does not match")
  if (typeof draft !== "string" || !draft.trim()) throw new TypeError("Reviewed draft required")
  if (Buffer.byteLength(draft, "utf8") > 1024 * 1024) throw new Error("Draft is too large")
  const json = JSON.stringify({ sessionID, transcript }, null, 2) + "\n"
  if (Buffer.byteLength(json, "utf8") > 64 * 1024 * 1024) throw new Error("Transcript is too large")

  const name = `${new Date().toISOString().replaceAll(":", "-")}-${randomUUID()}`
  const fds = []
  try {
    const root = openSync(rootPath, directoryFlags)
    fds.push(root)
    const metadata = openDirectory(root, ".opencode", false)
    fds.push(metadata)
    const archives = openDirectory(metadata, "archives", true)
    fds.push(archives)
    const handoffs = openDirectory(metadata, "handoffs", true)
    fds.push(handoffs)
    const archiveName = `${name}.json`
    const handoffName = `${name}.md`
    writeNew(archives, archiveName, json)
    writeNew(handoffs, handoffName, draft + "\n")
    fsyncSync(archives)
    fsyncSync(handoffs)
    return {
      archive: `.opencode/archives/${archiveName}`,
      handoff: `.opencode/handoffs/${handoffName}`,
    }
  } finally {
    for (const fd of fds.reverse()) closeSync(fd)
  }
}
