/**
 * Read a 2.6.6 projected export through an authenticated client-supplied GET.
 * The caller must bind `get` to the same server as source and pass a signal
 * through to the underlying request. Running and queued sessions are allowed;
 * the capture metadata reports their state around the export. The export omits
 * unsettled messages and queued input, and it does not lock the session.
 */
export async function readSnapshot(source, get, signal) {
  if (typeof source?.sessionID !== "string" || !/^ses_[A-Za-z0-9_-]+$/.test(source.sessionID) ||
      typeof source.directory !== "string" || !source.directory.trim()) {
    throw new TypeError("A valid session and directory are required")
  }
  if (typeof get !== "function") throw new TypeError("Authenticated GET is required")
  const session = encodeURIComponent(source.sessionID)

  async function state() {
    signal?.throwIfAborted()
    const active = (await get("/api/session/active", { signal }))?.data
    if (!active || typeof active !== "object" || Array.isArray(active)) throw new Error("Invalid active-session response")
    const inbox = (await get(`/api/session/${session}/inbox`, { signal }))?.data
    if (!Array.isArray(inbox)) throw new Error("Invalid session inbox response")
    return { running: Object.hasOwn(active, source.sessionID), inbox }
  }

  const before = await state()
  signal?.throwIfAborted()
  const transcript = (await get(`/api/experimental/session/${session}/export`, { signal }))?.data
  if (!transcript || !Array.isArray(transcript.messages) || transcript.info?.id !== source.sessionID ||
      transcript.info?.location?.directory !== source.directory) {
    throw new Error("Export does not match the requested session and location")
  }
  const after = await state()
  signal?.throwIfAborted()
  return { ...transcript, capture: { before, after } }
}
