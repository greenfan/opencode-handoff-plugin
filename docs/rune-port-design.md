# Rune port: design and verification plan

This is a plan plus an unintegrated workflow prototype in `rune/`. The
prototype is not an installable plugin. The existing root package remains the
legacy Electron plugin; do not install it expecting Rune support.

The 2.6.6 plugin context's `session.context` contains only the active context
after compaction. The HTTP export endpoint
`GET /api/experimental/session/{sessionID}/export` returns projected history,
but excludes unsettled messages and the inbox. Its source is
[`session/transfer.ts`](https://github.com/anomalyco/opencode/blob/v2.6.6/packages/core/src/session/transfer.ts).
An integration must obtain a complete, bound export over an authenticated
connection and handle active sessions and queued messages explicitly. The
2.6.6 plugin context does not expose this export directly.

`test/v2_export_smoke.py` starts its own server with disposable directories and
tests an imported synthetic transcript plus a queued message. It never connects
to the existing service:

```sh
python3 rune/test/v2_export_smoke.py \
  --binary /absolute/path/to/opencode --confirm-isolated
```

The 2.6.6 `session.generate` implementation makes a one-shot model request,
but its request includes the session's tool definitions. Do not assume that it
enforces a tool-free policy without additional verification. The stateless
`experimental.generate.text` API documents tool-free generation, but requires
the caller to supply the intended context and account for size and privacy.

## Verified extension boundaries

The [GUI guide](https://opencode.ai/docs/build/plugins/gui) describes a
`plugin.toml`-based desktop plugin, currently targeting contract 1.22. The
server part can expose [typed RPC](https://opencode.ai/docs/build/plugins/rpc)
to the desktop UI. The desktop requires user approval of the plugin and its
capabilities. The web build does not load third-party GUI folders: server RPC
alone does not provide a web interface. The separate legacy proxy adapter is
not a native GUI extension and is not validated against the new release.

The guide's linked development-branch API reference may describe a newer
contract than the released guide. Pin development and compatibility tests to
the actual installed host and its matching plugin SDK, rather than assuming the
development branch describes the release.

## Proposed split

Use a separately packaged V2 plugin so the legacy `./gui-experimental`
export remains unchanged. Its desktop half should offer a composer entry and
command, an editable preview, cancellation, and explicit review before any
continuation is sent. Use server RPC for operations that must run on the
session's server, including remote workspaces; do not assume the desktop's
local filesystem is the server filesystem.

The server half must bind every request to the intended session and location,
and validate RPC inputs and outputs. Archive the full transcript and reviewed
handoff in the project only with safe path handling, private permissions, and
failure reporting; never silently continue after an archive failure. Handle
collisions without overwriting. Design and test protection against symlinks and
concurrent path changes; simple path-prefix checks are insufficient.

Streaming may use an isolated temporary fork, with tool execution explicitly
prohibited, event filtering by server and session, cancellation, and cleanup
that never deletes the source or continuation. Forking an empty session can
fail: provide a tested one-shot fallback. Fail closed if permission isolation
cannot be established. Any fallback and cleanup failures should be visible to
the user. A fresh session must receive only the reviewed draft, after explicit
confirmation, and failed submission must not be reported as success.

These are design requirements, not claims that the APIs automatically enforce
them. Confirm cancellation semantics, permission precedence, fork behavior,
stream event shapes, and archive-write confinement against the targeted
release before shipping.

## Verification

Use a dedicated standalone server with separate home, configuration, data,
cache, state, temporary directory, port and credentials. Bind it to loopback
until authentication and isolation have been checked. Never test with real
conversations. `test/v2_session_smoke.py` checks a small part of the lifecycle:
it creates two test sessions, queues a synthetic continuation without starting
a model, and removes only the sessions it created. Run it on the server host:

```sh
read -rs -p "Isolated server password: " OPENCODE_PASSWORD; echo
export OPENCODE_PASSWORD
python3 test/v2_session_smoke.py \
  --url http://127.0.0.1:49376 --project-root /path/to/test-only-root \
  --confirm-isolated
unset OPENCODE_PASSWORD
```

This smoke test does **not** test the plugin, generation, streaming,
permissions, archive safety, or a Rune GUI. Complete those checks with a
configured test model and an actual compatible desktop, including errors,
cancel/cleanup, review-before-send, fresh-session continuation, and rollback.
Review archive content for secrets and keep archives and handoffs out of Git.
