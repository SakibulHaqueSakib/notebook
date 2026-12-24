#!/usr/bin/env bash
# android.sh build: the installable debug app, in release/notebook-debug.apk
# android.sh test:  (npm run android:test builds it first) installs that in an emulator without a window and drives it. Never touches a real phone.
# Needs Java 17 or later and the Android SDK (android/README.md says how to get it).
set -euo pipefail
cd "$(dirname "$0")/.."
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
export ANDROID_AVD_HOME="${ANDROID_AVD_HOME:-$ANDROID_HOME/avd}"
apk=release/notebook-debug.apk

if [ "$1" = build ]; then
  npx vite build --config vite.android.config.mts --logLevel warn
  mkdir -p release
  cp LICENSE THIRD-PARTY-LICENSES.txt out/android/web/
  (cd android && ./gradlew --quiet assembleDebug)
  cp android/build/outputs/apk/debug/*.apk "$apk"
  ls -l "$apk"
  exit
fi

[ -f "$apk" ] || { echo "Run npm run android:build first." >&2; exit 1; }
port=5580
export ANDROID_SERIAL="emulator-$port"
adb="$ANDROID_HOME/platform-tools/adb"
if ! "$adb" devices | grep -q "^$ANDROID_SERIAL"; then
  "$ANDROID_HOME/emulator/emulator" -avd notebook-test -port $port -no-window -no-audio -no-boot-anim \
    -no-snapshot -gpu swiftshader_indirect -cores 4 -memory 4096 >release/emulator.log 2>&1 &
  emulator=$!
  # Only the one started here.
  trap 'kill $emulator 2>/dev/null; wait $emulator 2>/dev/null || true; for _ in 1 2 3 4 5; do "$adb" devices | grep -q "^$ANDROID_SERIAL" || break; sleep 0.2; done' EXIT
  timeout 180 bash -c "until [ \"\$('$adb' shell getprop sys.boot_completed 2>/dev/null)\" = 1 ]; do sleep 1; done"
fi
"$adb" install -r "$apk" >/dev/null
npx playwright test --config playwright.android.config.ts
