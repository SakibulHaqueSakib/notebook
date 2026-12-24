# The Android app

A window (`MainActivity.java`) with the same screens as the desktop, and a few plain file calls
(`Bridge.java`); `Copies.java` fetches and hands out ZIP copies of the desk through Android's file
picker and share sheet. The desk service (`src/node`) runs unchanged in the page; `src/android` stands in
for the Node modules it uses. No permissions and no libraries.

    npm run android:build   # release/notebook-debug.apk
    npm run android:test    # drives it in an emulator without a window

Needed once: Java 17 or later, and the Android SDK in `~/Android/Sdk` (or `ANDROID_HOME`):

    sdkmanager "platform-tools" "platforms;android-36" "build-tools;36.0.0"
    # for the test:
    sdkmanager "emulator" "system-images;android-36;google_apis;x86_64"
    ANDROID_AVD_HOME=~/Android/Sdk/avd avdmanager create avd -n notebook-test -d pixel_6a \
      -k "system-images;android-36;google_apis;x86_64"

On a phone: `adb install -r release/notebook-debug.apk`. The debug app is signed with the key of
the computer that built it: one from another computer installs only after removing the first, **and
its notes with it**.

GitHub releases do not include Android yet: it needs one fixed release keystore (created once with
`keytool` and kept safely outside git; changing it forces users to remove the app and their notes).
Store it in four repository secrets — `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`,
`ANDROID_KEY_ALIAS`, and `ANDROID_KEY_PASSWORD` — then wire `signingConfigs` in `android/build.gradle`.
