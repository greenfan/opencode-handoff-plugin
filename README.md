# OpenCode Handoff (legacy)

Create an editable summary of a conversation, archive the transcript, and
continue in a new session. This repository preserves the **legacy Electron
desktop plugin** and a separate web handoff adapter.
The live installation was not modified.

## Compatibility

| Host | Status |
| --- | --- |
| OpenCode Desktop **2.5.1.C**, Electron | Original desktop plugin's reported target; not independently retested here. The original package describes its target as 2.5.1+. Other versions are unverified. |
| OpenCode **2.4.5** web | The original combined voice/handoff proxy was exercised with this server. The standalone adapter in `web/` is derived from it; see its test and deployment limitations. |
| Current Rune-based OpenCode Desktop | **Not supported.** It does not load legacy Electron `.cjs` GUI plugins. A port is future work. |
| OpenCode V1, TUI, other releases | Not tested; no compatibility claimed. |

OpenCode's [GUI plugin guide](https://opencode.ai/docs/build/plugins/gui)
describes the new manifest and APIs. Rune is the newer desktop host; this
plugin itself is JavaScript, not Rust.

## Legacy desktop

Clone this repository and add its **absolute directory path** to the
`plugins` array in the legacy Electron installation's OpenCode config.
Preserve existing entries. For example:

```jsonc
{
  "plugins": ["/absolute/path/to/opencode-handoff-plugin"]
}
```

The package exports `gui-experimental.cjs` as `./gui-experimental`. The
legacy host supplies its GUI, Solid and Effect dependencies. Desktop loading
and end-to-end operation have not been verified in this checkout; do not
assume this works on a newer host.

From an active session, use the Handoff composer button or `/handoff`. Review
the generated draft before continuing. The plugin writes a Markdown handoff
under `.opencode/handoffs/` and a transcript under `.opencode/archives/`,
then creates a session and submits the handoff.

## Web adapter

The separate [`web/`](web/README.md) package provides the Handoff UI through
an HTTP/WebSocket reverse proxy. It is **not** a standard OpenCode GUI plugin,
does not include voice, and is not included in the desktop package. It has not
been deployed or tested end-to-end against a real OpenCode session.
`legacy/web/` preserves the earlier extraction for reference.

### Handoff in action

Open Handoff from the composer, choose how much detail to include, then review
and edit the draft before saving and continuing.

![Handoff button in the OpenCode composer](docs/screenshots/handoff-button.webp)

| Configure the handoff | Review the draft |
| --- | --- |
| ![Handoff options for instructions, model, and comprehensiveness](docs/screenshots/handoff-options.webp) | ![Editable handoff draft with save and continue controls](docs/screenshots/handoff-review.webp) |

These screenshots show the earlier combined web integration. The standalone
adapter in this repository does not include the Voice button.

## Privacy and safety

Archives can contain conversation text, tool inputs/outputs, reasoning, paths,
and secrets. Summaries are model-generated and are not guaranteed to omit
secrets or be accurate. Review them before sending or sharing; exclude
`.opencode/archives/` and `.opencode/handoffs/` from version control.
The desktop plugin uses ordinary filesystem writes and does not explicitly
set private file permissions; check your umask and directory permissions.

The web adapter reuses same-origin API authorization in browser memory and
needs an authenticated save endpoint. Do not expose an unreviewed proxy or
captured credentials. Temporary fork sessions and model calls may be created
when generating a summary.

## Development

Node.js 18 or newer is needed for the lightweight desktop checks:

```sh
npm test
npm pack --dry-run
```

Web adapter tests run separately; see `web/README.md`. These checks do not
validate a real model or OpenCode session. The existing desktop bundle is
preserved in source form. `rune/` contains an unintegrated workflow prototype,
not an installable plugin. See the [Rune port design](docs/rune-port-design.md)
for the current plan and an opt-in isolated V2 session smoke test.

## License

MIT; see `LICENSE` and `legacy/LICENSE-desktop` for the original desktop
bundle's notice.
