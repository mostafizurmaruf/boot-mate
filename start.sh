#!/usr/bin/env bash
# Starts the panel. Downloads whatever is missing into this folder; no root needed.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"

PORT="${PORT:-4500}"
export PORT
RUNTIME="$PWD/.runtime"
MIN_NODE=20
NODE_LINE=24

fetch() { # url file
  if command -v curl >/dev/null; then curl -fsSL --retry 2 -o "$2" "$1"
  elif command -v wget >/dev/null; then wget -qO "$2" "$1"
  else echo "Please install curl or wget first." >&2; exit 1; fi
}

node_ok() {
  command -v node >/dev/null && command -v npm >/dev/null &&
    [ "$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -ge "$MIN_NODE" ]
}

install_node() {
  case "$(uname -m)" in
    x86_64|amd64) arch=x64 ;;
    aarch64|arm64) arch=arm64 ;;
    *) echo "No automatic Node.js download for $(uname -m). Install Node.js $MIN_NODE+ and run this again." >&2; exit 1 ;;
  esac
  if [ -e /etc/alpine-release ]; then
    echo "On Alpine run this first: apk add nodejs npm" >&2; exit 1
  fi
  echo "Node.js $MIN_NODE+ not found. Downloading it into .runtime ..."
  base="https://nodejs.org/dist/latest-v$NODE_LINE.x"
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  fetch "$base/SHASUMS256.txt" "$tmp/sums"
  file="$(grep -o "node-v[0-9.]*-linux-$arch\.tar\.gz" "$tmp/sums" | head -1)"
  [ -n "$file" ] || { echo "Could not find a Node.js download." >&2; exit 1; }
  fetch "$base/$file" "$tmp/$file"
  (cd "$tmp" && grep " $file\$" sums | sha256sum -c - >/dev/null) || { echo "The Node.js download is damaged. Try again." >&2; exit 1; }
  rm -rf "$RUNTIME"
  mkdir -p "$RUNTIME"
  tar -xzf "$tmp/$file" -C "$RUNTIME" --strip-components=1
  rm -rf "$tmp"
  trap - EXIT
}

# ./start.sh --install: adds a "start" command for this user, so ./start.sh is not needed again.
if [ "${1:-}" = "--install" ]; then
  link="$HOME/.local/bin/start"
  if { [ -e "$link" ] || [ -L "$link" ]; } && [ "$(readlink -f "$link")" != "$PWD/start.sh" ]; then
    echo "$link already exists and belongs to something else. Nothing was changed." >&2; exit 1
  fi
  mkdir -p "$HOME/.local/bin"
  ln -sfn "$PWD/start.sh" "$link"
  echo 'Done. Type "start" in any folder to open the panel.'
  case ":$PATH:" in
    *":$HOME/.local/bin:"*) ;;
    *) echo 'First add this line to ~/.bashrc and open a new terminal:'; echo '  export PATH="$HOME/.local/bin:$PATH"' ;;
  esac
  exit 0
fi

open_browser() {
  if [ -z "${NO_OPEN:-}" ] && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] && command -v xdg-open >/dev/null; then
    xdg-open "http://localhost:$PORT" >/dev/null 2>&1 || true
  fi
}

# Already running: just open it.
page="$(mktemp)"
if fetch "http://localhost:$PORT/" "$page" 2>/dev/null && grep -q '<title>Server Panel</title>' "$page"; then
  rm -f "$page"
  echo "Already running: http://localhost:$PORT"
  open_browser
  exit 0
fi
rm -f "$page"

if ! node_ok; then
  export PATH="$RUNTIME/bin:$PATH"
  node_ok || install_node
  hash -r
fi

# Reinstall packages only when package-lock.json has changed (after git pull, for example).
if ! cmp -s package-lock.json node_modules/.installed-lock; then
  echo "Installing packages ..."
  npm ci --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error
  cp package-lock.json node_modules/.installed-lock
fi

(sleep 1; open_browser) &
exec node server.js
