import { test } from "node:test"
import assert from "node:assert/strict"
import { HandoffWorkflow } from "../src/workflow.mjs"

const source = { server: "test-server", directory: "/test-project", sessionID: "source" }

function fixture(overrides = {}) {
  const calls = []
  const adapters = {
    snapshot: async (...args) => { calls.push(["snapshot", ...args]); return "transcript" },
    generate: async (...args) => { calls.push(["generate", ...args]); return "draft" },
    archive: async (...args) => { calls.push(["archive", ...args]); return { path: "archive" } },
    create: async (...args) => { calls.push(["create", ...args]); return { sessionID: "new" } },
    submit: async (...args) => { calls.push(["submit", ...args]) },
    ...overrides,
  }
  return { calls, workflow: new HandoffWorkflow(source, adapters) }
}

test("requires a source and every adapter", () => {
  assert.throws(() => new HandoffWorkflow({}, {}), /source.server/)
  assert.throws(() => new HandoffWorkflow(source, {}), /adapter snapshot/)
})

test("requires review; archives edited draft before creating and submitting", async () => {
  const { workflow, calls } = fixture()
  await assert.rejects(workflow.confirm(), /not ready/)
  await workflow.generate()
  assert.equal(workflow.state, "review")
  assert.deepEqual(calls.map((call) => call[0]), ["snapshot", "generate"])
  workflow.edit("reviewed draft")
  await workflow.confirm()
  assert.equal(workflow.state, "completed")
  assert.deepEqual(calls.map((call) => call[0]), ["snapshot", "generate", "archive", "create", "submit"])
  assert.deepEqual(calls[2][2], { transcript: "transcript", draft: "reviewed draft" })
  assert.equal(calls[4][3], "reviewed draft")
  await assert.rejects(workflow.confirm(), /not ready/)
})

test("refuses an empty reviewed draft", async () => {
  const { workflow, calls } = fixture()
  await workflow.generate()
  workflow.edit("   ")
  await assert.rejects(workflow.confirm(), /must not be empty/)
  assert.equal(workflow.state, "review")
  assert.equal(calls.length, 2)
})

test("archive failure leaves the draft editable and never creates a session", async () => {
  const { workflow, calls } = fixture({ archive: async () => { throw new Error("disk full") } })
  await workflow.generate()
  await assert.rejects(workflow.confirm(), /disk full/)
  assert.equal(workflow.state, "review")
  assert.equal(workflow.draft, "draft")
  assert.deepEqual(calls.map((call) => call[0]), ["snapshot", "generate"])
})

test("an unconfirmed archive does not permit session creation", async () => {
  const { workflow, calls } = fixture({ archive: async () => null })
  await workflow.generate()
  await assert.rejects(workflow.confirm(), /Archive was not confirmed/)
  assert.equal(workflow.state, "review")
  assert.equal(calls.some((call) => call[0] === "create"), false)
})

test("generation failure returns to idle without allowing confirmation", async () => {
  const { workflow } = fixture({ generate: async () => { throw new Error("model failed") } })
  await assert.rejects(workflow.generate(), /model failed/)
  assert.equal(workflow.state, "idle")
  await assert.rejects(workflow.confirm(), /not ready/)
})

test("a failed or ambiguous create or submit cannot be retried automatically", async () => {
  for (const failing of ["create", "submit"]) {
    const { workflow } = fixture({ [failing]: async () => { throw new Error("network lost") } })
    await workflow.generate()
    await assert.rejects(workflow.confirm(), /network lost/)
    assert.equal(workflow.state, "uncertain")
    assert.ok(workflow.result.archive)
    if (failing === "submit") assert.equal(workflow.result.continuation.sessionID, "new")
    await assert.rejects(workflow.confirm(), /not ready/)
  }
})

test("never submits back into the source session", async () => {
  const { workflow, calls } = fixture({ create: async () => ({ sessionID: "source" }) })
  await workflow.generate()
  await assert.rejects(workflow.confirm(), /must not be the source/)
  assert.equal(workflow.state, "uncertain")
  assert.equal(calls.some((call) => call[0] === "submit"), false)
})

test("cancellation discards late generation results", async () => {
  let finish
  const { workflow } = fixture({ generate: () => new Promise((resolve) => { finish = resolve }) })
  const pending = workflow.generate()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(workflow.cancelGeneration(), true)
  finish("late result")
  await assert.rejects(pending, { name: "AbortError" })
  assert.equal(workflow.state, "idle")
  assert.equal(workflow.draft, "")
  assert.equal(workflow.cancelGeneration(), false)
})

test("concurrent confirmation cannot create duplicate continuations", async () => {
  let finishArchive
  const { workflow } = fixture({ archive: () => new Promise((resolve) => { finishArchive = resolve }) })
  await workflow.generate()
  const first = workflow.confirm()
  await assert.rejects(workflow.confirm(), /not ready/)
  assert.throws(() => workflow.edit("changed"), /not editable/)
  finishArchive({ path: "archive" })
  await first
  assert.equal(workflow.state, "completed")
})

test("copies and freezes the source binding", async () => {
  const mutableSource = { ...source }
  let captured
  const workflow = new HandoffWorkflow(mutableSource, {
    snapshot: async (value) => { captured = value; return "transcript" },
    generate: async () => "draft",
    archive: async () => ({}),
    create: async () => ({ sessionID: "new" }),
    submit: async () => {},
  })
  mutableSource.sessionID = "other"
  await workflow.generate()
  assert.equal(captured.sessionID, "source")
  assert.equal(Object.isFrozen(captured), true)
})
