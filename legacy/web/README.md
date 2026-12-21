# Legacy web extraction

These files are derived from the handoff portion of the combined voice and
handoff adapter used with OpenCode 2.4.5. `auth.js` and `core.js` are copied
from that deployment; `ui.js` removes voice controls. The save handler is
extracted from the proxy and accepts its authentication and origin checks
as callbacks. No installation-specific hostnames or credentials are included.

This is **source for further integration**, not a runnable proxy. It has not
been tested end-to-end after extraction. To integrate it, a trusted proxy
must, at minimum:

- Serve the browser files concatenated in the order `auth.js`, `core.js`,
  `ui.js` inside a shared closure; inject them early enough to observe the
  client's same-origin API authorization.
- Proxy the OpenCode HTTP and WebSocket traffic; update the original web
  app's service-worker precache and integrity metadata when altering HTML.
- Route `POST /_oc/save` to `save-handler.cjs`, supplying strict origin/host
  validation and an `authenticateSession` callback that authenticates the
  incoming request against OpenCode and returns that session's project
  directory. The callback must reject unauthenticated requests.
- Review authorization, filesystem races, symlinks, request-size limits,
  error handling, CSP, browser compatibility and access control before use.

Do not expose this extraction directly to the network. Captured authorization
is held in tab memory, not encrypted or protected against other same-origin
scripts. The helper is not a sandbox and assumes a trusted local filesystem.
It can leave an archive behind if the subsequent handoff write fails.
Generated summaries and transcripts can contain sensitive data.
