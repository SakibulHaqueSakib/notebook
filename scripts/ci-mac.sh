#!/usr/bin/env bash
# The macOS job of .github/workflows/ci.yml. Every step runs even if an earlier one failed, so one
# run of the few free Mac minutes shows all that is wrong. What it finds is left in ci-results/.
set -uo pipefail
cd "$(dirname "$0")/.."
out=$PWD/ci-results
mkdir -p "$out/shots"
failed=()
# `set -e` is off inside an `if`, so each step chains its commands with &&.
step() {
  local name=$1 start=$SECONDS
  shift
  echo "== $name"
  if "$@"; then
    echo "== ok: $name ($((SECONDS - start))s)"
  else
    echo "== FAILED: $name ($((SECONDS - start))s)"
    failed+=("$name")
  fi
}

machine() {
  sw_vers && uname -m &&
    # Why the lock fixes the zone for `ps`: the same process, two zones.
    TZ=UTC0 /bin/ps -p $$ -o lstart= && TZ=JST-9 /bin/ps -p $$ -o lstart=
}
# One more try: this machine is slow, and what only came late is named "flaky" in the log.
from_source() { npx electron-vite build && npx playwright test --max-failures=8 --retries=1 --output="$out/e2e-report"; }
installers() {
  (cd release && for f in *.dmg; do echo "$f  $(stat -f %z "$f") bytes  sha256 $(shasum -a 256 "$f" | cut -d' ' -f1)"; done) | tee "$out/installers.txt"
}

apps=$HOME/notebook-ci
# install <arch>: take the app out of the .dmg, as a user does.
install() {
  mkdir -p "$apps/$1" &&
    hdiutil attach release/notebook-*-"$1".dmg -nobrowse -readonly -mountpoint "$apps/dmg-$1" >/dev/null &&
    cp -R "$apps/dmg-$1/Notebook.app" "$apps/$1/" &&
    hdiutil detach "$apps/dmg-$1" >/dev/null
}
signature() {
  local app=$apps/$1/Notebook.app
  codesign -dv --verbose=2 "$app" 2>&1 | tee "$out/codesign-$1.txt" &&
    grep -q 'Signature=adhoc' "$out/codesign-$1.txt" &&
    codesign --verify --deep --strict --verbose=2 "$app" &&
    lipo -archs "$app/Contents/MacOS/Notebook" &&
    # Expected to say "rejected": not from an identified developer.
    { spctl --assess --type execute -vv "$app" || true; }
}
# packaged <arch> <playwright arguments>
packaged() {
  local arch=$1
  shift
  NOTEBOOK_TEST_BINARY=$apps/$arch/Notebook.app/Contents/MacOS/Notebook SHOTS=$out/shots \
    npx playwright test "$@" --output="$out/packaged-$arch-report"
}

step 'this machine' machine
step 'npm ci' npm ci
step 'check.sh' ./check.sh
step 'end-to-end, from source' from_source
step 'npm run dist' npm run dist
step 'installers' installers
step 'app from the arm64 .dmg' install arm64
step 'arm64 signature' signature arm64
step 'arm64 app: desk, quit, command line, MCP, menu, Dock' packaged arm64 packaged agents
step 'app from the x64 .dmg' install x64
step 'x64 signature' signature x64
# Under Rosetta, so this is not the same as a real Intel Mac.
# It translates on the first start, which can take minutes: the second try is quick.
# MCP starts many programs in a row, too slow there: the arm64 app is asked instead.
NOTEBOOK_SLOW=1 step 'x64 app under Rosetta: first run' packaged x64 packaged -g 'first run makes' --timeout=420000 --retries=1

echo "failed steps: ${failed[*]:-none}"
[ ${#failed[@]} -eq 0 ]
