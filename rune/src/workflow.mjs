/**
 * Host-independent lifecycle. Adapters are not implemented here.
 *
 * The host must bind its adapters to the same server and project as `source`.
 * In particular, archive() must securely persist both its inputs before it
 * resolves, and generate() must not execute tools. This module does not enforce
 * either guarantee on an adapter's behalf.
 */
export class HandoffWorkflow {
  #adapters
  #source
  #state = "idle"
  #draft = ""
  #transcript
  #controller
  #result

  constructor(source, adapters) {
    for (const key of ["server", "directory", "sessionID"]) {
      if (typeof source?.[key] !== "string" || !source[key].trim()) {
        throw new TypeError(`source.${key} must be a non-empty string`)
      }
    }
    for (const method of ["snapshot", "generate", "archive", "create", "submit"]) {
      if (typeof adapters?.[method] !== "function") {
        throw new TypeError(`adapter ${method} is required`)
      }
    }
    this.#source = Object.freeze({
      server: source.server,
      directory: source.directory,
      sessionID: source.sessionID,
    })
    this.#adapters = adapters
  }

  get state() { return this.#state }
  get draft() { return this.#draft }
  get result() { return this.#result }

  async generate(options = {}) {
    if (this.#state !== "idle") throw new Error("Generation is not available")
    this.#state = "generating"
    const controller = new AbortController()
    this.#controller = controller
    try {
      const transcript = await this.#adapters.snapshot(this.#source, { signal: controller.signal })
      controller.signal.throwIfAborted()
      const draft = await this.#adapters.generate(this.#source, transcript, options, { signal: controller.signal })
      controller.signal.throwIfAborted()
      if (typeof draft !== "string" || !draft.trim()) throw new Error("Generation returned an empty draft")
      this.#transcript = transcript
      this.#draft = draft
      this.#state = "review"
      return draft
    } catch (error) {
      this.#state = "idle"
      throw error
    } finally {
      this.#controller = undefined
    }
  }

  cancelGeneration() {
    if (this.#state !== "generating") return false
    this.#controller.abort()
    return true
  }

  edit(text) {
    if (this.#state !== "review") throw new Error("Draft is not editable")
    if (typeof text !== "string") throw new TypeError("Draft must be text")
    this.#draft = text
  }

  /**
   * Call only after the user explicitly confirms the currently displayed draft.
   * Once creation begins, failures are terminal: its outcome may be uncertain,
   * so retrying automatically could duplicate sessions or submissions.
   */
  async confirm() {
    if (this.#state !== "review") throw new Error("Draft is not ready for confirmation")
    if (!this.#draft.trim()) throw new Error("Draft must not be empty")
    this.#state = "archiving"
    let archive
    try {
      archive = await this.#adapters.archive(this.#source, {
        transcript: this.#transcript,
        draft: this.#draft,
      })
      if (!archive || typeof archive !== "object") throw new Error("Archive was not confirmed")
    } catch (error) {
      this.#state = "review"
      throw error
    }

    this.#result = { archive }
    this.#state = "creating"
    let continuation
    try {
      continuation = await this.#adapters.create(this.#source)
      if (typeof continuation?.sessionID !== "string" || !continuation.sessionID.trim()) {
        throw new Error("Creation did not return a session ID")
      }
      if (continuation.sessionID === this.#source.sessionID) {
        throw new Error("Continuation must not be the source session")
      }
      this.#result = { archive, continuation }
      this.#state = "submitting"
      await this.#adapters.submit(this.#source, continuation, this.#draft)
      this.#state = "completed"
      return this.#result
    } catch (error) {
      this.#state = "uncertain"
      throw error
    }
  }
}
