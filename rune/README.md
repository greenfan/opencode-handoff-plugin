# Rune Handoff: work in progress

This private package is **not an installable plugin**. It contains only a
host-independent workflow and mock tests. The legacy packages are unchanged.

The workflow requires explicit review, archives before creating a continuation,
and fails closed when a creation or submission result is uncertain. Cancellation
discards late results; the host adapter must also cancel its underlying work.
No automatic cleanup of possibly created sessions is attempted.

`src/archive.mjs` is an unintegrated Linux archive writer. It validates session
and location, uses private files, exclusive creation, and no-follow directory
opens. It assumes a trusted same-user filesystem: a process with the same
identity can rename directories while writing. A failed write may leave a
partial archive; callers must not continue after an error.

`src/snapshot.mjs` can retrieve an export through an injected authenticated
client and checks for active execution and queued input. Those checks do not
lock the session; another client can change it immediately afterward.

Server and GUI adapters, streaming, permission enforcement, a complete
end-to-end flow, and real-host tests are not implemented. The workflow relies on its
adapters for isolation, server/location binding and durable safe archive writes;
its tests do not establish those guarantees. Do not deploy this package.

Run the isolated unit tests with `npm test` in this directory. For the export
smoke test and its isolation requirements, see
[`docs/rune-port-design.md`](../docs/rune-port-design.md).
