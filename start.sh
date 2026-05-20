#!/usr/bin/env bash
# Pentheon-Chat launcher — start the local web UI for the Claude CLI.
# Usage:
#   ./pentheon-chat               # foreground, port 8765
#   PORT=9000 ./pentheon-chat     # custom port
#   VENV_DIR=.myenv ./pentheon-chat
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
cd "$HERE"

if ! command -v claude >/dev/null 2>&1; then
  echo "error: 'claude' CLI not on PATH — install Claude Code first." >&2
  exit 1
fi

VENV="${VENV_DIR:-.venv}"
PORT="${PORT:-8765}"
HOST="${HOST:-127.0.0.1}"

# Find a python3.11+ to bootstrap a venv if needed.
pick_python() {
  for p in python3.13 python3.12 python3.11 python3; do
    if command -v "$p" >/dev/null 2>&1; then
      if "$p" -c 'import sys; raise SystemExit(0 if sys.version_info >= (3,11) else 1)' 2>/dev/null; then
        echo "$p"
        return 0
      fi
    fi
  done
  return 1
}

if [ ! -d "$VENV" ]; then
  PY="$(pick_python)" || { echo "error: need python3.11+; none found." >&2; exit 1; }
  echo "→ creating venv at $VENV  (using $PY)"
  "$PY" -m venv "$VENV"
fi

# Install / refresh deps quietly.
"$VENV/bin/pip" install -q --upgrade pip >/dev/null 2>&1 || true
# After install, the bundle's requirements.txt is renamed to pentheon-chat.requirements.txt
# in the project root; fall back to the legacy name if present.
if   [ -f pentheon-chat.requirements.txt ]; then REQ=pentheon-chat.requirements.txt
elif [ -f requirements.txt ];               then REQ=requirements.txt
else echo "error: no requirements file found"; exit 1
fi
"$VENV/bin/pip" install -q -r "$REQ"

echo "→ Pentheon-Chat starting on http://$HOST:$PORT"
exec "$VENV/bin/python" -m uvicorn web_chat.backend:app --host "$HOST" --port "$PORT"
