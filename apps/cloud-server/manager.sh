#!/usr/bin/env bash
# Termru cloud server manager.
#
# Interactive installer and maintenance tool for a self-hosted Termru cloud
# server. It installs into /opt/termru-cloud, keeps the database password in
# .env, and never stores an account password.
#
# The one-line installation command is:
#
#   curl -fsSL https://github.com/Liwyd/termru/releases/latest/download/termru-cloud-manager.sh -o /tmp/termru-cloud-manager.sh && sudo bash /tmp/termru-cloud-manager.sh
#
# After the first run, manage the deployment with `sudo termru-cloud`.

set -euo pipefail
umask 077

readonly MANAGER_VERSION="1.1.0"
readonly INSTALL_DIR="/opt/termru-cloud"
readonly CONFIG_FILE="${INSTALL_DIR}/manager.conf"
readonly ENV_FILE="${INSTALL_DIR}/.env"
readonly COMPOSE_FILE="${INSTALL_DIR}/compose.yaml"
readonly BACKUP_DIR="${INSTALL_DIR}/backups"
readonly REPO="Liwyd/termru"
readonly RELEASE_BASE="https://github.com/${REPO}/releases"
readonly DEFAULT_HTTP_PORT=8787
readonly MIN_PASSWORD_LEN=4
readonly MAX_PASSWORD_LEN=256
readonly MAX_ACCOUNT_NAME_LEN=254

# Values loaded from manager.conf.
SSL_MODE="none"
DOMAIN=""
EMAIL=""
HTTP_PORT="${DEFAULT_HTTP_PORT}"

if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
  C_RESET=$'\033[0m'
  C_BOLD=$'\033[1m'
  C_GREEN=$'\033[32m'
  C_YELLOW=$'\033[33m'
  C_RED=$'\033[31m'
else
  C_RESET=""
  C_BOLD=""
  C_GREEN=""
  C_YELLOW=""
  C_RED=""
fi

info() { printf '%s\n' "$*"; }
step() { printf '\n%s==> %s%s\n' "$C_BOLD" "$*" "$C_RESET"; }
ok() { printf '%s%s%s\n' "$C_GREEN" "$*" "$C_RESET"; }
warn() { printf '%swarning:%s %s\n' "$C_YELLOW" "$C_RESET" "$*" >&2; }
die() {
  printf '%serror:%s %s\n' "$C_RED" "$C_RESET" "$*" >&2
  exit 1
}

have() { command -v "$1" >/dev/null 2>&1; }

usage() {
  cat <<'EOF'
Termru cloud server manager

Usage:
  termru-cloud-manager.sh                  interactive menu
  termru-cloud-manager.sh install [ver]    install or repair a deployment
  termru-cloud-manager.sh status           show the deployment state
  termru-cloud-manager.sh account          create another account
  termru-cloud-manager.sh ssl              configure HTTPS
  termru-cloud-manager.sh backup           back up the database
  termru-cloud-manager.sh restore [file]   restore a backup
  termru-cloud-manager.sh update [ver]     update to the latest release
  termru-cloud-manager.sh logs [app|db]    show recent logs
  termru-cloud-manager.sh db-password      rotate the database password
  termru-cloud-manager.sh uninstall        remove the deployment
  termru-cloud-manager.sh --help           show this help

The install command asks for the HTTPS mode, the host port and the first
account. Nothing is downloaded into a shell: the compose file is verified
against its published SHA-256 checksum before it is used.

Install directory: /opt/termru-cloud
EOF
}

# --- privilege handling -----------------------------------------------------

preserve_env_args() {
  local name
  for name in DOCKER_HOST DOCKER_CONFIG TERMRU_CLOUD_VERSION NO_COLOR; do
    if [ -n "${!name:-}" ]; then
      printf '%s\0' "--preserve-env=${name}"
    fi
  done
}

self_elevate() {
  if [ "$(id -u)" -eq 0 ]; then
    return 0
  fi
  if ! have sudo; then
    die "this command needs root, and sudo is not installed"
  fi
  local -a extra=()
  local arg script
  while IFS= read -r -d '' arg; do
    extra+=("$arg")
  done < <(preserve_env_args)
  script=$(readlink -f "$0" 2>/dev/null || printf '%s' "$0")
  exec sudo "${extra[@]}" -- bash "$script" "$@"
}

require_root() {
  [ "$(id -u)" -eq 0 ] || die "this command must run as root"
}

# --- small helpers ----------------------------------------------------------

prompt() {
  local __name=$1 label=$2 default=${3:-} __value
  if [ -n "$default" ]; then
    printf '%s [%s]: ' "$label" "$default"
  else
    printf '%s: ' "$label"
  fi
  read -r __value || die "input closed; nothing was changed"
  if [ -z "$__value" ]; then
    __value=$default
  fi
  printf -v "$__name" '%s' "$__value"
}

prompt_required() {
  local __name=$1 label=$2 value
  while true; do
    prompt value "$label"
    if [ -n "$value" ]; then
      printf -v "$__name" '%s' "$value"
      return 0
    fi
    warn "a value is required"
  done
}

prompt_secret() {
  local __name=$1 label=$2 __value
  printf '%s: ' "$label"
  read -rsp '' __value || {
    printf '\n'
    die "input closed; nothing was changed"
  }
  printf '\n'
  printf -v "$__name" '%s' "$__value"
}

confirm() {
  local question=$1 default=${2:-n} reply
  printf '%s [%s]: ' "$question" "$default"
  read -r reply || die "input closed; nothing was changed"
  if [ -z "$reply" ]; then
    reply=$default
  fi
  case "$reply" in
    y | Y | yes | YES | Yes) return 0 ;;
    *) return 1 ;;
  esac
}

validate_port() {
  local value=$1
  [ "${#value}" -le 5 ] || return 1
  [[ $value =~ ^[0-9]+$ ]] || return 1
  [ "$value" -ge 1 ] && [ "$value" -le 65535 ]
}

validate_domain() {
  local value=$1
  [ "${#value}" -le 253 ] || return 1
  [[ $value =~ ^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$ ]] || return 1
  # The top-level label of a host name contains a letter. This rejects bare
  # IPv4 addresses, which Let's Encrypt does not issue certificates for.
  [[ ${value##*.} =~ [A-Za-z] ]]
}

validate_certbot_email() {
  local value=$1
  [ "${#value}" -le 254 ] || return 1
  [[ $value =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]]
}

validate_account_name() {
  local value=$1
  [ "${#value}" -ge 1 ] && [ "${#value}" -le "$MAX_ACCOUNT_NAME_LEN" ] || return 1
  [[ $value != *[[:space:]]* && $value != *[[:cntrl:]]* ]]
}

json_escape() {
  local value=$1
  value=${value//\\/\\\\}
  value=${value//\"/\\\"}
  value=${value//$'\n'/\\n}
  value=${value//$'\r'/\\r}
  value=${value//$'\t'/\\t}
  printf '%s' "$value"
}

random_uuid() {
  if [ -r /proc/sys/kernel/random/uuid ]; then
    cat /proc/sys/kernel/random/uuid
  else
    openssl rand -hex 16 | sed -E 's/(.{8})(.{4})(.{4})(.{4})(.{12})/\1-\2-\3-\4-\5/'
  fi
}

primary_ip() {
  local address=""
  if have ip; then
    address=$(ip route get 1.1.1.1 2>/dev/null | awk 'NR == 1 { for (i = 1; i <= NF; i++) if ($i == "src") print $(i + 1) }')
  fi
  if [ -z "$address" ] && have hostname; then
    address=$(hostname -I 2>/dev/null | awk '{print $1}')
  fi
  printf '%s' "$address"
}

download() {
  local url=$1 destination=$2
  curl -fsSL --retry 3 --retry-delay 2 --connect-timeout 15 \
    -o "$destination" "$url"
}

# --- configuration ----------------------------------------------------------

config_load() {
  if [ -f "$CONFIG_FILE" ]; then
    # shellcheck disable=SC1090
    . "$CONFIG_FILE"
  fi
  if ! validate_port "${HTTP_PORT:-}"; then
    HTTP_PORT="${DEFAULT_HTTP_PORT}"
  fi
  case "${SSL_MODE:-}" in
    none | nginx | external) ;;
    *) SSL_MODE="none" ;;
  esac
  DOMAIN="${DOMAIN:-}"
  EMAIL="${EMAIL:-}"
}

config_save() {
  {
    printf 'SSL_MODE=%s\n' "$SSL_MODE"
    printf 'DOMAIN=%s\n' "$DOMAIN"
    printf 'EMAIL=%s\n' "$EMAIL"
    printf 'HTTP_PORT=%s\n' "$HTTP_PORT"
  } >"$CONFIG_FILE"
  chmod 600 "$CONFIG_FILE"
}

env_get() {
  local key=$1
  [ -f "$ENV_FILE" ] || return 0
  sed -n "s/^${key}=//p" "$ENV_FILE" | tail -n 1
}

env_set() {
  local key=$1 value=$2
  [ -f "$ENV_FILE" ] || : >"$ENV_FILE"
  awk -v key="$key" -v value="$value" '
    BEGIN { found = 0 }
    index($0, key "=") == 1 {
      print key "=" value
      found = 1
      next
    }
    { print }
    END { if (!found) print key "=" value }
  ' "$ENV_FILE" >"${ENV_FILE}.tmp"
  mv "${ENV_FILE}.tmp" "$ENV_FILE"
  chmod 600 "$ENV_FILE"
}

is_installed() {
  [ -f "$COMPOSE_FILE" ] && [ -f "$ENV_FILE" ]
}

require_installed() {
  if ! is_installed; then
    die "no installation found in ${INSTALL_DIR}; run the manager without arguments first"
  fi
  config_load
}

# --- docker -----------------------------------------------------------------

compose_ok() {
  have docker && docker compose version >/dev/null 2>&1
}

compose() {
  (cd "$INSTALL_DIR" && docker compose "$@")
}

pull_release_image() {
  local version=$1
  (cd "$INSTALL_DIR" && TERMRU_CLOUD_VERSION="$version" docker compose pull)
}

docker_daemon_ok() {
  have docker && docker info >/dev/null 2>&1
}

start_docker_daemon() {
  if docker_daemon_ok; then
    return 0
  fi
  if have systemctl; then
    systemctl enable --now docker >/dev/null 2>&1 || systemctl start docker >/dev/null 2>&1 || true
  fi
  if have service; then
    service docker start >/dev/null 2>&1 || true
  fi
  local attempt=0
  while [ "$attempt" -lt 30 ]; do
    if docker_daemon_ok; then
      return 0
    fi
    attempt=$((attempt + 1))
    sleep 1
  done
  return 1
}

install_packages() {
  # The manager runs with a restrictive umask for its own files; package
  # payloads (certificates, keyrings, web roots) must stay world-readable.
  (
    umask 022
    if have apt-get; then
      DEBIAN_FRONTEND=noninteractive apt-get update
      DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "$@"
    elif have dnf; then
      dnf -y install "$@"
    elif have yum; then
      yum -y install "$@"
    elif have pacman; then
      pacman -Sy --noconfirm "$@"
    elif have zypper; then
      zypper --non-interactive --gpg-auto-import-keys install "$@"
    else
      return 1
    fi
  )
}

install_docker_apt() {
  local repo="" codename="" arch
  # shellcheck disable=SC1091
  . /etc/os-release
  case " ${ID:-} ${ID_LIKE:-} " in
    *" ubuntu "*) repo="ubuntu" ;;
    *" debian "*) repo="debian" ;;
    *) repo="" ;;
  esac

  DEBIAN_FRONTEND=noninteractive apt-get update
  DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ca-certificates curl gnupg

  if [ -n "$repo" ]; then
    install -m 0755 -d /etc/apt/keyrings
    if [ ! -s /etc/apt/keyrings/docker.asc ]; then
      curl -fsSL "https://download.docker.com/linux/${repo}/gpg" \
        -o /etc/apt/keyrings/docker.asc || true
    fi
    if [ -s /etc/apt/keyrings/docker.asc ]; then
      chmod a+r /etc/apt/keyrings/docker.asc
      arch=$(dpkg --print-architecture)
      if [ "$repo" = "ubuntu" ]; then
        codename="${UBUNTU_CODENAME:-${VERSION_CODENAME:-}}"
      else
        codename="${VERSION_CODENAME:-}"
      fi
      if [ -n "$codename" ]; then
        printf 'deb [arch=%s signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/%s %s stable\n' \
          "$arch" "$repo" "$codename" >/etc/apt/sources.list.d/docker.list
        if DEBIAN_FRONTEND=noninteractive apt-get update; then
          DEBIAN_FRONTEND=noninteractive apt-get install -y \
            docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin || true
        fi
      fi
    fi
  fi

  if ! compose_ok; then
    # Distribution fallback for hosts where download.docker.com is not usable.
    DEBIAN_FRONTEND=noninteractive apt-get install -y docker.io docker-compose-v2 || true
    DEBIAN_FRONTEND=noninteractive apt-get install -y docker-compose-plugin || true
  fi
}

install_docker_dnf() {
  local repo=""
  # shellcheck disable=SC1091
  . /etc/os-release
  case "${ID:-}" in
    fedora) repo="fedora" ;;
    centos) repo="centos" ;;
    rhel) repo="centos" ;;
    *) repo="" ;;
  esac

  dnf -y install dnf-plugins-core || true
  if [ -n "$repo" ]; then
    dnf config-manager --add-repo "https://download.docker.com/linux/${repo}/docker-ce.repo" || true
    dnf -y install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin || true
  fi
  if ! compose_ok; then
    dnf -y install docker docker-compose || true
  fi
}

install_docker_yum() {
  local repo="centos"
  # shellcheck disable=SC1091
  . /etc/os-release
  if [ "${ID:-}" = "fedora" ]; then
    repo="fedora"
  fi
  yum -y install yum-utils || true
  yum-config-manager --add-repo "https://download.docker.com/linux/${repo}/docker-ce.repo" || true
  yum -y install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin || true
  if ! compose_ok; then
    yum -y install docker docker-compose || true
  fi
}

install_docker() {
  (
    umask 022
    if have apt-get; then
      install_docker_apt
    elif have dnf; then
      install_docker_dnf
    elif have yum; then
      install_docker_yum
    elif have pacman; then
      pacman -Sy --noconfirm docker docker-compose
    elif have zypper; then
      zypper --non-interactive --gpg-auto-import-keys install docker docker-compose
    else
      die "Docker is not installed and no supported package manager was found; install Docker Engine and the Compose plugin, then run this again"
    fi
  )
}

ensure_compose_plugin() {
  compose_ok && return 0
  warn "The Docker Compose plugin is missing."
  if ! confirm "Install the Docker Compose plugin now?" y; then
    die "the Docker Compose plugin is required; install docker-compose-plugin and run this again"
  fi
  step "Installing the Docker Compose plugin"
  (
    umask 022
    if have apt-get; then
      DEBIAN_FRONTEND=noninteractive apt-get update || true
      DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends docker-compose-plugin ||
        DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends docker-compose-v2 ||
        true
    elif have dnf; then
      dnf -y install docker-compose-plugin || dnf -y install docker-compose || true
    elif have yum; then
      yum -y install docker-compose-plugin || yum -y install docker-compose || true
    elif have pacman; then
      pacman -Sy --noconfirm docker-compose || true
    elif have zypper; then
      zypper --non-interactive --gpg-auto-import-keys install docker-compose || true
    fi
  )
  compose_ok || die "the Docker Compose plugin could not be installed; install docker-compose-plugin and run this again"
}

ensure_docker() {
  if ! have docker; then
    warn "Docker is not installed."
    if ! confirm "Install Docker Engine and the Compose plugin now?" y; then
      die "Docker is required; install it and run this again"
    fi
    step "Installing Docker"
    install_docker
  fi

  if ! have docker; then
    die "Docker could not be installed automatically; install Docker Engine and the Compose plugin, then run this again"
  fi

  if ! docker_daemon_ok; then
    step "Starting Docker"
    if ! start_docker_daemon; then
      die "the Docker daemon is not reachable; start it with 'systemctl start docker' and run this again"
    fi
  fi

  ensure_compose_plugin
}

# --- release and environment ------------------------------------------------

latest_version() {
  local url version
  url=$(curl -fsSLI -o /dev/null -w '%{url_effective}' "${RELEASE_BASE}/latest") ||
    die "could not reach GitHub to find the latest release"
  version=${url##*/}
  version=${version#v}
  if ! [[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.-]+)?$ ]]; then
    die "could not determine the latest release version (got '${version}')"
  fi
  printf '%s' "$version"
}

validate_version() {
  local version=$1
  [[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.-]+)?$ ]] ||
    die "invalid version '${version}' (expected something like 0.6.2)"
}

patch_compose_port() {
  # Releases since this manager use TERMRU_BIND_IP and TERMRU_HTTP_PORT.
  # Older release assets hardcode the loopback mapping; patch it after the
  # checksum has been verified so the manager can still choose the bind mode.
  if grep -q 'TERMRU_BIND_IP' "$COMPOSE_FILE"; then
    return 0
  fi
  if grep -q '127\.0\.0\.1:8787:8787' "$COMPOSE_FILE"; then
    sed -i 's|127\.0\.0\.1:8787:8787|${TERMRU_BIND_IP:-127.0.0.1}:${TERMRU_HTTP_PORT:-8787}:8787|' "$COMPOSE_FILE"
    return 0
  fi
  warn "the release compose file does not expose a configurable port mapping"
  return 0
}

download_release() {
  local version=$1 tmp
  validate_version "$version"
  tmp=$(mktemp -d)
  step "Downloading Termru cloud ${version}"
  if ! download "${RELEASE_BASE}/download/v${version}/compose.yaml" "${tmp}/compose.yaml"; then
    rm -rf "$tmp"
    die "the compose file of v${version} could not be downloaded"
  fi
  if ! download "${RELEASE_BASE}/download/v${version}/compose.yaml.sha256" "${tmp}/compose.yaml.sha256"; then
    rm -rf "$tmp"
    die "the checksum of v${version} could not be downloaded; refusing to continue"
  fi
  if ! (cd "$tmp" && sha256sum --check compose.yaml.sha256); then
    rm -rf "$tmp"
    die "the downloaded compose file does not match its checksum"
  fi
  install -m 600 "${tmp}/compose.yaml" "$COMPOSE_FILE"
  rm -rf "$tmp"
  patch_compose_port
}

write_fresh_env() {
  local db_password=$1
  cat >"$ENV_FILE" <<'EOF'
# Termru cloud server configuration.
#
# Managed by termru-cloud-manager.sh. Keep this file private: it holds the
# password of the database role.

# --- database ---------------------------------------------------------------
POSTGRES_PASSWORD=change-me
POSTGRES_USER=termru
POSTGRES_DB=termru

# --- image ------------------------------------------------------------------
TERMRU_CLOUD_IMAGE=ghcr.io/liwyd/termru-cloud
TERMRU_CLOUD_VERSION=0.0.0

# --- network ----------------------------------------------------------------
# 0.0.0.0 exposes plain HTTP; 127.0.0.1 is for a TLS reverse proxy.
TERMRU_BIND_IP=127.0.0.1
TERMRU_HTTP_PORT=8787
TERMRU_TRUST_FORWARDED_FOR=false

# --- server tuning (optional) -----------------------------------------------
TERMRU_ACCESS_TOKEN_TTL_SECS=3600
TERMRU_REFRESH_TOKEN_TTL_SECS=2592000
TERMRU_RATE_LIMIT_PER_MINUTE=120
TERMRU_AUTH_RATE_LIMIT_PER_MINUTE=20
TERMRU_ACCOUNT_RATE_LIMIT_PER_MINUTE=120
TERMRU_RATE_LIMIT_MAX_KEYS=50000
TERMRU_LOGIN_MAX_FAILURES=5
TERMRU_LOGIN_LOCKOUT_SECS=900
TERMRU_REQUEST_TIMEOUT_SECS=30
TERMRU_MAX_BODY_BYTES=4194304
RUST_LOG=info
EOF
  env_set POSTGRES_PASSWORD "$db_password"
  chmod 600 "$ENV_FILE"
}

ensure_env_defaults() {
  if [ -z "$(env_get POSTGRES_USER)" ]; then
    env_set POSTGRES_USER termru
  fi
  if [ -z "$(env_get POSTGRES_DB)" ]; then
    env_set POSTGRES_DB termru
  fi
  if [ -z "$(env_get TERMRU_CLOUD_IMAGE)" ]; then
    env_set TERMRU_CLOUD_IMAGE ghcr.io/liwyd/termru-cloud
  fi
  chmod 600 "$ENV_FILE"
}

apply_network_mode() {
  case "$SSL_MODE" in
    none)
      env_set TERMRU_BIND_IP 0.0.0.0
      env_set TERMRU_TRUST_FORWARDED_FOR false
      ;;
    nginx | external)
      env_set TERMRU_BIND_IP 127.0.0.1
      env_set TERMRU_TRUST_FORWARDED_FOR true
      ;;
  esac
  env_set TERMRU_HTTP_PORT "$HTTP_PORT"
}

database_password_is_url_safe() {
  local password
  password=$(env_get POSTGRES_PASSWORD)
  [ -n "$password" ] || return 1
  # Characters that change the meaning of a postgres:// URL.
  case "$password" in
    *'/'* | *'@'* | *':'* | *'#'* | *'?'* | *'['* | *']'* | *'%'* | *' '* | *$'\t'* | *$'\n'*) return 1 ;;
  esac
  return 0
}

# --- health -----------------------------------------------------------------

wait_ready() {
  local port=${1:-$HTTP_PORT} attempt=0
  while [ "$attempt" -lt 120 ]; do
    if curl -fsS --max-time 2 "http://127.0.0.1:${port}/readyz" >/dev/null 2>&1; then
      return 0
    fi
    attempt=$((attempt + 1))
    sleep 1
  done
  return 1
}

show_failure_logs() {
  warn "the server did not become ready; recent logs:"
  compose logs --tail=60 app 2>&1 || true
  compose logs --tail=30 db 2>&1 || true
}

# --- nginx and certbot ------------------------------------------------------

port_in_use() {
  local port=$1 out
  have ss || return 1
  out=$(ss -ltnH "sport = :${port}" 2>/dev/null || true)
  [ -n "$out" ]
}

nginx_is_active() {
  have systemctl && systemctl is-active --quiet nginx 2>/dev/null
}

nginx_loads_domain() {
  local dump
  dump=$(nginx -T 2>/dev/null || true)
  grep -Fq "server_name ${DOMAIN};" <<<"$dump"
}

nginx_site_file() {
  if [ -d /etc/nginx/sites-available ]; then
    printf '/etc/nginx/sites-available/termru-cloud'
  else
    printf '/etc/nginx/conf.d/termru-cloud.conf'
  fi
}

nginx_reload() {
  if have systemctl && systemctl is-active --quiet nginx 2>/dev/null; then
    systemctl reload nginx
  elif have systemctl && systemctl enable --now nginx >/dev/null 2>&1; then
    :
  elif nginx -s reload >/dev/null 2>&1; then
    :
  else
    nginx
  fi
}

write_nginx_http_config() {
  local site listen80=""
  site=$(nginx_site_file)
  if [ -f /proc/net/if_inet6 ]; then
    listen80='    listen [::]:80;'
  fi
  mkdir -p "$(dirname "$site")"
  cat >"$site" <<EOF
# Managed by termru-cloud-manager.sh
server {
    listen 80;
${listen80}
    server_name ${DOMAIN};

    location /.well-known/acme-challenge/ {
        root /var/www/certbot;
    }

    location / {
        return 301 https://\$host\$request_uri;
    }
}
EOF
  chmod 644 "$site"
  if [ -d /etc/nginx/sites-enabled ]; then
    ln -sfn "$site" /etc/nginx/sites-enabled/termru-cloud
  fi
}

write_nginx_https_config() {
  local site listen80="" listen443=""
  site=$(nginx_site_file)
  if [ -f /proc/net/if_inet6 ]; then
    listen80='    listen [::]:80;'
    listen443='    listen [::]:443 ssl;'
  fi
  mkdir -p "$(dirname "$site")"
  cat >"$site" <<EOF
# Managed by termru-cloud-manager.sh
server {
    listen 80;
${listen80}

    server_name ${DOMAIN};

    location /.well-known/acme-challenge/ {
        root /var/www/certbot;
    }

    location / {
        return 301 https://\$host\$request_uri;
    }
}

server {
    listen 443 ssl;
${listen443}

    server_name ${DOMAIN};

    ssl_certificate /etc/letsencrypt/live/${DOMAIN}/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/${DOMAIN}/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_session_timeout 1d;
    ssl_session_cache shared:TermruTLS:10m;

    client_max_body_size 4m;

    location / {
        proxy_pass http://127.0.0.1:${HTTP_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        # Overwrite the header so a client cannot choose its own rate-limit key.
        proxy_set_header X-Forwarded-For \$remote_addr;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 60s;
    }
}
EOF
  chmod 644 "$site"
  if [ -d /etc/nginx/sites-enabled ]; then
    ln -sfn "$site" /etc/nginx/sites-enabled/termru-cloud
  fi
}

remove_managed_nginx() {
  local site
  site=$(nginx_site_file)
  if [ -L /etc/nginx/sites-enabled/termru-cloud ]; then
    rm -f /etc/nginx/sites-enabled/termru-cloud
  fi
  if [ -f "$site" ]; then
    rm -f "$site"
  fi
  if have nginx; then
    if nginx -t >/dev/null 2>&1; then
      nginx_reload || true
    fi
  fi
}

enable_certbot_renewal() {
  local hook=/etc/letsencrypt/renewal-hooks/deploy/termru-cloud-nginx
  mkdir -p /etc/letsencrypt/renewal-hooks/deploy
  cat >"$hook" <<'EOF'
#!/bin/sh
systemctl reload nginx 2>/dev/null || nginx -s reload 2>/dev/null || true
EOF
  chmod 755 "$hook"

  if have systemctl && systemctl cat certbot.timer >/dev/null 2>&1; then
    if systemctl enable --now certbot.timer >/dev/null 2>&1; then
      return 0
    fi
    warn "the certbot.timer unit exists but could not be enabled; falling back to cron"
  fi

  if [ -d /etc/cron.d ]; then
    cat >/etc/cron.d/termru-cloud-certbot <<'EOF'
SHELL=/bin/sh
PATH=/usr/local/sbin:/usr/local/bin:/sbin:/bin:/usr/sbin:/usr/bin
17 3 * * * root certbot renew --quiet
EOF
    chmod 644 /etc/cron.d/termru-cloud-certbot
    return 0
  fi

  warn "automatic certificate renewal could not be enabled; run 'certbot renew' from a timer or cron job"
}

remove_certbot_renewal() {
  rm -f /etc/letsencrypt/renewal-hooks/deploy/termru-cloud-nginx
  rm -f /etc/cron.d/termru-cloud-certbot
}

open_firewall_port() {
  local port=$1 status
  if have ufw; then
    status=$(ufw status 2>/dev/null || true)
    if grep -q '^Status: active' <<<"$status"; then
      ufw allow "${port}/tcp" >/dev/null || true
    fi
  fi
  if have firewall-cmd; then
    if firewall-cmd --state >/dev/null 2>&1; then
      firewall-cmd --permanent --add-port="${port}/tcp" >/dev/null || true
      firewall-cmd --reload >/dev/null || true
    fi
  fi
}

dns_points_here() {
  local resolved public
  resolved=$(getent ahostsv4 "$DOMAIN" 2>/dev/null | awk 'NR == 1 { print $1 }')
  if [ -z "$resolved" ]; then
    warn "${DOMAIN} does not resolve to an IPv4 address yet."
    return 1
  fi
  public=$(curl -fsS --max-time 5 https://api.ipify.org 2>/dev/null || true)
  if [ -n "$public" ] && [ "$resolved" != "$public" ]; then
    warn "${DOMAIN} resolves to ${resolved}, but this host looks like ${public}."
    return 1
  fi
  return 0
}

setup_nginx_ssl() {
  local site
  if ! have nginx || ! have certbot; then
    step "Installing nginx and certbot"
    install_packages nginx certbot ||
      die "nginx and certbot could not be installed"
  fi

  if ! nginx_is_active && port_in_use 80; then
    die "port 80 is already in use by another service; stop it and try again"
  fi
  if ! nginx_is_active && port_in_use 443; then
    die "port 443 is already in use by another service; stop it and try again"
  fi

  mkdir -p /var/www/certbot
  chmod 755 /var/www/certbot

  step "Preparing nginx for ${DOMAIN}"
  write_nginx_http_config
  nginx -t || {
    remove_managed_nginx
    die "the nginx configuration is not valid"
  }
  nginx_reload || {
    remove_managed_nginx
    die "nginx could not be started"
  }
  if ! nginx_loads_domain; then
    remove_managed_nginx
    die "nginx did not load the managed site for ${DOMAIN}; check its include configuration"
  fi

  if [ ! -s "/etc/letsencrypt/live/${DOMAIN}/fullchain.pem" ]; then
    step "Requesting a certificate from Let's Encrypt"
    # The webroot challenge files are read by the nginx worker, which is not
    # root: keep them world-readable while certbot writes them.
    if ! (
      umask 022
      certbot certonly \
        --webroot --webroot-path /var/www/certbot \
        --domain "$DOMAIN" \
        --email "$EMAIL" \
        --agree-tos --no-eff-email \
        --non-interactive --keep-until-expiring
    ); then
      remove_managed_nginx
      return 1
    fi
  else
    info "Using the existing certificate of ${DOMAIN}."
  fi

  step "Enabling HTTPS"
  write_nginx_https_config
  if ! nginx -t; then
    remove_managed_nginx
    die "the HTTPS nginx configuration is not valid"
  fi
  nginx_reload || {
    remove_managed_nginx
    die "nginx could not be reloaded with the certificate"
  }
  if ! nginx_loads_domain; then
    remove_managed_nginx
    die "nginx did not load the managed HTTPS site for ${DOMAIN}"
  fi

  enable_certbot_renewal
  open_firewall_port 80
  open_firewall_port 443

  if have getenforce && [ "$(getenforce 2>/dev/null || true)" = "Enforcing" ] && have setsebool; then
    setsebool -P httpd_can_network_connect 1 >/dev/null 2>&1 ||
      warn "could not allow nginx to reach the local server through SELinux"
  fi

  site=$(nginx_site_file)
  [ -f "$site" ] || die "the nginx site file disappeared"
  ok "HTTPS is configured for https://${DOMAIN}"
}

# --- account ----------------------------------------------------------------

create_account() {
  local email password confirmation device_id device_name payload response code
  local url="http://127.0.0.1:${HTTP_PORT}/v1/auth/register"

  step "Create an account"
  info "The password is sent to the local server and is not stored on disk."
  while true; do
    prompt_required email "Email or username"
    validate_account_name "$email" && break
    warn "use 1-${MAX_ACCOUNT_NAME_LEN} characters without spaces or control characters"
  done

  while true; do
    prompt_secret password "Password (at least ${MIN_PASSWORD_LEN} characters)"
    if [ "${#password}" -lt "$MIN_PASSWORD_LEN" ]; then
      warn "the password must have at least ${MIN_PASSWORD_LEN} characters"
      continue
    fi
    if [ "${#password}" -gt "$MAX_PASSWORD_LEN" ]; then
      warn "the password must have at most ${MAX_PASSWORD_LEN} characters"
      continue
    fi
    if [[ $password =~ ^[[:space:]]*$ ]]; then
      warn "the password must not be only whitespace"
      continue
    fi
    if [[ $password == *[[:cntrl:]]* ]]; then
      warn "the password must not contain control characters"
      continue
    fi
    prompt_secret confirmation "Repeat the password"
    if [ "$password" != "$confirmation" ]; then
      warn "the passwords do not match"
      continue
    fi
    break
  done

  device_id=$(random_uuid)
  device_name="Termru cloud manager"
  payload=$(printf '{"email":"%s","password":"%s","device_id":"%s","device_name":"%s"}' \
    "$(json_escape "$email")" \
    "$(json_escape "$password")" \
    "$(json_escape "$device_id")" \
    "$(json_escape "$device_name")")

  response=$(mktemp)
  # The payload is piped instead of passed as an argument: the password must
  # not appear in the process list while curl runs.
  code=$(printf '%s' "$payload" | curl -sS --max-time 30 -o "$response" -w '%{http_code}' \
    -X POST "$url" -H 'content-type: application/json' --data-binary @-) || {
    rm -f "$response"
    die "the server could not be reached at ${url}"
  }

  case "$code" in
    200 | 201)
      ok "Account created: ${email}"
      printf 'Sign in to Termru with this address and password.\n'
      ;;
    409)
      warn "an account with ${email} already exists"
      ;;
    400)
      warn "the server rejected the account: $(head -c 500 "$response")"
      ;;
    429)
      warn "too many attempts; wait a minute and try again"
      ;;
    *)
      warn "the server answered ${code}: $(head -c 500 "$response")"
      ;;
  esac
  rm -f "$response"
}

# --- backup and restore -----------------------------------------------------

backup_database() {
  local stamp file
  if ! is_installed; then
    return 1
  fi
  mkdir -p "$BACKUP_DIR"
  chmod 700 "$BACKUP_DIR"
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  file="${BACKUP_DIR}/termru-${stamp}.dump"

  if ! compose exec -T db sh -c \
    'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom --no-owner' \
    >"$file"; then
    rm -f "$file"
    return 1
  fi
  if [ ! -s "$file" ]; then
    rm -f "$file"
    return 1
  fi
  # Store the bare file name in the checksum so the archive and its checksum
  # can be copied to another machine and verified there.
  (
    cd "$BACKUP_DIR"
    sha256sum "$(basename "$file")" >"$(basename "$file").sha256"
  )
  chmod 600 "$file" "${file}.sha256"

  # Keep the ten most recent archives.
  find "$BACKUP_DIR" -maxdepth 1 -name 'termru-*.dump' -printf '%T@ %p\n' 2>/dev/null |
    sort -rn | tail -n +11 | cut -d' ' -f2- |
    while IFS= read -r old; do
      rm -f "$old" "${old}.sha256"
    done

  printf '%s' "$file"
}

cmd_backup() {
  local file
  require_installed
  step "Backing up the database"
  if ! file=$(backup_database); then
    die "the backup failed; the database or the stack is not reachable"
  fi
  ok "Backup written to ${file}"
  info "Copy it off this machine; it contains every synced record."
}

cmd_restore() {
  local file=${1:-} confirmation
  require_installed

  if [ -z "$file" ]; then
    info "Available backups:"
    find "$BACKUP_DIR" -maxdepth 1 -name 'termru-*.dump' -printf '%f\n' 2>/dev/null |
      sort || true
    prompt_required file "Path to the dump file"
  fi
  [ -f "$file" ] || die "the archive ${file} does not exist"

  if [ -f "${file}.sha256" ]; then
    if ! (cd "$(dirname "$file")" && sha256sum --check "$(basename "${file}").sha256"); then
      die "the archive does not match its checksum"
    fi
  else
    warn "no checksum file next to the archive; continuing without a check"
  fi

  printf 'This replaces the current database content. Type "restore" to continue: '
  read -r confirmation || die "input closed; nothing was changed"
  [ "$confirmation" = "restore" ] || die "restore cancelled"

  local pre_restore
  step "Saving the current state"
  if ! pre_restore=$(backup_database); then
    warn "the current state could not be backed up"
    if ! confirm "Continue with the restore anyway?" n; then
      return 0
    fi
  else
    info "Current state saved to ${pre_restore}"
  fi

  step "Restoring ${file}"
  compose stop app
  if ! compose exec -T db sh -c \
    'dropdb -U "$POSTGRES_USER" --force "$POSTGRES_DB"'; then
    warn "the database could not be dropped; the app is stopped"
    return 1
  fi
  if ! compose exec -T db sh -c \
    'createdb -U "$POSTGRES_USER" "$POSTGRES_DB"'; then
    warn "the database could not be created; the app is stopped"
    return 1
  fi
  if ! compose exec -T db sh -c \
    'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --exit-on-error' \
    <"$file"; then
    warn "the restore failed; the app is stopped and the database may be incomplete"
    return 1
  fi

  compose start app
  if wait_ready; then
    ok "Restore completed; the server is ready"
  else
    warn "the restore finished, but the server did not become ready"
    show_failure_logs
    return 1
  fi
}

# --- update -----------------------------------------------------------------

rollback_update() {
  local current=$1 previous_compose=$2
  if [ -n "$current" ]; then
    warn "rolling back to ${current}"
    env_set TERMRU_CLOUD_VERSION "$current"
  fi
  install -m 600 "$previous_compose" "$COMPOSE_FILE"
  rm -f "$previous_compose"
  if [ -n "$current" ]; then
    compose up -d --no-deps app || true
    if wait_ready; then
      warn "the previous release is running again"
    else
      warn "the previous release did not become ready either; inspect the logs"
      show_failure_logs
    fi
  fi
}

cmd_update() {
  local requested=${1:-} version current backup_file previous_compose=""
  require_installed

  if [ -n "$requested" ]; then
    version=${requested#v}
    validate_version "$version"
  else
    version=$(latest_version)
  fi

  current=$(env_get TERMRU_CLOUD_VERSION)
  step "Updating Termru cloud from ${current:-unknown} to ${version}"

  if ! backup_file=$(backup_database); then
    warn "the database could not be backed up before the update"
    if ! confirm "Continue with the update anyway?" n; then
      return 0
    fi
  else
    info "Pre-update backup: ${backup_file}"
  fi

  # Keep the previous compose file so a failed update can be rolled back
  # without leaving the deployment pointing at a release that does not run.
  previous_compose=$(mktemp)
  cp -p "$COMPOSE_FILE" "$previous_compose"
  # If the download aborts the script, do not leave the copy behind.
  trap 'rm -f "$previous_compose"' EXIT
  download_release "$version"
  trap - EXIT

  ensure_env_defaults
  apply_network_mode

  if ! compose config -q; then
    warn "the compose file of ${version} is not valid; restoring the previous one"
    install -m 600 "$previous_compose" "$COMPOSE_FILE"
    rm -f "$previous_compose"
    return 1
  fi

  step "Pulling Termru cloud ${version}"
  if ! pull_release_image "$version"; then
    warn "the image of ${version} could not be pulled; the deployment still points at ${current:-the previous version}"
    install -m 600 "$previous_compose" "$COMPOSE_FILE"
    rm -f "$previous_compose"
    return 1
  fi

  env_set TERMRU_CLOUD_VERSION "$version"
  if ! compose up -d; then
    warn "the updated containers could not be started"
    show_failure_logs
    rollback_update "$current" "$previous_compose"
    return 1
  fi

  if wait_ready; then
    rm -f "$previous_compose"
    ok "Updated to ${version}"
    config_save
    print_access
    return 0
  fi

  warn "the updated server did not become ready"
  show_failure_logs
  rollback_update "$current" "$previous_compose"
  return 1
}

# --- status and connection details -----------------------------------------

access_url() {
  case "$SSL_MODE" in
    nginx)
      printf 'https://%s' "$DOMAIN"
      ;;
    external)
      printf 'https://<your-domain> (proxy to 127.0.0.1:%s)' "$HTTP_PORT"
      ;;
    none)
      local ip
      ip=$(primary_ip)
      if [ -n "$ip" ]; then
        printf 'http://%s:%s' "$ip" "$HTTP_PORT"
      else
        printf 'http://<server-ip>:%s' "$HTTP_PORT"
      fi
      ;;
  esac
}

print_access() {
  printf '\n%sServer address%s\n' "$C_BOLD" "$C_RESET"
  printf '  %s\n' "$(access_url)"
  if [ "$SSL_MODE" = "none" ]; then
    printf '  %splain HTTP: use it only on a trusted network or through a VPN%s\n' "$C_YELLOW" "$C_RESET"
  fi
  printf '  manage it with: sudo termru-cloud\n'
}

cmd_status() {
  local version password_state
  require_installed
  version=$(env_get TERMRU_CLOUD_VERSION)
  if database_password_is_url_safe; then
    password_state="URL-safe"
  else
    password_state="contains URL-unsafe characters"
  fi

  printf '%sTermru cloud server%s\n' "$C_BOLD" "$C_RESET"
  printf '  install directory: %s\n' "$INSTALL_DIR"
  printf '  version:           %s\n' "${version:-unknown}"
  printf '  HTTPS mode:        %s\n' "$SSL_MODE"
  if [ "$SSL_MODE" = "nginx" ]; then
    printf '  domain:            %s\n' "$DOMAIN"
  fi
  printf '  host port:         %s\n' "$HTTP_PORT"
  printf '  database password: %s\n' "$password_state"
  printf '  backups:           %s\n' "$BACKUP_DIR"

  printf '\n'
  compose ps || true

  printf '\n'
  if curl -fsS --max-time 3 "http://127.0.0.1:${HTTP_PORT}/healthz" >/dev/null 2>&1; then
    ok "healthz: 200"
  else
    warn "healthz: not reachable"
  fi
  if curl -fsS --max-time 3 "http://127.0.0.1:${HTTP_PORT}/readyz" >/dev/null 2>&1; then
    ok "readyz: 200"
  else
    warn "readyz: not reachable (the database may still be starting)"
  fi

  print_access
}

cmd_logs() {
  local service=${1:-}
  require_installed
  case "$service" in
    "" ) compose logs --tail=100 ;;
    app | db) compose logs --tail=200 "$service" ;;
    *) die "unknown service '${service}'; use app or db" ;;
  esac
}

cmd_db_password() {
  local user new_password
  require_installed
  user=$(env_get POSTGRES_USER)
  user=${user:-termru}
  if ! [[ $user =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
    die "POSTGRES_USER contains unexpected characters; rotate the password manually"
  fi

  step "Rotating the database password"
  new_password=$(openssl rand -hex 32)
  if ! compose exec -T db psql -U "$user" -d postgres -v ON_ERROR_STOP=1 \
    -c "ALTER ROLE \"${user}\" WITH PASSWORD '${new_password}'"; then
    die "the database password could not be changed"
  fi
  env_set POSTGRES_PASSWORD "$new_password"
  compose up -d --no-deps app
  if wait_ready; then
    ok "Database password rotated; the server is ready"
    info "The new password is only in ${ENV_FILE}; it was not printed."
  else
    warn "the server did not become ready after the rotation"
    show_failure_logs
    return 1
  fi
}

# --- ssl --------------------------------------------------------------------

choose_ssl_mode() {
  local choice
  info "HTTPS mode:"
  info "  1) No HTTPS (plain HTTP on the host port) [default]"
  info "  2) HTTPS with Let's Encrypt (certbot, automatic renewal)"
  info "  3) HTTPS is terminated by an existing reverse proxy"
  while true; do
    prompt choice "Selection" "1"
    case "$choice" in
      1)
        SSL_MODE="none"
        DOMAIN=""
        EMAIL=""
        return 0
        ;;
      2)
        SSL_MODE="nginx"
        while true; do
          prompt_required DOMAIN "Domain name (for example termru.example.com)"
          if ! validate_domain "$DOMAIN"; then
            warn "that is not a valid domain name"
            continue
          fi
          if dns_points_here; then
            break
          fi
          if confirm "Continue with ${DOMAIN} anyway?" n; then
            break
          fi
        done
        while true; do
          prompt_required EMAIL "Email for Let's Encrypt notices"
          if validate_certbot_email "$EMAIL"; then
            break
          fi
          warn "that is not a valid email address"
        done
        return 0
        ;;
      3)
        SSL_MODE="external"
        DOMAIN=""
        EMAIL=""
        return 0
        ;;
      *)
        warn "choose 1, 2 or 3"
        ;;
    esac
  done
}

cmd_ssl() {
  local previous=$SSL_MODE
  require_installed
  choose_ssl_mode

  if [ "$SSL_MODE" = "nginx" ]; then
    if ! setup_nginx_ssl; then
      warn "HTTPS could not be configured; the existing mode was left unchanged"
      SSL_MODE=$previous
      config_load
      return 1
    fi
  else
    remove_managed_nginx
    remove_certbot_renewal
  fi

  config_save
  apply_network_mode
  compose up -d --no-deps app
  if wait_ready; then
    ok "Network configuration applied"
    print_access
  else
    warn "the server did not become ready after the change"
    show_failure_logs
    return 1
  fi
}

# --- install ----------------------------------------------------------------

choose_http_port() {
  local value
  while true; do
    prompt value "Host port for the server" "$HTTP_PORT"
    if ! validate_port "$value"; then
      warn "the port must be a number between 1 and 65535"
      continue
    fi
    if [ "$value" -eq 80 ] || [ "$value" -eq 443 ]; then
      warn "port ${value} is reserved for HTTPS; choose another host port"
      continue
    fi
    if port_in_use "$value"; then
      warn "port ${value} is already in use"
      continue
    fi
    HTTP_PORT=$value
    return 0
  done
}

install_self() {
  local source
  if [ -f "$0" ]; then
    source=$(readlink -f "$0" 2>/dev/null || printf '%s' "$0")
    if [ "$source" != "${INSTALL_DIR}/manager.sh" ]; then
      install -m 755 "$source" "${INSTALL_DIR}/manager.sh"
    fi
  fi
  if [ -L /usr/local/bin/termru-cloud ] || [ ! -e /usr/local/bin/termru-cloud ]; then
    ln -sfn "${INSTALL_DIR}/manager.sh" /usr/local/bin/termru-cloud
  else
    warn "/usr/local/bin/termru-cloud already exists and was left untouched"
  fi
}

preflight() {
  [ "$(uname -s)" = "Linux" ] || die "this manager supports Linux only"
  case "$(uname -m)" in
    x86_64 | amd64) ;;
    *)
      die "the published cloud image is linux/amd64 only; see https://github.com/Liwyd/termru/blob/main/docs/cloud/deployment.md#other-architectures for an ARM64 build"
      ;;
  esac
  local tool
  for tool in curl openssl sha256sum awk sed grep mktemp; do
    have "$tool" || die "required command '${tool}' is not installed"
  done
  local available
  available=$(df -Pk /opt 2>/dev/null | awk 'NR == 2 { print $4 }')
  if [ -n "$available" ] && [ "$available" -lt 524288 ]; then
    warn "less than 512 MB is free on /opt; the images and the database need more"
    confirm "Continue anyway?" n || return 1
  fi
  return 0
}

cmd_install() {
  local requested=${1:-} version had_env=0 had_compose=0

  preflight || return 0
  ensure_docker

  if [ -f "$ENV_FILE" ]; then
    had_env=1
  fi
  if [ -f "$COMPOSE_FILE" ]; then
    had_compose=1
  fi

  if [ "$had_env" -eq 1 ] && [ "$had_compose" -eq 1 ]; then
    info "An existing deployment was found in ${INSTALL_DIR}; its database password and settings are kept."
  fi

  config_load

  if [ -n "$requested" ]; then
    version=${requested#v}
    validate_version "$version"
  else
    if [ "$had_env" -eq 1 ] && [ "$had_compose" -eq 1 ] && [ -f "$CONFIG_FILE" ]; then
      version=$(env_get TERMRU_CLOUD_VERSION)
      if [ -z "$version" ]; then
        version=$(latest_version)
      fi
      if confirm "Update to the latest release instead of reinstalling?" y; then
        cmd_update
        return $?
      fi
      prompt version "Release version" "$version"
      version=${version#v}
      validate_version "$version"
    else
      version=$(latest_version)
      prompt version "Release version" "$version"
      version=${version#v}
      validate_version "$version"
    fi
  fi

  if [ "$had_env" -eq 0 ]; then
    choose_http_port
    choose_ssl_mode
  elif [ -f "$CONFIG_FILE" ]; then
    info "Keeping HTTPS mode '${SSL_MODE}' on port ${HTTP_PORT}."
  else
    # A manual deployment has no manager.conf: adopt its .env and ask only
    # for the network mode, so its database password keeps working.
    info "Adopting the existing .env in ${INSTALL_DIR}."
    local existing_port
    existing_port=$(env_get TERMRU_HTTP_PORT)
    if [ -n "$existing_port" ]; then
      HTTP_PORT=$existing_port
    fi
    choose_ssl_mode
  fi

  mkdir -p "$INSTALL_DIR"
  chmod 700 "$INSTALL_DIR"
  download_release "$version"

  if [ "$had_env" -eq 0 ]; then
    write_fresh_env "$(openssl rand -hex 32)"
    info "Saved SSH passwords can be backed up as encrypted data. Private keys and key passphrases are never included."
    if confirm "Enable encrypted saved-password backup?" y; then
      env_set TERMRU_PASSWORD_BACKUP_ENABLED true
    else
      env_set TERMRU_PASSWORD_BACKUP_ENABLED false
    fi
  fi
  ensure_env_defaults
  apply_network_mode
  config_save

  compose config -q
  step "Pulling Termru cloud ${version}"
  if ! pull_release_image "$version"; then
    die "the image of ${version} could not be pulled; check the release version and try again"
  fi
  env_set TERMRU_CLOUD_VERSION "$version"
  step "Starting the server"
  if ! compose up -d; then
    show_failure_logs
    die "the containers could not be started; inspect the logs above"
  fi

  if ! wait_ready; then
    if ! database_password_is_url_safe; then
      warn "the database password contains characters that break the database URL; rotating it"
      if ! rotate_database_password_internal; then
        show_failure_logs
        die "the database password could not be repaired"
      fi
    else
      show_failure_logs
      die "the server did not become ready"
    fi
  fi

  if [ "$SSL_MODE" = "nginx" ]; then
    if ! setup_nginx_ssl; then
      warn "HTTPS could not be configured; continuing with plain HTTP on port ${HTTP_PORT}"
      SSL_MODE="none"
      DOMAIN=""
      EMAIL=""
      config_save
      apply_network_mode
      compose up -d --no-deps app
      open_firewall_port "$HTTP_PORT"
      if ! wait_ready; then
        show_failure_logs
        die "the server did not become ready after switching to plain HTTP"
      fi
    fi
  else
    remove_managed_nginx
    remove_certbot_renewal
    open_firewall_port "$HTTP_PORT"
  fi

  install_self
  ok "The Termru cloud server is running"
  if [ "$had_env" -eq 0 ]; then
    create_account
  else
    info "Existing accounts are unchanged."
  fi
  print_access
}

rotate_database_password_internal() {
  local user new_password
  user=$(env_get POSTGRES_USER)
  user=${user:-termru}
  new_password=$(openssl rand -hex 32)
  if ! compose exec -T db psql -U "$user" -d postgres -v ON_ERROR_STOP=1 \
    -c "ALTER ROLE \"${user}\" WITH PASSWORD '${new_password}'"; then
    return 1
  fi
  env_set POSTGRES_PASSWORD "$new_password"
  compose up -d --no-deps app
  wait_ready
}

# --- uninstall --------------------------------------------------------------

cmd_uninstall() {
  local wipe="n" confirmation
  require_installed

  info "This removes the Termru cloud containers from ${INSTALL_DIR}."
  if ! confirm "Continue?" n; then
    return 0
  fi
  if confirm "Also delete the database volume, backups, configuration and the TLS setup?" n; then
    wipe="y"
  fi

  if [ "$wipe" = "y" ]; then
    printf 'Type "delete" to confirm permanent deletion: '
    read -r confirmation || die "input closed; nothing was changed"
    [ "$confirmation" = "delete" ] || {
      info "Uninstall cancelled."
      return 0
    }
    compose down -v --remove-orphans
    remove_managed_nginx
    remove_certbot_renewal
    if [ -n "$DOMAIN" ] && have certbot && [ -d "/etc/letsencrypt/live/${DOMAIN}" ]; then
      if confirm "Delete the Let's Encrypt certificate of ${DOMAIN}?" n; then
        certbot delete --cert-name "$DOMAIN" --non-interactive || true
      fi
    fi
    if [ -L /usr/local/bin/termru-cloud ]; then
      rm -f /usr/local/bin/termru-cloud
    fi
    cd /
    rm -rf "$INSTALL_DIR"
    ok "The deployment, its data and its configuration were deleted"
  else
    compose down --remove-orphans
    ok "The containers were removed"
    info "The database volume, backups and ${INSTALL_DIR} were kept."
  fi
}

# --- menu -------------------------------------------------------------------

pause_menu() {
  printf '\nPress Enter to continue...'
  read -r _ || true
}

interactive_menu() {
  config_load
  if ! is_installed; then
    info "No installation was found in ${INSTALL_DIR}."
    if confirm "Install the Termru cloud server now?" y; then
      cmd_install || true
    else
      return 0
    fi
  fi
  if ! is_installed; then
    return 0
  fi

  while true; do
    config_load
    local version
    version=$(env_get TERMRU_CLOUD_VERSION)
    printf '\n%sTermru cloud manager%s\n' "$C_BOLD" "$C_RESET"
    printf '  install: %s   version: %s   HTTPS: %s\n' "$INSTALL_DIR" "${version:-unknown}" "$SSL_MODE"
    cat <<'EOF'

  1) Status
  2) Create an account
  3) Configure HTTPS / domain
  4) Back up now
  5) Update to the latest release
  6) Show logs
  7) Rotate the database password
  8) Restore a backup
  9) Uninstall
  10) Quit
EOF
    local choice
    printf '\nSelection: '
    read -r choice || return 0
    case "$choice" in
      1) cmd_status ;;
      2) create_account ;;
      3) cmd_ssl || true ;;
      4) cmd_backup || true ;;
      5) cmd_update || true ;;
      6) cmd_logs || true ;;
      7) cmd_db_password || true ;;
      8) cmd_restore || true ;;
      9)
        cmd_uninstall || true
        if ! is_installed; then
          return 0
        fi
        ;;
      10 | q | Q | quit | exit) return 0 ;;
      *) warn "choose a number from 1 to 10" ;;
    esac
    pause_menu
  done
}

# --- entry point ------------------------------------------------------------

main() {
  local command=${1:-}
  case "$command" in
    "" )
      require_root
      if [ ! -t 0 ]; then
        usage
        exit 1
      fi
      interactive_menu
      ;;
    install)
      shift
      require_root
      cmd_install "${1:-}"
      ;;
    status)
      require_root
      cmd_status
      ;;
    account | create-account)
      require_root
      require_installed
      create_account
      ;;
    ssl)
      require_root
      cmd_ssl
      ;;
    backup)
      require_root
      cmd_backup
      ;;
    restore)
      shift
      require_root
      cmd_restore "${1:-}"
      ;;
    update)
      shift
      require_root
      cmd_update "${1:-}"
      ;;
    logs)
      shift
      require_root
      cmd_logs "${1:-}"
      ;;
    db-password | rotate-db-password)
      require_root
      cmd_db_password
      ;;
    uninstall)
      require_root
      cmd_uninstall
      ;;
    -h | --help | help)
      usage
      ;;
    -V | --version)
      printf 'termru-cloud-manager %s\n' "$MANAGER_VERSION"
      ;;
    *)
      die "unknown command '${command}'; run --help"
      ;;
  esac
}

case "${1:-}" in
  -h | --help | help | -V | --version)
    main "$@"
    ;;
  *)
    self_elevate "$@"
    main "$@"
    ;;
esac
