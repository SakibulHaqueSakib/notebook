#!/usr/bin/env bash
# Install, run, upgrade and remove the .deb in a throwaway Ubuntu 24.04 container.
# Needs docker and `npm run dist` first. SHOTS=<folder> keeps the two screenshots.
set -euo pipefail
cd "$(dirname "$0")/.."

name=$(node -p "require('./scripts/names.cjs').productName")
cli=$(node -p "require('./scripts/names.cjs').deb.packageName")
old=$(node -p "require('./package.json').version")
new=$(node -p "require('./package.json').version.replace(/\d+$/, n => +n + 1)")
tmp=$(mktemp -d)
box=$cli-deb-test-$$
trap 'docker rm -f "$box" >/dev/null 2>&1 || true; rm -rf "$tmp"' EXIT

echo "== every shipped package is in THIRD-PARTY-LICENSES.txt"
node_modules/.bin/asar list release/linux-unpacked/resources/app.asar |
  sed -nE 's#.*/node_modules/((@[^/]+/)?[^/]+)/package\.json$#\1#p' | sort -u |
  while read -r pkg; do grep -q "^$pkg [0-9]" THIRD-PARTY-LICENSES.txt || { echo "FAIL: $pkg is not listed"; exit 1; }; done

echo "== build $new to upgrade to"
node_modules/.bin/electron-builder --linux deb --publish never \
  -c.extraMetadata.version="$new" -c.directories.output="$tmp/new" >"$tmp/build.log" 2>&1 || { tail -20 "$tmp/build.log"; exit 1; }

# SYS_ADMIN lets Chromium build its sandbox inside the container.
docker run -d --name "$box" --cap-add SYS_ADMIN \
  -v "$PWD/release/$cli-$old-amd64.deb:/debs/old.deb:ro" -v "$tmp/new/$cli-$new-amd64.deb:/debs/new.deb:ro" \
  ubuntu:24.04 sleep 1800 >/dev/null

docker exec -i "$box" bash -s -- "$name" "$cli" "$new" <<'INSIDE'
set -euo pipefail
NAME=$1 CLI=$2 NEW=$3
APP="/opt/$NAME"
# The state folder name is fixed in src/node/files.ts.
STATE=/home/tester/.local/state/thesis-desk
export DEBIAN_FRONTEND=noninteractive
step() { echo "== $*"; }
fail() { echo "FAIL: $*"; exit 1; }
install() { apt-get install -y -qq "$@" >/tmp/apt.log 2>&1 || { tail -20 /tmp/apt.log; fail "apt-get install $*"; }; }
as() { su - tester -c "$1"; }

step 'install with only what the package declares'
apt-get update -qq
install --no-install-recommends /debs/old.deb
missing=$(find "$APP" -maxdepth 1 -type f -exec ldd {} \; 2>/dev/null | grep 'not found' || true)
[ -z "$missing" ] || fail "missing libraries: $missing"
for file in LICENSES.chromium.html resources/THIRD-PARTY-LICENSES.txt resources/LICENSE resources/apparmor-profile; do
  [ -s "$APP/$file" ] || fail "$file is not installed"
done
ls /usr/share/icons/hicolor/*/apps/"$CLI".png | wc -l | xargs echo 'icon sizes installed:'

step 'AppArmor profile is put in place and parses'
install xvfb xauth apparmor procps
# A container has no AppArmor. Pretend it is on, in a chroot: the profile is copied but never loaded.
# The real tools are replaced, because apt runs package scripts with its own PATH.
ln -sf /bin/true "$(command -v apparmor_status)"
ln -sf /bin/true /usr/bin/ischroot
install --reinstall /debs/old.deb
cmp "/etc/apparmor.d/$CLI" "$APP/resources/apparmor-profile" || fail 'profile not installed'
apparmor_parser --skip-kernel-load --debug "/etc/apparmor.d/$CLI" >/dev/null 2>&1 || fail 'profile does not parse'

useradd -m tester
step 'command line and MCP, as a normal user'
as "$CLI --help" | grep -q "Usage: $CLI COMMAND" || fail '--help'
cat >/tmp/mcp.in <<'JSON'
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"test","version":"1"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/list"}
JSON
as "(cat /tmp/mcp.in; sleep 5) | timeout 30 $CLI mcp" >/tmp/mcp.out || true
grep -q '"add_thought"' /tmp/mcp.out || fail 'mcp did not list its tools'

step 'a desk with a note and settings'
as "mkdir -p Desk $STATE
  printf '{\"version\":1,\"id\":\"testdesk\"}' > Desk/desk.json
  printf -- '- [ ] Invented task\n' > Desk/Tasks.md
  printf '{\"folder\":\"/home/tester/Desk\",\"setupDone\":true,\"agentAccess\":\"write\",\"theme\":\"light\"}' > $STATE/settings.json"
printf '%s\n' "$CLI add_thought '{\"title\":\"Invented thought\",\"body\":\"Keep me.\"}' --json" >/tmp/add.sh
as 'sh /tmp/add.sh' | grep -q '"ok":true' || fail 'add_thought'
snapshot() { (cd /home/tester && find Desk "$STATE/settings.json" -type f -print0 | sort -z | xargs -0 sha256sum); }

# Reads the window through Chromium's debugging port, using the app's own Node.
cat >/tmp/look.mjs <<'JS'
import { writeFileSync } from 'node:fs';
const [want, shot] = process.argv.slice(2);
const sleep = ms => new Promise(done => setTimeout(done, ms));
let page;
for (let i = 0; i < 60 && !page; i++, await sleep(500)) {
  page = await fetch('http://127.0.0.1:9333/json/list').then(r => r.json()).then(all => all.find(t => t.type === 'page'), () => null);
}
const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise(done => { socket.onopen = done; });
let last = 0;
const call = (method, params) => new Promise(done => {
  const id = ++last;
  socket.addEventListener('message', function on(event) {
    const reply = JSON.parse(event.data);
    if (reply.id === id) { socket.removeEventListener('message', on); done(reply.result); }
  });
  socket.send(JSON.stringify({ id, method, params }));
});
let text = '';
for (let i = 0; i < 40 && !text.includes(want); i++, await sleep(500)) {
  text = (await call('Runtime.evaluate', { expression: 'document.body.innerText' })).result.value;
}
if (!text.includes(want)) { console.error(text); process.exit(1); }
writeFileSync(shot, Buffer.from((await call('Page.captureScreenshot', {})).data, 'base64'));
process.exit(0);
JS
window_check() {
  as "xvfb-run -a $CLI --remote-debugging-port=9333 >/tmp/gui-$1.log 2>&1 &"
  as "ELECTRON_RUN_AS_NODE=1 '$APP/$CLI' /tmp/look.mjs 'Invented thought' /tmp/$1.png" || { cat "/tmp/gui-$1.log"; fail "window ($1)"; }
  renderer=$(pgrep -u tester -f -- '--type=renderer' | head -1)
  grep -q '^Seccomp:[[:space:]]*2' "/proc/$renderer/status" || fail 'renderer has no seccomp filter'
  awk '/^NSpid:/ { exit !(NF > 2) }' "/proc/$renderer/status" || fail 'renderer is not in its own process space'
  ! pgrep -u tester -f -- '--no-sandbox' >/dev/null || fail 'something runs with --no-sandbox'
  pkill -u tester || true
  sleep 2
}

step 'the window opens with the sandbox on'
window_check old
snapshot >/tmp/before

step "upgrade to $NEW keeps settings and notes"
install /debs/new.deb
[ "$(dpkg-query -W -f='${Version}' "$CLI")" = "$NEW" ] || fail 'version did not change'
snapshot | diff /tmp/before - || fail 'the upgrade changed files'
as "$CLI list_tasks --json" | grep -q 'Invented task' || fail 'new version does not read the desk'
window_check new
snapshot | diff /tmp/before - || fail 'opening the new version changed files'

step 'a desk made by a newer version is refused'
printf '{"version":2,"id":"testdesk"}' >/home/tester/Desk/desk.json
snapshot >/tmp/newer
as "$CLI list_tasks --json" >/tmp/newer.cli || true
grep -q 'made by a newer version' /tmp/newer.cli || { cat /tmp/newer.cli; fail 'command line message'; }
as "timeout 15 xvfb-run -a $CLI" >/tmp/newer.gui 2>&1 || true
pkill -u tester || true
grep -q 'made by a newer version' /tmp/newer.gui || { cat /tmp/newer.gui; fail 'window message'; }
snapshot | diff /tmp/newer - || fail 'the refused desk was changed'
printf '{"version":1,"id":"testdesk"}' >/home/tester/Desk/desk.json

step 'removing the app leaves notes and settings'
for how in remove purge; do
  apt-get "$how" -y -qq "$CLI" >/tmp/apt.log 2>&1 || fail "apt-get $how"
done
[ ! -e "$APP" ] || fail "$APP is still there"
[ ! -e "/usr/bin/$CLI" ] && [ ! -L "/usr/bin/$CLI" ] || fail 'command is still there'
[ ! -e "/usr/share/applications/$CLI.desktop" ] || fail 'menu entry is still there'
[ ! -e "/etc/apparmor.d/$CLI" ] || fail 'AppArmor profile is still there'
snapshot | diff /tmp/before - || fail 'removal changed files'
[ -d "/home/tester/.config/$NAME" ] || fail 'window state is gone'
step 'all passed'
INSIDE

if [ -n "${SHOTS:-}" ]; then
  docker cp "$box:/tmp/old.png" "$SHOTS/deb-old.png"
  docker cp "$box:/tmp/new.png" "$SHOTS/deb-new.png"
fi
