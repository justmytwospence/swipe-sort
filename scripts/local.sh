#!/usr/bin/env bash
# Run SwipeSort against real Hardcover on this Mac, with a private, persistent PostgreSQL 17 cluster.
#
#   bash scripts/local.sh prepare   create/start the database (once) and apply migrations
#   bash scripts/local.sh start     prepare, then serve the production build on http://localhost:3000
#   bash scripts/local.sh status    database state and aggregate counts (no personal data)
#   bash scripts/local.sh stop      stop the database (stop the web server first)
#
# Hardcover credentials and the grant-encryption key material come from the Bitwarden item
# "BookswipeLocal" through aac-touchid; nothing secret is written to disk or passed in argv.
# Optional Trakt sign-in: put the app's public client ID (not a secret) in
# "$HOME/Library/Application Support/Bookswipe/trakt-client-id"; without it Trakt stays off.
set -euo pipefail
umask 077

cd "$(dirname "$0")/.."

bin=/opt/homebrew/opt/postgresql@17/bin
root="$HOME/Library/Application Support/Bookswipe"
data="$root/pg17"
sock="$root/run"
port=55432
origin="http://localhost:3000"

usage() {
  echo "usage: bash scripts/local.sh {prepare|start|stop|status}" >&2
  exit 2
}

die() {
  echo "local.sh: $*" >&2
  exit 1
}

# Never let inherited settings point migrations or the server somewhere else.
unset PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER PGPASSWORD PGPASSFILE PGSERVICE PGSERVICEFILE PGSSLMODE PGOPTIONS
unset DATABASE_URL_UNPOOLED BOOKSWIPE_TEST_MODE BOOKSWIPE_TEST_PROVIDER BOOKSWIPE_TEST_TRAKT TRAKT_CLIENT_ID TAKEDOWN_EMAIL

check_tools() {
  local t
  for t in initdb pg_ctl postgres psql createdb; do
    [ -x "$bin/$t" ] || die "missing $bin/$t (brew install postgresql@17)"
  done
  "$bin/postgres" --version | grep -q 'PostgreSQL) 17\.' || die "$bin/postgres is not PostgreSQL 17"
  command -v node >/dev/null || die "node is not on PATH"
  command -v pnpm >/dev/null || die "pnpm is not on PATH"
}

# A private directory we own: not a symlink, mode 700.
private_dir() {
  local d="$1"
  if [ -L "$d" ]; then die "$d is a symlink; refusing to use it"; fi
  if [ -e "$d" ]; then
    [ -d "$d" ] || die "$d exists and is not a directory"
    [ -O "$d" ] || die "$d is not owned by $(id -un)"
  else
    mkdir -p "$d"
  fi
  chmod 700 "$d"
}

db_running() {
  "$bin/pg_ctl" -D "$data" status >/dev/null 2>&1
}

psql_admin() {
  "$bin/psql" -X -v ON_ERROR_STOP=1 -At -h "$sock" -p "$port" -d postgres "$@"
}

database_url() {
  node -e 'process.stdout.write(`postgresql:///bookswipe?host=${encodeURIComponent(process.argv[1])}&port=${process.argv[2]}`)' "$sock" "$port"
}

prepare() {
  check_tools
  private_dir "$root"
  private_dir "$sock"
  if [ -L "$data" ]; then die "$data is a symlink; refusing to use it"; fi

  if [ ! -e "$data/PG_VERSION" ]; then
    if [ -e "$data" ] && [ -n "$(ls -A "$data")" ]; then
      die "$data is not empty but holds no cluster; refusing to touch it"
    fi
    echo "Initializing the SwipeSort database cluster in $data"
    "$bin/initdb" -D "$data" --encoding=UTF8 --locale=C --auth-local=peer --auth-host=reject >/dev/null
  fi
  [ -O "$data" ] || die "$data is not owned by $(id -un)"
  [ "$(cat "$data/PG_VERSION")" = "17" ] || die "$data is not a PostgreSQL 17 cluster"
  chmod 700 "$data"

  if ! db_running; then
    echo "Starting the SwipeSort database"
    "$bin/pg_ctl" -D "$data" -l "$root/postgres.log" -o "-c listen_addresses='' -k '$sock' -p $port" -w start >/dev/null
  fi

  local actual
  actual="$(psql_admin -c 'SHOW data_directory')"
  [ "$(cd "$actual" && pwd -P)" = "$(cd "$data" && pwd -P)" ] || die "the server on $sock:$port is not the SwipeSort cluster"

  if [ "$(psql_admin -c "SELECT 1 FROM pg_database WHERE datname = 'bookswipe'")" != "1" ]; then
    "$bin/createdb" -h "$sock" -p "$port" bookswipe
  fi

  DATABASE_URL="$(database_url)"
  export DATABASE_URL
  pnpm --silent db:migrate
}

status() {
  check_tools
  if [ ! -e "$data/PG_VERSION" ]; then
    echo "database: not initialized ($data)"
    return 0
  fi
  if ! db_running; then
    echo "database: stopped ($data)"
    return 0
  fi
  echo "database: running ($data, socket only)"
  "$bin/psql" -X -v ON_ERROR_STOP=1 -At -F ': ' -h "$sock" -p "$port" -d bookswipe <<'SQL'
SELECT 'accounts', count(*)::text FROM accounts
UNION ALL SELECT 'synced accounts', count(*)::text FROM accounts WHERE last_synced_at IS NOT NULL
UNION ALL SELECT 'accounts needing reconnect', count(*)::text FROM accounts WHERE grant_lost
UNION ALL SELECT 'library books', count(*)::text FROM library
UNION ALL SELECT 'shelves', count(*)::text FROM shelves
UNION ALL SELECT 'events', count(*)::text FROM events
UNION ALL SELECT 'latest sync', coalesce((SELECT phase FROM sync_runs ORDER BY started_at DESC LIMIT 1), 'none');
SQL
}

stop() {
  check_tools
  if [ -e "$data/PG_VERSION" ] && db_running; then
    if lsof -nP -iTCP:3000 -sTCP:LISTEN >/dev/null 2>&1; then
      die "something still listens on port 3000; stop the SwipeSort web server first"
    fi
    "$bin/pg_ctl" -D "$data" -m fast -w stop >/dev/null
    echo "database: stopped"
  else
    echo "database: not running"
  fi
}

# Optional public Trakt client ID from the private state directory. Malformed means stop, not "Trakt off".
trakt_client_id() {
  local f="$root/trakt-client-id" id
  if [ ! -e "$f" ] && [ ! -L "$f" ]; then
    echo "Trakt sign-in: off (no $f)"
    return 0
  fi
  if [ -L "$f" ]; then die "$f is a symlink; refusing to use it"; fi
  [ -f "$f" ] || die "$f is not a regular file"
  [ -O "$f" ] || die "$f is not owned by $(id -un)"
  id="$(tr -d '[:space:]' <"$f")"
  [[ "$id" =~ ^[0-9a-f]{64}$ ]] || die "$f must contain only the 64-character Trakt client ID (lowercase hex)"
  export TRAKT_CLIENT_ID="$id"
  echo "Trakt sign-in: on"
}

start() {
  [ -f .next/BUILD_ID ] || die "no production build; run pnpm build first"
  if lsof -nP -iTCP:3000 -sTCP:LISTEN >/dev/null 2>&1; then die "port 3000 is already in use"; fi
  command -v aac-touchid >/dev/null || die "aac-touchid is not installed"
  prepare
  local item="BookswipeLocal"
  # A nonsecret vault item id may pin the item when its name is ambiguous.
  if [ -f "$root/vault-item" ]; then item="$(tr -d '[:space:]' <"$root/vault-item")"; fi
  trakt_client_id
  export APP_ORIGIN="$origin"
  export NODE_ENV=production
  exec aac-touchid run --agent "pi · swipe-sort" --reason "Run local SwipeSort with Hardcover" \
    --env "HARDCOVER_CLIENT_ID=bw://$item#field:HARDCOVER_CLIENT_ID" \
    --env "HARDCOVER_CLIENT_SECRET=bw://$item#field:HARDCOVER_CLIENT_SECRET" \
    --env "BOOKSWIPE_KEY_MATERIAL=bw://$item" \
    -- node scripts/serve-local.mjs
}

[ $# -eq 1 ] || usage
case "$1" in
  prepare) prepare ;;
  start) start ;;
  stop) stop ;;
  status) status ;;
  *) usage ;;
esac
