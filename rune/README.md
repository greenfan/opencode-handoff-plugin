# Rune Handoff: work in progress

This private package is **not an installable plugin**. It contains only a
host-independent workflow and mock tests. The legacy packages are unchanged.

The workflow requires explicit review, archives before creating a continuation,
and fails closed when a creation or submission result is uncertain. Cancellation
discards late results; the host adapter must also cancel its underlying work.
No automatic cleanup of possibly created sessions is attempted.

Server and GUI adapters, streaming, permission enforcement, secure archive
storage, and real-host tests are not implemented. The workflow relies on its
adapters for isolation, server/location binding and durable safe archive writes;
its tests do not establish those guarantees. Do not deploy this package.

Run the isolated unit tests with `npm test` in this directory.
