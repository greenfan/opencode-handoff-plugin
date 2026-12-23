# OpenCode Handoff

[![CI](https://github.com/greenfan/opencode-handoff-plugin/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/greenfan/opencode-handoff-plugin/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Pick up a long conversation in a fresh session. Handoff drafts a summary you
can edit, saves the transcript in your project, and sends the reviewed draft
to the next session.

## Choose your version

| OpenCode host | Where to start | Status |
| --- | --- | --- |
| **Rune Desktop · 2.6+** | [Prototype](rune/) · [Port design](docs/rune-port-design.md) | In development. No installable Rune plugin yet. |
| **Electron Desktop · 2.5** | [Install the legacy plugin](#legacy-desktop-setup) | Original target: 2.5.1.C. Desktop loading has not been independently verified. |
| **Web · 2.4.5** | [Set up the standalone proxy](web/README.md) | Mock-tested extraction from the earlier web integration. No live end-to-end verification. |

Rune Desktop uses [manifest-based GUI plugins](https://opencode.ai/docs/build/plugins/gui).
The standard web app does not load desktop GUI plugins. The legacy proxy
depends on the older web client.

## Legacy desktop setup

1. Clone the repository: `git clone https://github.com/greenfan/opencode-handoff-plugin.git`
2. Add the **absolute path to the repository root** to your Electron host's
   `plugins` array, keeping any existing entries:

   ```json
   {
     "plugins": ["/absolute/path/to/opencode-handoff-plugin"]
   }
   ```

3. In a session, select **Handoff** in the composer or type `/handoff`.
   Edit the draft, then confirm to save and continue in a new session.

The Electron host supplies the GUI, Solid and Effect dependencies.

### Preview

The earlier web integration shows the same review flow. The standalone
adapter omits the Voice button.

![Handoff in the session composer](docs/screenshots/handoff-button.webp)

| Choose instructions and detail | Edit the draft before sending |
| --- | --- |
| ![Handoff settings](docs/screenshots/handoff-options.webp) ![Editable summary and continuation controls](docs/screenshots/handoff-review.webp) ![Handoff Rune Rust OpenCode 2.6.1 Web App](docs/screenshots/v2.6.png) 

## What gets saved

| Project directory | Contents |
| --- | --- |
| `.opencode/handoffs/` | Reviewed Markdown summaries |
| `.opencode/archives/` | Transcripts that may include reasoning, tool inputs and outputs, paths or secrets |

Keep both directories out of Git. Check file permissions and review drafts
for accuracy and sensitive details before sending. Generation can create a
temporary fork and make model calls. For browser authorization and deployment
requirements, see the [web guide](web/README.md#privacy-and-limitations).

## Development

Use Node.js 22 or 24 and npm. Each package has its own version, lockfile and
test suite. Run only the commands for the package you're changing:

```sh
# Rune prototype
npm --prefix rune ci && npm --prefix rune test

# Legacy Electron plugin
npm ci && npm test

# Legacy web adapter
npm --prefix web ci && npm --prefix web test

# Verify both legacy tarballs (requires tar)
npm run check:packages
```

Version each package independently of the OpenCode release it targets.
Keep Rune dependencies in `rune/` and preserve the root `./gui-experimental`
export for Electron. `legacy/web/` is reference material.

[CI](.github/workflows/ci.yml) runs unit and mock tests and checks package
contents. For isolated OpenCode 2.6.6 session and export checks, follow the
[verification guide](docs/rune-port-design.md). These checks do not exercise
a live model or desktop UI.

## License

[MIT](LICENSE) · [Original desktop notice](legacy/LICENSE-desktop)
