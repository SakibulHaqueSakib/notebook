# The Android app

A window (`MainActivity.java`) with the same screens as the desktop, and a few plain file calls
(`Bridge.java`); `Copies.java` fetches and hands out ZIP copies of the desk through Android's file
picker and share sheet. The desk service (`src/node`) runs unchanged in the page; `src/android` stands in
for the Node modules it uses. No libraries. The default APK asks only for what reminders need (notifications,
exact alarms, start after a restart), and for no access to the network or to files. Android lets the app keep read and write access
to the three documents chosen in Files. Their provider handles the network. Documents.java streams them
directly to and from private files. No document bytes pass through the WebView during transfer.

Set `VITE_NOTEBOOK_ONEDRIVE_CLIENT_ID` in the build environment to include OneDrive sign-in, Net and
the permission `INTERNET`. `android.sh` checks in each finished
APK that it asks for exactly that. `npm run android:test` builds one with the network but without an account; `documents.spec.ts`
has a computer's desk service on the other side of the three files.

Reminders: `src/android/reminders.ts` hands the whole list to `Reminders.java` after each change, which sets the
alarms and shows the notifications with the app closed. `reminders.spec.ts` tries it in the emulator.

`src/android/online.ts` is the way out:

- `fetch` (`Net.java`): only by `https` and only to the hosts in `Hosts.java`, checked again at every redirect. A new
  storage service adds its hosts there. The page itself still loads nothing from the network.
- `signInBrowser` (`SignIn.java`): the sign-in page in the phone's browser; it comes back as `app.notebook://signin`.
- `secrets` (`Secrets.java`): encrypts with a key in the Android Keystore.

There is no background service (reminders are alarms of Android's own). When the user leaves the app, a sync goes on for some seconds; then Android cuts the
app's network, soon pauses the app, and may stop it (Android 16 in the emulator: within 10 to 20 seconds, paused within
40). A sync can be cut at any point: requests end as if offline, and the next sync goes on from there.

The online debug app may also talk to `http://10.0.2.2`, the computer that runs the emulator. A release may not
(`TEST_HOST` in `build.gradle`; `android.sh release` checks the finished APK).

    npm run android:build          # release/notebook-debug.apk
    bash scripts/android.sh release # release/notebook-<version>.apk (signed when ANDROID_KEYSTORE_* are set)
    npm run android:test           # drives it in an emulator without a window
    bash scripts/android.sh test online.spec  # one test file, with the app built before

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
