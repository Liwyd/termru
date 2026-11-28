# ADR 0012: The IPC transport between the webview and the session engine

* Status: Accepted
* Date: 2026-11-29
* Deciders: Termru maintainers
* Source: `apps/desktop/src-tauri/src/state/sessions.rs`, `commands/sessions.rs`,
  `apps/desktop/src/lib/terminal/` (Phase 2, the engine core and the write queue)

## Context

Terminal bytes cross the boundary between Rust and the webview in both
directions, thousands of times a second at the extremes (a `cat` of a large
file, a paste of a megabyte), and a user notices a few milliseconds of echo
latency. Three things went wrong with the first transport:

* A large paste could deadlock a connection (one task both read and wrote).
* `invoke` calls that are in flight at the same time may reach the backend in
  any order, so a fast typist, or a paste followed by Enter, got input shuffled.
* Every chunk of output was one message, so a flood meant a flood of messages
  and base64 decodes, and a view that attached late missed output or saw it
  twice.

## Decision

**Output: one `Channel<SessionUpdate>` per view, coalesced, replayable.**

1. `session_open`, `session_open_local`, `session_retry`, `session_duplicate`
   and `session_attach` take a Tauri `Channel<SessionUpdate>`. `SessionUpdate` is a tagged union
   (`kind`: `status`, `data { base64 }`, `exit { code }`, `forward`,
   `exec_pending`). Bytes are base64 because a channel carries JSON.
2. **Coalescing.** Output that is already queued is merged into one update of
   at most 64 KiB (`COALESCE_LIMIT`). If the first chunk is at least 1 KiB
   (`COALESCE_MIN_WAIT`), the pump waits up to 8 ms (`COALESCE_WINDOW`) for
   more; a smaller chunk, a keystroke echo, goes out at once. SSH and local
   sessions share the one function (`coalesce`, through the `Chunk` trait).
3. **Replay without gap or duplicate.** The replay ring (512 KiB,
   `REPLAY_LIMIT`), the status and the list of views of a session live behind
   one lock. An attaching view receives the ring and is registered in the same
   critical section, so every later byte reaches it exactly once. This is what
   lets a tab move to another window (ADR 0006).
4. **Backpressure is the backend's.** The channel between the engine and the
   pump is bounded; a slow view slows the reader, not memory. A view that dies
   never ends a session: output keeps filling the ring for the grace period
   (`VIEW_GRACE`, 10 s).

**Input: ordered, bounded, never dropped silently.**

5. `session_write(id, data: Vec<u8>)` is a **synchronous** command: it runs in
   the order its message arrived and enqueues before it returns. It never
   blocks; a full queue (4096 entries, `INPUT_QUEUE` in `termru-ssh`) answers
   `the input queue is full` (`InputBacklog`).
6. The frontend serializes anyway (`terminal/write-queue.ts`): one
   `session_write` in flight per session, whatever is typed meanwhile is joined
   into the next write, a paste is split at 64 KiB (`MAX_WRITE_BYTES`), and a
   rejected chunk is retried after 20 ms, doubling up to 250 ms, with nothing
   sent past it.
7. `session_resize` is synchronous for the same reason (the newest size wins),
   is validated (2 to 500 columns, 1 to 500 rows) and is stored and applied
   when the session becomes ready if it is still connecting. The frontend sends
   it once the size has settled for 150 ms (`PUSH_DEBOUNCE_MS`).

**Everything else.**

8. **Questions and notices are events scoped to a window.** `host-key-prompt`,
   `auth-prompt` (and their `-closed` twins) are emitted only to the windows
   that show the session they belong to; `sync-applied` is broadcast. A
   listener without a target would hear the events addressed to other windows
   (and show their dialogs), so the frontend listens through `ipc-backend.ts`,
   which registers every listener for its own window.
9. **Bulk progress has its own channel.** A file transfer takes a
   `Channel<TransferUpdate>` and reports at most about ten times a second
   (`PROGRESS_INTERVAL`, 100 ms); the terminal's channel is never used for it.
10. **Errors are a message plus an optional stable code.** `CommandError` is
    `{ message, code? }`; the message is written for the user and carries no
    secret, and `code` (`exists`, `not_found`, `permission_denied`, ...) exists
    only where the caller branches on it (SFTP). Other commands' JSON is
    unchanged.
11. **One seam for the frontend.** Every call goes through `ipc-backend.ts`
    (`invoke`, `listen`, `Channel`). A development build with `?mock` swaps it
    for an in-memory backend; `scripts/check-no-mock-in-dist.sh` fails when the
    mock reached a production bundle (run by hand after `npm run build`; it is
    not part of CI yet).

## Consequences

* Typing latency is unchanged (small chunks are not delayed); a flood costs a
  message per 64 KiB at most instead of one per read.
* The ordering guarantee has two halves (the synchronous command and the
  frontend queue); removing either one brings the shuffled-input bug back.
  `write-queue.test.ts` and `a_thousand_ordered_writes_arrive_in_order` in
  `tests/sessions_e2e.rs` guard them.
* Base64 costs a third more bytes on the channel than raw binary would. A
  binary channel was not evaluated; the JSON enum keeps status, data and exit
  in one ordered stream.
* A new kind of update is additive for old views only if the frontend ignores
  an unknown `kind`; both sides ship in one artifact, so there is no
  compatibility promise across versions.

## Alternatives considered

* **Events instead of channels** for output: a global event bus would deliver
  every session's bytes to every window and has no ordering contract with
  `invoke`.
* **Async `session_write`:** Tauri spawns an async command per call, so
  parallel calls could enqueue in any order; the synchronous command plus the
  frontend queue is cheaper than a sequence number protocol.
* **No coalescing:** one message and one base64 decode per read, so a flood
  becomes a flood of messages. The 8 ms window caps the update rate of a
  streaming session while a keystroke echo still goes out at once.
