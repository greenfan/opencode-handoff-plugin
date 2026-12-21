/**
 * Read a 2.6.6 projected export through an authenticated client-supplied GET.
 * The caller must bind `get` to the same server as source and pass a signal
 * through to the underlying request. This does not lock the source session:
 * another client may change it immediately after the final check.
 */
export async function readSnapshot(source, get, signal) {
  if (typeof source?.sessionID !== "string" || !/^ses_[A-Za-z0-9_-]+$/.test(source.sessionID) ||
      typeof source.directory !== "string" || !source.directory.startsWith("/")) {
    throw new TypeError("A valid session and absolute directory are required")
  }
  if (typeof get !== "function") throw new TypeError("Authenticated GET is required")
  const session = encodeURIComponent(source.sessionID)

  async function quiescent() {
    signal?.throwIfAborted()
    const active = (await get("/api/session/active", { signal }))?.data
    if (!active || typeof active !== "object" || Array.isArray(active)) throw new Error("Invalid active-session response")
    if (Object.hasOwn(active, source.sessionID)) throw new Error("Source session is running")
    const inbox = (await get(`/api/session/${session}/inbox`, { signal }))?.data
    if (!Array.isArray(inbox)) throw new Error("Invalid session inbox response")
    if (inbox.length) throw new Error("Source session has queued input")
  }

  await quiescent()
  signal?.throwIfAborted()
  const transcript = (await get(`/api/experimental/session/${session}/export`, { signal }))?.data
  if (!transcript || !Array.isArray(transcript.messages) || transcript.info?.id !== source.sessionID ||
      transcript.info?.location?.directory !== source.directory) {
    throw new Error("Export does not match the requested session and location")
  }
  await quiescent()
  signal?.throwIfAborted()
  return transcript
}
