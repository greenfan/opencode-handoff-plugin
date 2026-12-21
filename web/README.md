# Legacy web handoff adapter

A separate Node.js reverse proxy extracts the handoff feature from the
existing OpenCode 2.4.5 web deployment. It injects the Handoff button and
`/handoff` command, streams or generates a reviewable draft, writes an archive
and summary, then starts a fresh session. Voice is not included.

**Not a native OpenCode plugin.** It depends on legacy web DOM selectors, APIs,
and Workbox service-worker format. The original combined adapter was exercised
against OpenCode 2.4.5; this standalone adaptation has mock integration tests
and a read-only bootstrap check against that version, but has not been deployed
or tested end-to-end with a real OpenCode session. Other releases and the
current Rune web client are unverified.

## Local installation

Requires Node.js 18+, npm and a separately running OpenCode 2.4.5 server.
From this directory:

```sh
npm ci --omit=dev
npm test
npm start
```

For a packaged tarball rather than a Git checkout, use
`npm install --omit=dev` in place of `npm ci`.

Defaults: upstream `http://127.0.0.1:49374`, listener `127.0.0.1:49375`,
allowed browser origin `http://127.0.0.1:49375`. Open that origin instead of
the upstream URL. The adapter will not start if it cannot read the upstream
index and recognize its service-worker precache entry.

| Variable | Purpose |
| --- | --- |
| `OPENCODE_UPSTREAM` | OpenCode HTTP(S) origin; no path or credentials. |
| `HANDOFF_HOST` | Listener address, default `127.0.0.1`. |
| `HANDOFF_PORT` | Listener port, default `49375`. |
| `HANDOFF_ORIGINS` | Comma-separated exact browser origins, e.g. `https://code.example.com,http://127.0.0.1:49375`. |

For remote access, bind to loopback and place a properly authenticated TLS
reverse proxy in front of it. Configure the exact external origin in
`HANDOFF_ORIGINS`, preserve its `Host` header, and forward WebSocket upgrades.
Do not expose an unauthenticated OpenCode server or the adapter to the internet.
The adapter's save authorization follows the upstream server's access control:
an anonymously accessible upstream can permit anonymous saves. TLS, OpenCode
authentication, trusted users, network policy and a secure origin are your
responsibility. Do not run this alongside another adapter on the same port or
inject both adapters into the same page.

The adapter serves a modified service worker and injects a same-origin script
into HTML. CSP restrictions and upstream changes may prevent it from working.
On rollback, remove the adapter from the proxy path and update the browser
service worker, without clearing sign-in data. Never modify the existing live
service without an explicit deployment and rollback plan.

## Privacy and limitations

- Authorization is captured in the tab's memory from same-origin API fetches,
  and is accessible to other scripts in that origin. Do not log credentials.
- Archives may include prompts, reasoning, tool inputs and outputs, and
  secrets. Model instructions to omit secrets are not a guarantee. Review
  generated text before continuing and keep `.opencode/archives/` and
  `.opencode/handoffs/` out of Git.
- New directories use mode `0700` and new files `0600`; existing directory
  permissions are not changed. The filesystem checks assume trusted local
  users and do not protect against concurrent local symlink races. A failure
  after writing the archive can leave that archive behind.
- A temporary fork and model calls may be created; cleanup is best effort.
  The adapter asks the server to deny tools in the fork, but behavior depends
  on the upstream API. Do not treat model instructions as a security boundary.
- Reverse-proxy authentication, DNS/host configuration, CSP, filesystem
  confinement, and deployment-specific access control require review before
  production use.

## Architecture and tests

`server.cjs` owns proxying, injection, service-worker rewriting and session
authorization; `save-handler.cjs` handles private file writes; `config.cjs`
validates configuration; `client/` contains the legacy browser UI and workflow.
Tests use a mock upstream and do not touch a live OpenCode session. Optionally,
run `python3 test/browser_smoke.py` and `python3 test/browser_smoke.py --stream`
with Playwright and Chromium installed to exercise the one-shot and streaming
flows against a mock. The real streaming path still requires end-to-end testing.
