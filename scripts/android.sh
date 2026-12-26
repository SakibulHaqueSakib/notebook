#!/usr/bin/env bash
# android.sh build:   the installable debug app, in release/notebook-debug.apk
# android.sh release: the release APK, signed if ANDROID_KEYSTORE_* are set, in release/notebook-<version>.apk
# android.sh test:    (npm run android:test builds it first) installs that in an emulator without a window and drives it. Never touches a real phone. More words go to Playwright: `test online.spec` runs that file only.
# Needs Java 17 or later and the Android SDK (android/README.md says how to get it).
set -euo pipefail
cd "$(dirname "$0")/.."
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
export ANDROID_AVD_HOME="${ANDROID_AVD_HOME:-$ANDROID_HOME/avd}"
apk=release/notebook-debug.apk

prepare_web() {
  # The build tools for the page have no business with the signing key.
  env -u ANDROID_KEYSTORE_BASE64 -u ANDROID_KEYSTORE_PASSWORD -u ANDROID_KEY_ALIAS -u ANDROID_KEY_PASSWORD \
    npx vite build --config vite.android.config.mts --logLevel warn
  mkdir -p release
  cp LICENSE THIRD-PARTY-LICENSES.txt out/android/web/
}

# What the finished app may ask Android for: what reminders need, and the network only with a OneDrive client ID.
check_permissions() {
  local tools asks wanted online=""
  tools=$(ls -d "$ANDROID_HOME"/build-tools/* | tail -1)
  [ -z "$(tr -d '[:space:]' <<<"${VITE_NOTEBOOK_ONEDRIVE_CLIENT_ID:-}")" ] || online=yes
  wanted=$({
    [ -z "$online" ] || echo "uses-permission: name='android.permission.INTERNET'"
    echo "uses-permission: name='android.permission.POST_NOTIFICATIONS'"
    echo "uses-permission: name='android.permission.RECEIVE_BOOT_COMPLETED'"
    echo "uses-permission: name='android.permission.SCHEDULE_EXACT_ALARM' maxSdkVersion='32'"
    echo "uses-permission: name='android.permission.USE_EXACT_ALARM'"
  } | LC_ALL=C sort)
  asks=$("$tools/aapt2" dump permissions "$1" | grep permission: | LC_ALL=C sort || true)
  [ "$asks" = "$wanted" ] || { echo "$1 asks for: ${asks:-nothing}. It should ask for: $wanted." >&2; exit 1; }
  # Net.java and what belongs to it are not in there either.
  [ -n "$online" ] || [ "$(unzip -p "$1" 'classes*.dex' | grep -ac 'HttpURLConnection')" = 0 ] || { echo "$1 has code for the network." >&2; exit 1; }
}

if [ "$1" = build ]; then
  prepare_web
  # The tests also need what goes online (online.spec.ts), but not an account in the page: it would take their answers.
  if [[ "${npm_lifecycle_event:-}" = android:test ]]; then
    export VITE_NOTEBOOK_ONEDRIVE_CLIENT_ID="${VITE_NOTEBOOK_ONEDRIVE_CLIENT_ID:-emulator-test}"
  fi
  (cd android && ./gradlew --quiet assembleDebug)
  cp android/build/outputs/apk/debug/*.apk "$apk"
  check_permissions "$apk"
  ls -l "$apk"
  exit
fi

if [ "$1" = release ]; then
  trap 'rm -f android/build/tmp/release-signing.jks' EXIT
  prepare_web
  (cd android && ./gradlew --quiet assembleRelease)
  version=$(node -p "JSON.parse(require('node:fs').readFileSync('package.json','utf8')).version")
  if [ -f android/build/outputs/apk/release/notebook-release.apk ]; then
    out="release/notebook-${version}.apk"
    cp android/build/outputs/apk/release/notebook-release.apk "$out"
  else
    out="release/notebook-${version}-unsigned.apk"
    cp android/build/outputs/apk/release/*-unsigned.apk "$out"
  fi
  check_permissions "$out"
  # The tests' own server may be reached by the debug app only.
  if [ "$(unzip -p "$out" 'classes*.dex' | grep -ac '10\.0\.2\.2')" != 0 ]; then
    echo "The release app knows the test server." >&2
    exit 1
  fi
  ls -l "$out"
  exit
fi

[ -f "$apk" ] || { echo "Run npm run android:build first." >&2; exit 1; }
port=5580
export ANDROID_SERIAL="emulator-$port"
adb="$ANDROID_HOME/platform-tools/adb"
# adb leaves a server behind that goes on looking for USB devices. End it if it was started here and no one else uses it.
emulator=""
adb_server() { (exec 3<>"/dev/tcp/127.0.0.1/${ANDROID_ADB_SERVER_PORT:-5037}") 2>/dev/null; }
adb_server && had_server=1 || had_server=""
finish() {
  if [ -n "$emulator" ]; then
    # Only the one started here.
    kill "$emulator" 2>/dev/null || true
    wait "$emulator" 2>/dev/null || true
    for _ in 1 2 3 4 5; do "$adb" devices | grep -q "^$ANDROID_SERIAL" || break; sleep 0.2; done
  fi
  [ -n "$had_server" ] || "$adb" devices | tail -n +2 | grep -q . || "$adb" kill-server || true
}
trap finish EXIT
if ! "$adb" devices | grep -q "^$ANDROID_SERIAL"; then
  "$ANDROID_HOME/emulator/emulator" -avd notebook-test -port $port -no-window -no-audio -no-boot-anim \
    -no-snapshot -gpu swiftshader_indirect -cores 4 -memory 4096 >release/emulator.log 2>&1 &
  emulator=$!
  timeout 400 bash -c "until [ \"\$('$adb' shell getprop sys.boot_completed 2>/dev/null)\" = 1 ]; do sleep 1; done"
fi
"$adb" install -r "$apk" >/dev/null
npx playwright test --config playwright.android.config.ts "${@:2}"
