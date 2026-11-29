#!/bin/bash
# JM Remote installer for the Mac mini. Double-click this file.
# Installs to ~/jm-remote, starts JM Remote now and every time you log in,
# and restarts it if it ever stops. Run it again any time to update.
set -euo pipefail

SRC="$(cd "$(dirname "$0")" && pwd)"
DEST="$HOME/jm-remote"
LABEL="com.jmmedia.remote"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

bold() { printf "\033[1m%s\033[0m\n" "$*"; }
say() { printf "\n\033[1;34m▸ %s\033[0m\n" "$*"; }

clear || true
bold "JM Remote installer"

if [ ! -f "$SRC/config.json" ]; then
  echo "config.json is missing from this folder. Ask Claude to send it again, then rerun this installer."
  read -n 1 -s -r -p "Press any key to close."; exit 1
fi

say "Copying files to $DEST"
mkdir -p "$DEST"
rsync -a --exclude "node_modules" --exclude "Install JM Remote.command" "$SRC/" "$DEST/"
chmod 600 "$DEST/config.json"

say "Checking Node.js"
export PATH="$HOME/jm-agent/runtime/node/bin:$DEST/runtime/node/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
NODE_OK=0
if command -v node >/dev/null 2>&1; then
  MAJOR=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
  [ "$MAJOR" -ge 20 ] && NODE_OK=1
fi
if [ "$NODE_OK" -ne 1 ]; then
  echo "Installing a private copy of Node.js 22 (no admin password needed)…"
  ARCH=$(uname -m); [ "$ARCH" = "arm64" ] || ARCH="x64"
  SUMS=$(curl -fsSL https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt)
  FILE=$(printf '%s\n' "$SUMS" | awk -v want="darwin-$ARCH.tar.gz" 'index($2, want) && substr($2, length($2)-length(want)+1) == want && !f {print $2; f=1}')
  mkdir -p "$DEST/runtime"
  curl -fsSL "https://nodejs.org/dist/latest-v22.x/$FILE" -o "$DEST/runtime/node.tgz"
  rm -rf "$DEST/runtime/node" && mkdir -p "$DEST/runtime/node"
  tar -xzf "$DEST/runtime/node.tgz" -C "$DEST/runtime/node" --strip-components 1
  rm "$DEST/runtime/node.tgz"
fi
echo "Using $(command -v node) ($(node -v))"

say "Installing JM Remote (downloads about 100 MB the first time)"
cd "$DEST"
npm install --omit=dev --no-audit --no-fund --loglevel=error
# Newer Electron versions download the app itself in a separate step.
echo "Downloading Electron…"
node node_modules/electron/install.js
ELECTRON="$DEST/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"
[ -x "$ELECTRON" ] || { echo "The download didn't finish. Check the internet connection and run this again."; read -n 1 -s -r -p "Press any key to close."; exit 1; }

say "Setting JM Remote to start at login"
mkdir -p "$HOME/Library/LaunchAgents" "$DEST/logs"
cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$ELECTRON</string><string>$DEST</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>$DEST/logs/out.log</string>
  <key>StandardErrorPath</key><string>$DEST/logs/err.log</string>
</dict></plist>
PL
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
launchctl kickstart -k "gui/$(id -u)/$LABEL" 2>/dev/null || true

say "Done"
cat <<'MSG'
JM Remote is running (look for the screen icon in the menu bar).

One-time setup in the JM Remote window:
  1. Screen Recording: click "Open settings" and turn on "Electron".
  2. Accessibility: click "Allow", then turn on "Electron".
  3. Quit JM Remote from the menu bar icon. It restarts by itself in a few seconds.
  4. Click "Pair a phone" and enter the code on your iPhone.

The first time you type from your phone, macOS asks to let "Electron"
control "System Events". Click OK.
MSG
read -n 1 -s -r -p "Press any key to close."
