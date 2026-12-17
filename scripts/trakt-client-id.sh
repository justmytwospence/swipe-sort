# Sourced by scripts/local.sh (and its tests): the optional public Trakt client ID from the private state
# directory "$root". Malformed means stop, not "Trakt off". Same contract as src/server/config.ts:
# one line, case preserved, a trailing CR/LF tolerated, ^[A-Za-z0-9_-]{16,128}$ in the C locale.
# Never prints the ID.

declare -F die >/dev/null || die() {
  echo "local.sh: $*" >&2
  exit 1
}

trakt_client_id() {
  local f="$root/trakt-client-id" id=""
  if [ ! -e "$f" ] && [ ! -L "$f" ]; then
    echo "Trakt sign-in: off (no $f)"
    return 0
  fi
  if [ -L "$f" ]; then die "$f is a symlink; refusing to use it"; fi
  [ -f "$f" ] || die "$f is not a regular file"
  [ -O "$f" ] || die "$f is not owned by $(id -un)"
  IFS= read -r id <"$f" || [ -n "$id" ] || die "Invalid Trakt client ID. Copy the Client ID from your Trakt app."
  id="${id%$'\r'}"
  local LC_ALL=C
  [[ "$id" =~ ^[A-Za-z0-9_-]{16,128}$ ]] || die "Invalid Trakt client ID. Copy the Client ID from your Trakt app."
  export TRAKT_CLIENT_ID="$id"
  echo "Trakt sign-in: on"
}
