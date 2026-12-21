# OpenCode Handoff (legacy)

Create an editable summary of a conversation, archive the transcript, and
continue in a new session. This repository preserves the **legacy Electron
desktop plugin** and extracts the handoff-specific parts of a web adapter.
The live installation was not modified.

## Compatibility

| Host | Status |
| --- | --- |
| OpenCode Desktop **2.5.1.C**, Electron | Original desktop plugin's reported target; not independently retested here. The original package describes its target as 2.5.1+. Other versions are unverified. |
| OpenCode **2.4.5** web | The original combined voice/handoff proxy was exercised with this server. The handoff-only extraction in `legacy/web` has **not** been integration-tested and is not a standalone plugin. |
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

## Web extraction

Web support is deferred. `legacy/web/` contains browser-side handoff code extracted from the 2.4.5
deployment and its save-handler logic. It requires a compatible authenticated
reverse proxy, script injection, and service-worker handling. **It is not a
drop-in install or a tested replacement for the live proxy, and is not included
in the desktop package.** See
[`legacy/web/README.md`](legacy/web/README.md).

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

Node.js 18 or newer is needed for the lightweight checks:

```sh
npm test
npm pack --dry-run
```

These checks do not run OpenCode or validate a real model, GUI, or web
session. The existing desktop bundle is preserved in source form; a new Rune
implementation will need a separate port and real-host tests.

## License

MIT; see `LICENSE` and `legacy/LICENSE-desktop` for the original desktop
bundle's notice.
