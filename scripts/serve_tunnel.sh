#!/usr/bin/env bash
# Start the multiuser viewer and expose it through a Cloudflare quick tunnel.
#
# Usage:
#   ./scripts/serve_tunnel.sh [extra viewer args...]
#
# Env:
#   PORT=8777        viewer + tunnel port
#   ALLOW_RUN=0      disable "Run new analysis" (no Docker needed)
#   BASIC_AUTH=u:p   add an outer HTTP gate in front of the login
#   LOG_DIR=...      log location (default: .caches/logs, gitignored)
#   REUSE=1          viewer already running: attach/report a tunnel, don't start it
#   RESTART=1        stop a running instance started by this script, then start fresh
set -euo pipefail

REPO_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

usage() {
  cat <<'EOF'
usage: ./scripts/serve_tunnel.sh [extra viewer args...]

Starts the multiuser viewer on 127.0.0.1 and exposes it via a Cloudflare
quick tunnel. Ctrl+C stops whatever this invocation started.

env:
  PORT=8777        viewer + tunnel port
  ALLOW_RUN=0      disable "Run new analysis" (no Docker needed)
  BASIC_AUTH=u:p   add an outer HTTP gate in front of the login
  LOG_DIR=...      log location (default: .caches/logs, gitignored)
  REUSE=1          reuse an already running viewer; only manage the tunnel
  RESTART=1        stop the existing instance (if this script started it),
                   then start a fresh viewer + tunnel

If the port is busy, the script prints the owning process and the current
public URL instead of failing silently. REUSE/RESTART refuse to touch a
process that is not this viewer.
EOF
}

case "${1:-}" in
  -h|--help) usage; exit 0 ;;
esac

if [[ -n "${REUSE:-}" && -n "${RESTART:-}" ]]; then
  echo "error: use only one of REUSE=1 / RESTART=1" >&2
  exit 1
fi

PORT="${PORT:-8777}"
LOG_DIR="${LOG_DIR:-$REPO_ROOT/.caches/logs}"
if [[ "$PORT" == "8777" ]]; then SUFFIX=""; else SUFFIX="-$PORT"; fi
VIEWER_LOG="$LOG_DIR/viewer$SUFFIX.log"
TUNNEL_LOG="$LOG_DIR/cloudflared$SUFFIX.log"
PID_FILE="$LOG_DIR/serve_tunnel$SUFFIX.pid"
TUNNEL_PID_FILE="$LOG_DIR/cloudflared$SUFFIX.pid"
URL_FILE="$LOG_DIR/tunnel$SUFFIX.url"
mkdir -p "$LOG_DIR"

command -v python3 >/dev/null 2>&1 || { echo "error: python3 not found" >&2; exit 1; }
command -v cloudflared >/dev/null 2>&1 || { echo "error: cloudflared not found" >&2; exit 1; }
[[ -s viewer/users.json ]] || {
  echo "error: viewer/users.json is missing or empty;" >&2
  echo "       cp viewer/users.example.json viewer/users.json and add accounts" >&2
  exit 1
}

port_busy() {
  (exec 3<>"/dev/tcp/127.0.0.1/$PORT") 2>/dev/null
}

# "pid<TAB>command line" of the listener on 127.0.0.1:$PORT, if readable.
port_owner() {
  local line pid
  command -v ss >/dev/null 2>&1 || return 0
  line="$(ss -ltnp "sport = :$PORT" 2>/dev/null | tail -n +2 | head -n1 || true)"
  [[ -z "$line" ]] && return 0
  pid="$(sed -n 's/.*pid=\([0-9][0-9]*\).*/\1/p' <<<"$line" | head -n1)"
  [[ -z "$pid" ]] && return 0
  printf '%s\t%s' "$pid" "$(ps -o args= -p "$pid" 2>/dev/null || true)"
}

is_viewer_cmd() {
  [[ "${1:-}" == *"-m viewer"* || "${1:-}" == *"viewer/__main__.py"* ]]
}

# Public URL advertised by this port's tunnel, from state file or log.
current_url() {
  local url=""
  if [[ -s "$URL_FILE" ]]; then
    url="$(<"$URL_FILE")"
  fi
  if [[ -z "$url" && -f "$TUNNEL_LOG" ]]; then
    url="$(grep -Eo 'https://[a-z0-9-]+\.trycloudflare\.com' "$TUNNEL_LOG" 2>/dev/null | tail -n1 || true)"
  fi
  printf '%s' "$url"
}

# PID of a cloudflared process already tunnelling this port.
find_tunnel_pid() {
  local pid
  for pid in $(pgrep -f 'cloudflared tunnel' 2>/dev/null || true); do
    [[ "$pid" == "$$" ]] && continue
    if [[ "$(ps -o args= -p "$pid" 2>/dev/null || true)" == *"http://127.0.0.1:$PORT"* ]]; then
      echo "$pid"
      return 0
    fi
  done
  return 0
}

show_conflict() {
  local owner pid="" cmd="" url parent
  owner="$(port_owner)"
  if [[ -n "$owner" ]]; then
    pid="${owner%%$'\t'*}"
    cmd="${owner#*$'\t'}"
  fi
  url="$(current_url)"
  {
    echo "error: port $PORT is already in use"
    if [[ -n "$pid" ]]; then
      echo "  process: $cmd (pid $pid)"
    else
      echo "  process: unknown (cannot read the socket owner)"
    fi
    echo "  local:   http://127.0.0.1:$PORT/"
    [[ -z "$url" ]] || echo "  public:  $url"
    echo
    if is_viewer_cmd "$cmd"; then
      echo "options:"
      echo "  REUSE=1      attach to the running viewer (or just report its URL)"
      echo "  RESTART=1    stop that instance, then start fresh"
      echo "  PORT=8788    run a second instance on another port"
      parent="$(ps -o ppid= -p "$pid" 2>/dev/null | tr -d ' ')"
      if [[ -n "$parent" ]] \
          && [[ "$(ps -o args= -p "$parent" 2>/dev/null || true)" == *"serve_tunnel.sh"* ]]; then
        echo "  kill $parent    stop the supervisor (viewer + tunnel)"
      fi
    else
      echo "refusing REUSE/RESTART: the listener is not this viewer."
      echo "options:"
      echo "  PORT=8788    run on another port"
      echo "  stop that process manually if it is stale"
    fi
  } >&2
}

# Stop an instance we own. Returns 0 once the port is free.
stop_existing() {
  local owner pid cmd parent target tunnel_pid i
  owner="$(port_owner)"
  pid="${owner%%$'\t'*}"
  cmd="${owner#*$'\t'}"
  is_viewer_cmd "$cmd" || return 1

  target=""
  if [[ -f "$PID_FILE" ]]; then
    local recorded
    recorded="$(<"$PID_FILE" 2>/dev/null || true)"
    if [[ -n "$recorded" ]] && kill -0 "$recorded" 2>/dev/null \
        && [[ "$(ps -o args= -p "$recorded" 2>/dev/null || true)" == *"serve_tunnel.sh"* ]]; then
      target="$recorded"
    fi
  fi
  if [[ -z "$target" ]]; then
    parent="$(ps -o ppid= -p "$pid" 2>/dev/null | tr -d ' ')"
    if [[ -n "$parent" ]] \
        && [[ "$(ps -o args= -p "$parent" 2>/dev/null || true)" == *"serve_tunnel.sh"* ]]; then
      target="$parent"
    fi
  fi

  if [[ -n "$target" ]]; then
    echo "stopping supervisor $target ..."
    kill -TERM "$target" 2>/dev/null || true
  else
    echo "stopping viewer $pid ..."
    kill -TERM "$pid" 2>/dev/null || true
    tunnel_pid="$(find_tunnel_pid)"
    [[ -z "$tunnel_pid" ]] || kill -TERM "$tunnel_pid" 2>/dev/null || true
  fi

  for i in $(seq 1 20); do
    port_busy || break
    sleep 0.5
  done
  if port_busy; then
    echo "warning: port $PORT is still busy; sending SIGKILL" >&2
    kill -KILL "$pid" 2>/dev/null || true
    [[ -z "$target" ]] || kill -KILL "$target" 2>/dev/null || true
    sleep 1
  fi

  rm -f "$PID_FILE" "$URL_FILE"
  ! port_busy
}

REUSE_MODE=0
if port_busy; then
  if [[ -n "${RESTART:-}" ]]; then
    if ! stop_existing; then
      show_conflict
      exit 1
    fi
  elif [[ -n "${REUSE:-}" ]]; then
    owner="$(port_owner)"
    pid="${owner%%$'\t'*}"
    cmd="${owner#*$'\t'}"
    if ! is_viewer_cmd "$cmd"; then
      show_conflict
      exit 1
    fi
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 \
      "http://127.0.0.1:$PORT/" 2>/dev/null || true)"
    if [[ "$code" == "000" ]]; then
      echo "error: the process on port $PORT is a viewer but does not answer HTTP" >&2
      exit 1
    fi
    tunnel_pid="$(find_tunnel_pid)"
    if [[ -n "$tunnel_pid" ]]; then
      url="$(current_url)"
      if [[ -n "$url" ]]; then
        printf 'viewer already running on http://127.0.0.1:%s/ (pid %s)\ntunnel already running (pid %s)\n  Public: %s\nnothing to start.\n' \
          "$PORT" "$pid" "$tunnel_pid" "$url"
        exit 0
      fi
      echo "warning: a tunnel for port $PORT is running but its URL is unknown;" >&2
      echo "         starting an additional tunnel." >&2
    fi
    REUSE_MODE=1
    echo "reusing the running viewer on http://127.0.0.1:$PORT/ (pid $pid)"
    if [[ "$#" -gt 0 ]]; then
      echo "warning: viewer args are ignored in REUSE mode: $*" >&2
    fi
  else
    show_conflict
    exit 1
  fi
fi

viewer_args=(--mode multi --data-root data --host 127.0.0.1 --port "$PORT")
[[ "${ALLOW_RUN:-1}" == "0" ]] || viewer_args+=(--allow-run)
[[ -z "${BASIC_AUTH:-}" ]] || viewer_args+=(--basic-auth "$BASIC_AUTH")

VIEWER_PID=""
TUNNEL_PID=""
STARTED_VIEWER=0
WROTE_PID_FILE=0
URL=""
cleanup() {
  trap - EXIT INT TERM
  echo
  echo "stopping ..."
  [[ -z "$TUNNEL_PID" ]] || kill "$TUNNEL_PID" 2>/dev/null || true
  if [[ "$STARTED_VIEWER" == 1 && -n "$VIEWER_PID" ]]; then
    kill "$VIEWER_PID" 2>/dev/null || true
  fi
  wait 2>/dev/null || true
  if [[ "$WROTE_PID_FILE" == 1 && -f "$PID_FILE" && "$(<"$PID_FILE")" == "$$" ]]; then
    rm -f "$PID_FILE"
  fi
  if [[ -n "$URL" && -f "$URL_FILE" && "$(<"$URL_FILE")" == "$URL" ]]; then
    rm -f "$URL_FILE"
  fi
  if [[ -n "$TUNNEL_PID" && -f "$TUNNEL_PID_FILE" && "$(<"$TUNNEL_PID_FILE")" == "$TUNNEL_PID" ]]; then
    rm -f "$TUNNEL_PID_FILE"
  fi
}
trap cleanup EXIT INT TERM

if [[ "$REUSE_MODE" == 0 ]]; then
  echo "starting viewer on http://127.0.0.1:$PORT ..."
  python3 -m viewer "${viewer_args[@]}" "$@" >"$VIEWER_LOG" 2>&1 &
  VIEWER_PID=$!
  STARTED_VIEWER=1
  echo "$$" >"$PID_FILE"
  WROTE_PID_FILE=1

  ready=0
  for _ in $(seq 1 40); do
    kill -0 "$VIEWER_PID" 2>/dev/null || {
      echo "viewer exited early:" >&2; tail -n 30 "$VIEWER_LOG" >&2; exit 1
    }
    if port_busy; then ready=1; break; fi
    sleep 0.5
  done
  [[ "$ready" == 1 ]] || {
    echo "viewer did not start listening on port $PORT:" >&2
    tail -n 30 "$VIEWER_LOG" >&2
    exit 1
  }
fi

echo "starting Cloudflare quick tunnel ..."
cloudflared tunnel --url "http://127.0.0.1:$PORT" --no-autoupdate >"$TUNNEL_LOG" 2>&1 &
TUNNEL_PID=$!
echo "$TUNNEL_PID" >"$TUNNEL_PID_FILE"

for _ in $(seq 1 60); do
  kill -0 "$TUNNEL_PID" 2>/dev/null || {
    echo "cloudflared exited early:" >&2; tail -n 40 "$TUNNEL_LOG" >&2; exit 1
  }
  URL="$(grep -Eo 'https://[a-z0-9-]+\.trycloudflare\.com' "$TUNNEL_LOG" 2>/dev/null | tail -n1 || true)"
  [[ -z "$URL" ]] || break
  sleep 0.5
done
[[ -n "$URL" ]] || {
  echo "could not read the quick-tunnel URL from $TUNNEL_LOG" >&2
  exit 1
}
echo "$URL" >"$URL_FILE"

cat <<EOF

  Local:   http://127.0.0.1:$PORT/
  Public:  $URL
  Logs:    $VIEWER_LOG
           $TUNNEL_LOG

  Sign in with an account from viewer/users.json.
  Press Ctrl+C to stop what this invocation started.
$( [[ "$REUSE_MODE" == 1 ]] && printf '  (the already-running viewer is left untouched)\n' )

EOF

# Exit (and clean up what we started) as soon as a child dies.
if [[ "$REUSE_MODE" == 1 ]]; then
  wait -n "$TUNNEL_PID"
else
  wait -n "$VIEWER_PID" "$TUNNEL_PID"
fi
