import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, readFileSync, statSync, symlinkSync, chmodSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { writeArchive } from "../src/archive.mjs"

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), "handoff-archive-test-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

function input(directory) {
  return {
    directory,
    sessionID: "ses_test123",
    transcript: {
      info: { id: "ses_test123", location: { directory } },
      messages: [{ type: "user", text: "test only" }],
    },
    draft: "reviewed",
  }
}

test("writes distinct private archives and reviewed handoffs", (t) => {
  const directory = fixture(t)
  const first = writeArchive(input(directory))
  const second = writeArchive(input(directory))
  assert.notEqual(first.archive, second.archive)
  assert.deepEqual(JSON.parse(readFileSync(path.join(directory, first.archive), "utf8")).transcript, input(directory).transcript)
  assert.equal(readFileSync(path.join(directory, first.handoff), "utf8"), "reviewed\n")
  for (const name of [first.archive, first.handoff]) {
    assert.equal(statSync(path.join(directory, name)).mode & 0o777, 0o600)
    assert.equal(statSync(path.dirname(path.join(directory, name))).mode & 0o777, 0o700)
  }
})

test("rejects a symlinked metadata directory", (t) => {
  const directory = fixture(t)
  const outside = fixture(t)
  symlinkSync(outside, path.join(directory, ".opencode"))
  assert.throws(() => writeArchive(input(directory)))
  assert.throws(() => statSync(path.join(outside, "archives")), { code: "ENOENT" })
})

test("rejects a symlinked archive directory", (t) => {
  const directory = fixture(t)
  const outside = fixture(t)
  mkdirSync(path.join(directory, ".opencode"), { mode: 0o700 })
  symlinkSync(outside, path.join(directory, ".opencode", "archives"))
  assert.throws(() => writeArchive(input(directory)))
  assert.throws(() => statSync(path.join(outside, "handoffs")), { code: "ENOENT" })
})

test("rejects directories readable by other users", (t) => {
  const directory = fixture(t)
  mkdirSync(path.join(directory, ".opencode"), { mode: 0o700 })
  mkdirSync(path.join(directory, ".opencode", "archives"), { mode: 0o700 })
  chmodSync(path.join(directory, ".opencode", "archives"), 0o755)
  assert.throws(() => writeArchive(input(directory)), /Unsafe permissions/)
})

test("rejects invalid inputs before creating files", (t) => {
  const directory = fixture(t)
  assert.throws(() => writeArchive({ ...input(directory), sessionID: "../evil" }), /Invalid session ID/)
  assert.throws(() => writeArchive({ ...input(directory), transcript: {} }), /Transcript/)
  assert.throws(() => writeArchive({ ...input(directory), draft: "  " }), /draft/)
  assert.throws(() => statSync(path.join(directory, ".opencode")), { code: "ENOENT" })
})

test("rejects exports from a different session or project", (t) => {
  const directory = fixture(t)
  const other = fixture(t)
  const data = input(directory)
  data.transcript.info.id = "ses_other"
  assert.throws(() => writeArchive(data), /Transcript/)
  data.transcript.info.id = data.sessionID
  data.transcript.info.location.directory = other
  assert.throws(() => writeArchive(data), /location does not match/)
  assert.throws(() => statSync(path.join(directory, ".opencode")), { code: "ENOENT" })
})
