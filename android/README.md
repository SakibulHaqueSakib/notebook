# The Android app

A window (`MainActivity.java`) with the same screens as the desktop, and a few plain file calls
(`Bridge.java`); `Copies.java` fetches and hands out ZIP copies of the desk through Android's file
picker and share sheet. The desk service (`src/node`) runs unchanged in the page; `src/android` stands in
for the Node modules it uses. No permissions and no libraries.

    npm run android:build          # release/notebook-debug.apk
    bash scripts/android.sh release # release/notebook-<version>.apk (signed when ANDROID_KEYSTORE_* are set)
    npm run android:test           # drives it in an emulator without a window

Needed once: Java 17 or later, and the Android SDK in `~/Android/Sdk` (or `ANDROID_HOME`):

    sdkmanager "platform-tools" "platforms;android-36" "build-tools;36.0.0"
    # for the test:
    sdkmanager "emulator" "system-images;android-36;google_apis;x86_64"
    ANDROID_AVD_HOME=~/Android/Sdk/avd avdmanager create avd -n notebook-test -d pixel_6a \
      -k "system-images;android-36;google_apis;x86_64"

On a phone: `adb install -r release/notebook-debug.apk`. The debug app is signed with the key of
the computer that built it: one from another computer (or a signed release APK) installs only after
removing the first, **and its notes with it**.

GitHub releases build and attach a signed APK when the four signing secrets are stored in the
repository; see [Android release signing](../docs/android-signing.md). Without them, the release
skips Android quietly.
