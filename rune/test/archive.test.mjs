import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, readFileSync, statSync, symlinkSync, chmodSync, rmSync, readdirSync } from "node:fs"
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

test("writes distinct archives and reviewed handoffs using the process umask", (t) => {
  const directory = fixture(t)
  const first = writeArchive(input(directory))
  const second = writeArchive(input(directory))
  assert.notEqual(first.archive, second.archive)
  assert.deepEqual(JSON.parse(readFileSync(path.join(directory, first.archive), "utf8")).transcript, input(directory).transcript)
  assert.equal(readFileSync(path.join(directory, first.handoff), "utf8"), "reviewed\n")
  for (const name of [first.archive, first.handoff]) {
    assert.equal(statSync(path.join(directory, name)).mode & 0o777, 0o666 & ~process.umask())
    assert.equal(statSync(path.dirname(path.join(directory, name))).mode & 0o777, 0o777 & ~process.umask())
  }
})

test("supports a symlinked metadata directory", (t) => {
  const directory = fixture(t)
  const outside = fixture(t)
  symlinkSync(outside, path.join(directory, ".opencode"))
  const result = writeArchive(input(directory))
  assert.equal(readFileSync(path.join(directory, result.handoff), "utf8"), "reviewed\n")
  assert.equal(readdirSync(path.join(outside, "archives")).length, 1)
})

test("supports a symlinked archive directory", (t) => {
  const directory = fixture(t)
  const outside = fixture(t)
  mkdirSync(path.join(directory, ".opencode"), { mode: 0o700 })
  symlinkSync(outside, path.join(directory, ".opencode", "archives"))
  writeArchive(input(directory))
  assert.equal(readdirSync(outside).length, 1)
})

test("supports pre-existing directories readable by other users", (t) => {
  const directory = fixture(t)
  mkdirSync(path.join(directory, ".opencode"), { mode: 0o700 })
  mkdirSync(path.join(directory, ".opencode", "archives"), { mode: 0o700 })
  chmodSync(path.join(directory, ".opencode", "archives"), 0o755)
  const result = writeArchive(input(directory))
  assert.ok(statSync(path.join(directory, result.archive)).isFile())
})

test("accepts drafts larger than the previous limit", (t) => {
  const directory = fixture(t)
  const draft = "x".repeat(1024 * 1024 + 1)
  const result = writeArchive({ ...input(directory), draft })
  assert.equal(readFileSync(path.join(directory, result.handoff), "utf8"), draft + "\n")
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
