# Deploying the Termru cloud server

The cloud server is optional: the desktop and Android apps work entirely
offline. Run it only if you want your host configuration to follow you across
devices.

The server is meant to run next to its database, on a machine you control.
It is **not** a multi-tenant SaaS: one deployment serves the accounts you
create in it.

The published image is built for **Linux x86_64** (`linux/amd64`) only. See
[Other architectures](#other-architectures) if your server is ARM64.

## Requirements

* A Linux x86_64 machine with Docker Engine and the Compose plugin.
* A domain name and TLS termination (a reverse proxy in front of the server).
* About **500 MB** of disk for the images and the database.
* Outbound HTTPS access to `ghcr.io` for the first image pull.

Check the host before you start:

```bash
uname -m                    # x86_64
docker --version
docker compose version      # must be Compose v2
```

## Quick start

Every command below runs in the same directory, next to `compose.yaml` and
`.env`.

```bash
VERSION=0.6.2
BASE="https://github.com/Liwyd/termru/releases/download/v${VERSION}"

mkdir -p termru-cloud && cd termru-cloud

curl -fsSLO "${BASE}/compose.yaml"
curl -fsSLO "${BASE}/compose.yaml.sha256"
curl -fsSLO "${BASE}/termru-cloud.env.example"

# The checksum must pass before anything is started.
sha256sum --check compose.yaml.sha256

mv termru-cloud.env.example .env

# Use a URL-safe password: hex has no "/" that would break the database URL.
PASSWORD="$(openssl rand -hex 32)"
sed -i "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=${PASSWORD}|" .env
sed -i "s|^TERMRU_CLOUD_VERSION=.*|TERMRU_CLOUD_VERSION=${VERSION}|" .env
chmod 600 .env

# Validate the files and wait until both services are healthy.
docker compose config >/dev/null
docker compose up -d --wait
docker compose ps

curl -fsS http://127.0.0.1:8787/readyz
```

The migrations run automatically when the app container starts. The runner
holds a PostgreSQL advisory lock, so several replicas can start at the same
time without racing each other.

### Check which version is running

```bash
docker compose images
```

The app must show `ghcr.io/liwyd/termru-cloud:0.6.2`, matching `VERSION` and
the client you intend to use. If it shows an old version, the
`TERMRU_CLOUD_VERSION` line in `.env` was not updated (or the commands ran in a
different directory).

### Why the password is hex

`POSTGRES_PASSWORD` is inserted into a PostgreSQL URL:

```text
postgres://termru:<password>@db:5432/termru
```

A base64 password may contain `/`, which ends the host part of the URL and
breaks the connection. Use `openssl rand -hex 32`, not `openssl rand -base64`.
If an existing deployment used base64, see
[Troubleshooting](#troubleshooting).

## Exposing it over TLS

`compose.yaml` binds the app to `127.0.0.1` on purpose: the server speaks
plain HTTP and expects a reverse proxy in front of it. Do not change it to
`0.0.0.0` and expose port 8787 directly.

A minimal Caddy configuration:

```caddyfile
termru.example.com {
    reverse_proxy 127.0.0.1:8787
}
```

Caddy obtains and renews the certificate on its own. The desktop client then
uses `https://termru.example.com` as the server URL.

Caddy replaces the `X-Forwarded-For` header of every request with the address
it saw. Tell the server to rely on it by setting
`TERMRU_TRUST_FORWARDED_FOR=true` in `.env` and recreating the app container:

```bash
sed -i 's|^TERMRU_TRUST_FORWARDED_FOR=.*|TERMRU_TRUST_FORWARDED_FOR=true|' .env
docker compose up -d app
```

Without it the server sees every client as coming from the proxy, and all of
them share one request budget (`429` for everybody under load). Only enable it
when the proxy overwrites the header, never when the server is reachable
directly.

To test before DNS and TLS exist, use an SSH tunnel from your workstation:

```bash
ssh -L 8787:127.0.0.1:8787 user@your-server
# then, in another terminal on your workstation:
curl -fsS http://127.0.0.1:8787/readyz
```

## First run

Create the first account — the server has no seeding and no default user:

```bash
curl -fsS -X POST https://termru.example.com/v1/auth/register \
  -H 'content-type: application/json' \
  -d '{"email":"you@example.com","password":"a long passphrase","device_id":"11111111-1111-4111-8111-111111111111","device_name":"my laptop"}'
```

The response contains the access and refresh tokens. The desktop and Android
clients do this for you; the command above is for the first setup and for
scripts.

## Backups

The database holds the whole state of the service, so a backup is a `pg_dump`
of the database volume. Run the dump inside the database container so the
`POSTGRES_*` variables are taken from the container environment:

```bash
mkdir -p backups
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"

docker compose exec -T db sh -c \
  'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom --no-owner' \
  > "backups/termru-${STAMP}.dump"

sha256sum "backups/termru-${STAMP}.dump" \
  > "backups/termru-${STAMP}.dump.sha256"
```

Store the archive somewhere other than the machine that runs the service.

## Restore

Restore replaces the current database content. Verify the checksum first, stop
the app so it cannot write during the swap, and start it again afterwards:

```bash
sha256sum --check backups/termru-<timestamp>.dump.sha256

docker compose stop app

docker compose exec -T db sh -c \
  'dropdb -U "$POSTGRES_USER" --force "$POSTGRES_DB"'
docker compose exec -T db sh -c \
  'createdb -U "$POSTGRES_USER" "$POSTGRES_DB"'
docker compose exec -T db sh -c \
  'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --exit-on-error' \
  < backups/termru-<timestamp>.dump

docker compose start app
docker compose ps
```

The same backup and restore logic ships with the source in
`apps/cloud-server/scripts/postgres-backup.sh` and
`apps/cloud-server/scripts/postgres-restore.sh`; those scripts need `pg_dump`
and `pg_restore` on the host.

## Upgrading

Back up first. Migrations are forward-only: a rollback means restoring the
backup taken before the upgrade, not running the old image against the new
schema.

```bash
# Replace with the version you are upgrading to.
VERSION=0.6.3
BASE="https://github.com/Liwyd/termru/releases/download/v${VERSION}"

cp -p compose.yaml "compose.yaml.$(date -u +%Y%m%dT%H%M%SZ).bak"
curl -fsSLO "${BASE}/compose.yaml"
curl -fsSLO "${BASE}/compose.yaml.sha256"
sha256sum --check compose.yaml.sha256

sed -i "s|^TERMRU_CLOUD_VERSION=.*|TERMRU_CLOUD_VERSION=${VERSION}|" .env

docker compose pull
docker compose up -d --wait
docker compose images
```

`.env` is not downloaded again, so the database password and your local
settings stay in place. If you changed the database password manually, keep
the existing value.

If a release contains a migration that must not be applied automatically,
stop the app service before the upgrade and read the release notes first:

```bash
docker compose stop app
```

## Rotating the database password

Generate a URL-safe password, change the role inside the database, update
`.env`, and recreate the app container:

```bash
NEW_PASSWORD="$(openssl rand -hex 32)"

docker compose exec -T db psql -U termru -d postgres \
  -c "ALTER ROLE termru WITH PASSWORD '${NEW_PASSWORD}'"

sed -i "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=${NEW_PASSWORD}|" .env
docker compose up -d app
```

The role is `termru` by default. If you changed `POSTGRES_USER`, use that name
in both places. There is a short window in which the app still uses the old
password; it reconnects on its own, so recreating the app is enough.

## Rotating an account token

Access tokens are short-lived (one hour by default) and refresh tokens rotate
on every use. To invalidate every session of an account, revoke its devices in
the desktop app — a revoked device loses API access immediately.

## Deleting an account

Every account can be deleted by its owner. The apps do it from **Settings ›
Account & Sync › Delete account** (Android and desktop); the endpoint is the
same one a script can call:

```bash
curl -fsS -X DELETE https://termru.example.com/v1/account \
  -H "authorization: Bearer $ACCESS_TOKEN" \
  -H 'content-type: application/json' \
  -d '{"password":"the password of the account"}'
```

* The call needs a valid access token **and** the password of the account,
  entered again. A stolen token alone cannot delete anything.
* The answer is `204` with no body. A wrong password is `403` (`forbidden`);
  a missing password is `400`; too many wrong passwords is `429`. The wrong
  guesses count against the same lockout as `/v1/auth/login`
  (`TERMRU_LOGIN_MAX_FAILURES`, `TERMRU_LOGIN_LOCKOUT_SECS`), and the route is
  limited by the same per-address budget as login
  (`TERMRU_AUTH_RATE_LIMIT_PER_MINUTE`).
* The deletion is one database transaction. The account, its devices, its
  sessions and tokens, its synced records and its applied mutations are all
  removed, or none of them is. Every token of the account stops working at
  once.
* The audit log keeps no trace of the account's email address afterwards: its
  earlier rows are removed, and one `account.deleted` row (the user id, the
  time and the client address) is written.
* Nothing on the devices is deleted. Hosts, folders, identities and
  preferences stay where they are; the apps only forget the server address and
  the token. A device that is signed out this way can sign in again with a new
  account and uploads what it holds.
* Database backups taken before the deletion still contain the account until
  they are rotated out. Keep the retention of backups short enough to match
  what you promise your users.

## Troubleshooting

| Symptom | What to check |
|---|---|
| `no configuration file provided` | Run `docker compose` inside `termru-cloud/`, next to `compose.yaml`. |
| `POSTGRES_PASSWORD must be set in .env` | `.env` is missing, has another name, or is in another directory. `ls -la .env`; recreate it from `termru-cloud.env.example`. |
| `app` restarts; logs mention an invalid URL or `failed to connect` | The password contains `/` (usually from base64). Generate a hex password with `openssl rand -hex 32`; change the role and `.env` as shown in [Rotating the database password](#rotating-the-database-password). |
| `app` restarts; logs say `password authentication failed` | `.env` and the database volume disagree. The password in `.env` only initializes a fresh volume; changing it afterwards requires the `ALTER ROLE` step above. |
| `no matching manifest for linux/arm64` | The published image is x86_64 only. See [Other architectures](#other-architectures). |
| `readyz` answers `503` | The database is not reachable: `docker compose ps` and `docker compose logs db`. |
| `Bind for 127.0.0.1:8787 failed` | Another process owns port 8787; stop it or change the host side of the port mapping in `compose.yaml`. |
| `permission denied while trying to connect to the Docker daemon socket` | The user is not in the `docker` group: `sudo usermod -aG docker "$USER"`, then sign out and back in. |
| curl works on the server, but the client cannot reach it | This is expected: the app binds to `127.0.0.1`. Put a TLS reverse proxy in front of it, or use an SSH tunnel for testing. |
| `429` from the API | The request limiter. Behind a reverse proxy, set `TERMRU_TRUST_FORWARDED_FOR=true`; otherwise every client shares the proxy's budget. Then raise `TERMRU_RATE_LIMIT_PER_MINUTE` (per address), `TERMRU_AUTH_RATE_LIMIT_PER_MINUTE` (register, login, refresh) or `TERMRU_ACCOUNT_RATE_LIMIT_PER_MINUTE` (per account). A `request limiter is full of active keys` warning (at most once a minute) means `TERMRU_RATE_LIMIT_MAX_KEYS` is too small for the traffic or a flood is under way. |
| `401` right after signing in | The system clock of the server and of the client differ by more than the token lifetime. |
| `docker compose pull` says `unauthorized` or is rate-limited | The package is public, but anonymous pulls can be rate-limited. Run `docker login ghcr.io` with a GitHub token that has `read:packages`. |

Always start with:

```bash
docker compose ps
docker compose logs --tail=100 app
docker compose logs --tail=50 db
```

## If you followed the old v0.1.0 guide

Earlier versions of this page downloaded the `v0.1.0` deployment files and
recommended a base64 database password. Both cause problems with a current
client. Check what is running:

```bash
docker compose images
grep '^TERMRU_CLOUD_VERSION=' .env
```

If the image is `0.1.0`, update the version and pull the current server. Back
up first, then:

```bash
VERSION=0.6.2
sed -i "s|^TERMRU_CLOUD_VERSION=.*|TERMRU_CLOUD_VERSION=${VERSION}|" .env
docker compose pull
docker compose up -d --wait
```

If the app restarts and the logs show a URL parse error or a refused database
connection, the existing password contains `/` from base64. Do **not** only
change `.env`: the database volume still has the old password. Rotate it with
[Rotating the database password](#rotating-the-database-password) using
`openssl rand -hex 32`, then recreate the app.

Changing `TERMRU_CLOUD_VERSION` alone does not change the database password,
and changing `POSTGRES_PASSWORD` alone does not change the role inside an
existing database volume.

## Other architectures

The release publishes only `linux/amd64`. On an ARM64 server, build the image
locally from the tagged source; the build is native and needs about 2 GB of
RAM:

```bash
git clone --branch v0.6.2 --depth 1 https://github.com/Liwyd/termru.git
cd termru
docker build -f apps/cloud-server/Dockerfile -t termru-cloud:local .
```

In the deployment directory, point `.env` at that local image:

```bash
TERMRU_CLOUD_IMAGE=termru-cloud
TERMRU_CLOUD_VERSION=local
```

Then `docker compose up -d --wait`. The PostgreSQL image is multi-architecture,
so only the app image needs the local build.
