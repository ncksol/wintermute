#!/bin/bash
# App boot smoke check. Runs inside the eval container (docker run --rm).
# Downloads the pinned App .deb, verifies its sha256, installs it, deletes the .deb,
# boots the App headless with no credential until its WS control port and runtime
# CLI are up, then stops it. No account, no Copilot token, no model calls.
set -euo pipefail

read -r APP_VERSION SHA256 APP_URL < <(
  node - /drv/app-pin.json "$(dpkg --print-architecture)" <<'JS'
const fs = require('node:fs');
const pin = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const release = pin[process.argv[3]];
if (!release || !/^[a-f0-9]{64}$/.test(release.sha256) ||
    !/^https:\/\/github\.com\/github\/app\/releases\/download\/\S+$/.test(release.url) ||
    !/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(pin.version)) throw new Error('Unsupported architecture or invalid App pin');
console.log(pin.version, release.sha256, release.url);
JS
)
ASSET="${APP_URL##*/}"

E=/run/eval
mkdir -p "$E/home" "$E/copilot" "$E/dl"
export HOME="$E/home" COPILOT_HOME="$E/copilot"
export XDG_CACHE_HOME="$HOME/.cache" XDG_CONFIG_HOME="$HOME/.config" XDG_DATA_HOME="$HOME/.local/share"
unset GITHUB_TOKEN GH_TOKEN COPILOT_GITHUB_TOKEN
DEB="$E/dl/$ASSET"
APP_PID=""

cleanup() {
  [ -n "$APP_PID" ] && kill -TERM -- "-$APP_PID" 2>/dev/null || true
  rm -f "$DEB"
}
trap cleanup EXIT

t0=$(date +%s)
curl -fsSL --retry 3 --proto '=https' -o "$DEB" "$APP_URL"
echo "downloaded ${ASSET} v${APP_VERSION}: $(stat -c %s "$DEB") bytes in $(( $(date +%s) - t0 ))s"
echo "${SHA256}  ${DEB}" | sha256sum -c -
dpkg -i "$DEB" >/tmp/dpkg.log 2>&1 || { tail -20 /tmp/dpkg.log; exit 1; }
rm -f "$DEB"
echo "installed app package: $(dpkg-query -W -f='${Package} ${Version} ${Architecture}' github)"
[ ! -e "$DEB" ] && echo ".deb deleted after install"

t1=$(date +%s)
COPILOT_HEADLESS=1 COPILOT_DISABLE_ASK_MODE=1 WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1 \
  setsid xvfb-run -a -s '-screen 0 1280x1024x24' /usr/bin/github >"$E/boot.log" 2>&1 &
APP_PID=$!

find_cli() {
  local d
  for d in "$XDG_CACHE_HOME"/github-copilot-sdk/cli/*/; do
    [ -x "${d}copilot" ] && [ -e "${d}.copilot-cli.ok" ] && { echo "${d}copilot"; return 0; }
  done
  return 0
}

port=""; cli=""
for _ in $(seq 1 240); do
  if [ -z "$port" ] && [ -s "$COPILOT_HOME/run/ws.port" ] && [ -s "$COPILOT_HOME/run/ws.token" ]; then
    port="$(head -n1 "$COPILOT_HOME/run/ws.port" | tr -d '[:space:]')"
  fi
  [ -n "$cli" ] || cli="$(find_cli)"
  [ -n "$port" ] && [ -n "$cli" ] && break
  kill -0 "$APP_PID" 2>/dev/null || { echo "app exited early"; tail -30 "$E/boot.log"; exit 1; }
  sleep 1
done
[ -n "$port" ] || { echo "no ws.port after 240s"; tail -30 "$E/boot.log"; exit 1; }
echo "app headless backend listening on 127.0.0.1:${port} after $(( $(date +%s) - t1 ))s"
[ -n "$cli" ] || { echo "runtime CLI not ready after 240s"; tail -30 "$E/boot.log"; exit 1; }
echo "runtime ready: $(dirname "$cli" | xargs basename) ($(du -sh "$(dirname "$cli")" | cut -f1))"
"$cli" --version | head -1

# Open and close the WS control connection to show the API answers. The WS token
# is local to this throwaway container and is never printed.
WS_PORT="$port" WS_TOKEN="$(head -n1 "$COPILOT_HOME/run/ws.token" | tr -d '[:space:]')" node -e '
  const ws = new WebSocket(`ws://127.0.0.1:${process.env.WS_PORT}/?token=${encodeURIComponent(process.env.WS_TOKEN)}`);
  const t = setTimeout(() => { console.log("ws: timeout"); process.exit(2); }, 15000);
  ws.onopen = () => { console.log("ws: control connection opened"); clearTimeout(t); ws.close(); process.exit(0); };
  ws.onerror = () => { console.log("ws: error"); process.exit(1); };
'

echo "--- app log lines about the runtime ---"
grep -hiE 'runtime|bundled|download' "$COPILOT_HOME"/logs/*.log 2>/dev/null | grep -viE 'token' | head -15 || true

kill -TERM -- "-$APP_PID" 2>/dev/null || true
for _ in $(seq 1 20); do kill -0 "$APP_PID" 2>/dev/null || break; sleep 0.5; done
APP_PID=""
left=$(find / \( -path /proc -o -path /sys \) -prune -o -name 'GitHub-Copilot*.deb' -print 2>/dev/null | wc -l)
echo "app stopped; App .deb files left in the container: ${left}"
[ "$left" -eq 0 ]
echo "APP BOOT SMOKE: PASS"
