# Termru cloud server

The optional, self-hosted sync service of Termru. It stores the configuration
of a user's hosts (and their groups, tags, identities and preferences) and
hands it to the user's other devices.

The server stores records and opaque session tokens. Saved SSH password
backup is optional and can be disabled at install; when enabled, clients send
encrypted password data. Use HTTPS and a server you trust. Key passphrases and
private keys stay on the client.

## Deployment

The supported deployment is the interactive manager in
[`manager.sh`](manager.sh), documented in
[`docs/cloud/deployment.md`](../../docs/cloud/deployment.md). One command on a
Linux server installs Docker if needed, starts the published
`ghcr.io/liwyd/termru-cloud` image, configures HTTPS optionally and creates
the first account:

```bash
curl -fsSL https://github.com/Liwyd/termru/releases/latest/download/termru-cloud-manager.sh -o /tmp/termru-cloud-manager.sh && sudo bash /tmp/termru-cloud-manager.sh
```

It installs to `/opt/termru-cloud`; run `sudo termru-cloud` afterwards for
status, accounts, backups, updates, logs and uninstall. The manager verifies
the downloaded `compose.yaml` against the release checksum before using it.

The same stack can be deployed by hand from the release files. The important
details, if you are already familiar with Compose:

- `.env` must sit next to `compose.yaml`; `docker compose up` fails without it.
- Set `POSTGRES_PASSWORD` with `openssl rand -hex 32`, not base64: the value is
  inserted into the PostgreSQL URL and `/` would break it.
- Set `TERMRU_CLOUD_VERSION` to the release you downloaded; an old `0.1.0`
  value silently starts an old server.
- The app listens on `127.0.0.1:8787` by default; `TERMRU_BIND_IP` and
  `TERMRU_HTTP_PORT` change the host interface and port. Put a TLS reverse
  proxy in front of the loopback default before exposing it.

## Running it from source

```bash
export TERMRU_DATABASE_URL=postgres://termru:termru@127.0.0.1:5432/termru
export TERMRU_BIND_ADDR=127.0.0.1:8787
cargo run -p termru-cloud-server
```

The server applies the pending migrations at start-up (guarded by a
PostgreSQL advisory lock, so several replicas may boot at the same time) and
then serves HTTP until it receives `SIGINT` or `SIGTERM`.

## Configuration

Every setting comes from the environment. An invalid value aborts the process
with a message that names the variable — the server never starts in a
half-configured state.

| Variable                               | Default        | Meaning                                                                                                                                                                                |
| -------------------------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TERMRU_DATABASE_URL`                  | _(required)_   | PostgreSQL URL (`postgres://…`)                                                                                                                                                        |
| `TERMRU_BIND_ADDR`                     | `0.0.0.0:8787` | Address the HTTP server binds to                                                                                                                                                       |
| `TERMRU_POOL_MAX_SIZE`                 | `16`           | Pooled database connections                                                                                                                                                            |
| `TERMRU_ACCESS_TOKEN_TTL_SECS`         | `3600`         | Lifetime of an access token                                                                                                                                                            |
| `TERMRU_REFRESH_TOKEN_TTL_SECS`        | `2592000`      | Lifetime of a refresh token                                                                                                                                                            |
| `TERMRU_REFRESH_REUSE_GRACE_SECS`      | `30`           | Window in which a replayed refresh token counts as an honest race instead of a theft: the replay is refused and the session stays valid. A later replay revokes the whole token family |
| `TERMRU_RATE_LIMIT_PER_MINUTE`         | `120`          | Requests per minute per client address. Charged to **every** request before any authentication work                                                                                    |
| `TERMRU_AUTH_RATE_LIMIT_PER_MINUTE`    | `20`           | Requests per minute per client address on `register`, `login` and `refresh`, charged in addition to the budget above                                                                   |
| `TERMRU_ACCOUNT_RATE_LIMIT_PER_MINUTE` | `120`          | Requests per minute per account. Charged only after the access token was verified                                                                                                      |
| `TERMRU_RATE_LIMIT_MAX_KEYS`           | `50000`        | Most keys (addresses or accounts) each limiter tracks at one time; the least recently used key is evicted beyond that, see [Request limiting](#request-limiting)                       |
| `TERMRU_LOGIN_MAX_FAILURES`            | `5`            | Failed logins before a lockout                                                                                                                                                         |
| `TERMRU_LOGIN_LOCKOUT_SECS`            | `900`          | Length of the lockout                                                                                                                                                                  |
| `TERMRU_REQUEST_TIMEOUT_SECS`          | `30`           | Server-side request timeout                                                                                                                                                            |
| `TERMRU_MAX_BODY_BYTES`                | `4194304`      | Maximum request body size                                                                                                                                                              |
| `TERMRU_TRUST_FORWARDED_FOR`           | `false`        | Use `X-Forwarded-For` as the client address (only behind a proxy you control)                                                                                                          |
| `TERMRU_PASSWORD_BACKUP_ENABLED`       | `false`        | Allow clients to store an opaque encrypted saved-password vault                                                                                                                        |

`RUST_LOG` selects the log level (for example `RUST_LOG=info,sqlx=warn`).

## API

| Method   | Path                                     | Purpose                                                                                            |
| -------- | ---------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `GET`    | `/healthz`                               | liveness                                                                                           |
| `GET`    | `/readyz`                                | readiness (checks the database)                                                                    |
| `POST`   | `/v1/auth/register`                      | create an account and sign in the first device                                                     |
| `POST`   | `/v1/auth/login`                         | sign in                                                                                            |
| `POST`   | `/v1/auth/refresh`                       | rotate a token pair                                                                                |
| `POST`   | `/v1/auth/logout`                        | revoke the session of the caller                                                                   |
| `DELETE` | `/v1/account`                            | delete the account of the caller and everything that belongs to it (the password goes in the body) |
| `GET`    | `/v1/devices`                            | list the devices of the caller                                                                     |
| `POST`   | `/v1/devices`                            | enroll an additional device                                                                        |
| `PATCH`  | `/v1/devices/{id}`                       | rename a device                                                                                    |
| `DELETE` | `/v1/devices/{id}`                       | revoke a device (immediately invalidates its tokens)                                               |
| `GET`    | `/v1/sync/changes?since=<rev>&limit=<n>` | pull the changed records                                                                           |
| `POST`   | `/v1/sync/changes`                       | push a batch of mutations                                                                          |
| `GET`    | `/v1/vault`                              | read the caller's encrypted password vault and feature availability                                |
| `PUT`    | `/v1/vault`                              | optimistically replace the caller's encrypted password vault                                       |

Authenticated calls use `Authorization: Bearer <access token>`. Tokens are
opaque random values that are stored hashed; a stolen database does not hand
out usable credentials.

The `email` field of register and login accepts an email address or a
username (1–254 characters, no whitespace or control characters). Account
passwords must be at least 4 characters; the server stores only the hash.

`DELETE /v1/account` takes `{ "password": "…" }` and answers `204`. It
removes the account, its devices, sessions, tokens and synced records in one
transaction; see [Deleting an account](../../docs/cloud/deployment.md#deleting-an-account).

Error responses always look like this:

```json
{ "error": { "code": "conflict", "message": "…" } }
```

## Security notes

- Passwords are hashed with argon2id; a login for an unknown account spends
  the same work as a real verification, so the response time does not reveal
  whether an account exists.
- Refresh tokens rotate on every use, in one database transaction: the old
  token is consumed, the access token of the session is replaced and the new
  refresh token is stored together, or not at all. The old token is claimed
  with a single conditional `UPDATE`, so when several requests present the
  same token at once exactly one succeeds; the others get `401` and receive
  no credentials. A token of a revoked or expired session, or of a revoked
  device, is refused and nothing is written. A replay shortly after the use
  (the grace window) is refused without touching the session; a later replay
  revokes the whole token family.
- Every query is scoped to the user of the token; one account can never read
  or modify the records of another.
- Requests are limited per client address and per verified account; see
  [Request limiting](#request-limiting).
- CORS is denied by default (no CORS headers are sent at all), so a browser
  can not use the API from another origin. The desktop client is not a
  browser, and a deployment that wants a web client should put an
  authentication-aware reverse proxy in front.
- The database connection is **not** encrypted (`NoTls`). Run the database on
  a private network next to the server, or terminate TLS in a proxy.

## Request limiting

Three in-process token-bucket limiters protect the server. Each allows a
budget per minute with continuous refill, and a rejected request gets `429`
with a `Retry-After` header.

| Limiter        | Charged                                                               | Key            | Budget                                 |
| -------------- | --------------------------------------------------------------------- | -------------- | -------------------------------------- |
| address        | every request, first, before routing, authentication and body parsing | client address | `TERMRU_RATE_LIMIT_PER_MINUTE`         |
| authentication | `register`, `login`, `refresh`, after the address limiter             | client address | `TERMRU_AUTH_RATE_LIMIT_PER_MINUTE`    |
| account        | authenticated requests, only after the access token was verified      | user id        | `TERMRU_ACCOUNT_RATE_LIMIT_PER_MINUTE` |

- **A claim never selects a bucket.** The `Authorization` header is not
  looked at by the limiters: a missing, malformed, expired or forged token
  can not create a bucket or escape the address budget. Unverified requests
  are only ever counted against the client address.
- **The client address** is the peer address of the connection. An IPv6
  address counts as its `/64`. `X-Forwarded-For` is used only with
  `TERMRU_TRUST_FORWARDED_FOR=true`, and then only its left-most entry and
  only when that entry is a valid IP address. **Behind a reverse proxy set
  `TERMRU_TRUST_FORWARDED_FOR=true`** (and make sure the proxy overwrites the
  header it receives); otherwise every client shares the address of the proxy
  and therefore one budget.
- **State is bounded.** Each limiter tracks at most
  `TERMRU_RATE_LIMIT_MAX_KEYS` keys (about 150 bytes each). A bucket whose key
  was not seen for a minute is full again, so it is simply forgotten; idle
  buckets are removed from the least recently used end a few at a time, which
  needs no background task.
- **A full limiter evicts the least recently used key.** When a limiter
  already tracks `TERMRU_RATE_LIMIT_MAX_KEYS` keys and none is idle, the key
  that was used least recently makes way for the new one, so new clients are
  always served and memory stays bounded. Refusing new keys instead would let
  an attacker who owns many addresses (a single IPv6 `/48` holds 65 536 `/64`
  keys, more than the default cap) lock every new client out with `429`.
  Eviction gives an attacker nothing: each of their new keys already starts
  with a full budget. The only budget it can restore is that of the client
  that has been idle the longest, while a client that keeps sending requests
  is always at the hot end of the list and keeps its exact budget. A flood can
  thus at most let a client that went quiet during the flood start again with
  a fresh budget. Evicting a key that was still active is counted and
  reported in one `warn` line per minute and limiter (`request limiter is
full of active keys`, with the number of evictions); seeing it regularly
  means the cap is too small for the traffic or a flood is under way. Volumetric
  floods belong on the reverse proxy or the network edge.
- The limiters are in-process: with several replicas each enforces its own
  budget.

## Backup and restore

```bash
export TERMRU_DATABASE_URL=postgres://termru:termru@127.0.0.1:5432/termru
./scripts/postgres-backup.sh ./backups      # writes a .dump and a .sha256
./scripts/postgres-restore.sh ./backups/termru-<timestamp>.dump
```

The restore script verifies the checksum before it touches the database and
refuses to run on a mismatch.

## Tests

The integration tests need a real PostgreSQL server. Without
`TERMRU_TEST_DATABASE_URL` they print a loud `SKIPPED:` line and pass
without asserting.

```bash
TERMRU_TEST_DATABASE_URL=postgres://termru@127.0.0.1:5432/postgres \
  cargo test -p termru-cloud-server
```

Each test creates its own throwaway database and drops it afterwards.
