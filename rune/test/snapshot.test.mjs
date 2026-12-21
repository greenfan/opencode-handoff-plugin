import { test } from "node:test"
import assert from "node:assert/strict"
import { readSnapshot } from "../src/snapshot.mjs"

const source = { sessionID: "ses_test", directory: "/test" }
const transcript = { info: { id: source.sessionID, location: { directory: source.directory } }, messages: [] }

function getter(overrides = {}) {
  const calls = []
  const get = async (path, options) => {
    calls.push([path, options])
    if (overrides[path]) return overrides[path](calls)
    if (path === "/api/session/active") return { data: {} }
    if (path.endsWith("/inbox")) return { data: [] }
    if (path.endsWith("/export")) return { data: transcript }
    throw new Error("Unexpected path")
  }
  return { calls, get }
}

test("uses the export and records the source state before and after", async () => {
  const { get, calls } = getter()
  const result = await readSnapshot(source, get)
  assert.deepEqual(result, { ...transcript, capture: {
    before: { running: false, inbox: [] },
    after: { running: false, inbox: [] },
  } })
  assert.deepEqual(calls.map(([path]) => path), [
    "/api/session/active",
    "/api/session/ses_test/inbox",
    "/api/experimental/session/ses_test/export",
    "/api/session/active",
    "/api/session/ses_test/inbox",
  ])
})

test("allows running sessions with queued input and records both", async () => {
  const inbox = [{ type: "user", text: "queued" }]
  const { get } = getter({
    "/api/session/active": () => ({ data: { ses_test: {} } }),
    "/api/session/ses_test/inbox": () => ({ data: inbox }),
  })
  const result = await readSnapshot(source, get)
  assert.deepEqual(result.capture.before, { running: true, inbox })
  assert.deepEqual(result.capture.after, { running: true, inbox })
})

test("records a session that starts or queues input during the export", async () => {
  for (const [path, response] of [
    ["/api/session/active", { data: { ses_test: {} } }],
    ["/api/session/ses_test/inbox", { data: [{ type: "user" }] }],
  ]) {
    let checks = 0
    const initial = path.endsWith("/inbox") ? { data: [] } : { data: {} }
    const { get } = getter({ [path]: () => (++checks === 1 ? initial : response) })
    const result = await readSnapshot(source, get)
    if (path.endsWith("/inbox")) assert.deepEqual(result.capture.after.inbox, [{ type: "user" }])
    else assert.equal(result.capture.after.running, true)
  }
})

test("rejects a different session, directory, or malformed result", async () => {
  for (const data of [
    { info: { id: "ses_other", location: { directory: "/test" } }, messages: [] },
    { info: { id: "ses_test", location: { directory: "/other" } }, messages: [] },
    { info: { id: "ses_test", location: { directory: "/test" } } },
  ]) {
    const { get } = getter({ "/api/experimental/session/ses_test/export": () => ({ data }) })
    await assert.rejects(readSnapshot(source, get), /does not match/)
  }
})

test("accepts a server directory in Windows format", async () => {
  const windows = { sessionID: "ses_test", directory: "C:\\project" }
  const { get } = getter({
    "/api/experimental/session/ses_test/export": () => ({
      data: { info: { id: windows.sessionID, location: { directory: windows.directory } }, messages: [] },
    }),
  })
  assert.equal((await readSnapshot(windows, get)).info.location.directory, windows.directory)
})

test("cancellation is passed to requests and prevents later calls", async () => {
  const controller = new AbortController()
  const { calls, get } = getter({
    "/api/session/ses_test/inbox": () => {
      controller.abort()
      return { data: [] }
    },
  })
  await assert.rejects(readSnapshot(source, get, controller.signal), { name: "AbortError" })
  assert.equal(calls.length, 2)
  assert.ok(calls.every(([, options]) => options.signal === controller.signal))
})
