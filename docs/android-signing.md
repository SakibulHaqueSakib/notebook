# Android release signing

Android identifies an app by both its package name (`app.notebook`) and the key that signed the APK. Releases from GitHub need one fixed signing key.

## Why the key must be backed up

If you lose the keystore file or lose its passwords and have to make a new key, Android will refuse to install future releases over an existing copy of Notebook. Everyone using the phone app would have to uninstall Notebook first, **which deletes every note stored inside the app** (unless they saved a `.zip` copy beforehand).

- Never commit the keystore file or its passwords to git.
- Keep an encrypted backup of the keystore file and both passwords in at least two places (for example, a password manager and an offline drive).

## 1. Make the key once

Run this **outside** the repository (for example in a private folder on your computer). `keytool` comes with Java 17 or later.

```sh
keytool -genkeypair \
  -keystore notebook-release.keystore \
  -storetype PKCS12 \
  -keyalg RSA \
  -keysize 4096 \
  -validity 10000 \
  -alias notebook
```

Choose a strong password when `keytool` asks (for PKCS12, the keystore password and key password are the same). Answer the name/organisation prompts — they are only written into the certificate.

Turn the keystore file into one line of base64 text:

- **Linux:**
  ```sh
  base64 -w 0 notebook-release.keystore
  ```
- **macOS:**
  ```sh
  base64 -i notebook-release.keystore | tr -d '\n'
  ```

## 2. Store the four secrets in GitHub

In the repository on GitHub, open **Settings → Secrets and variables → Actions → New repository secret** and add these four secrets:

| Secret name | Value |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | The base64 text from step 1 |
| `ANDROID_KEYSTORE_PASSWORD` | The keystore password you chose |
| `ANDROID_KEY_ALIAS` | `notebook` (or whatever you passed to `-alias`) |
| `ANDROID_KEY_PASSWORD` | The key password (same as the keystore password for PKCS12) |

When you push a release tag (`vX.Y.Z`), the `android` job builds a signed `notebook-<version>.apk`, verifies its signature, attaches it to the GitHub release, and lists it in the release notes with its SHA-256 hash.

If any of the four secrets is missing, the `android` job skips quietly and the desktop release still goes out without an APK. If the Android build fails, it does not hold back Windows and Linux.

## 3. Building a signed APK on your own computer (optional)

Set the same four environment variables and run:

```sh
bash scripts/android.sh release
```

The signed APK is written to `release/notebook-<version>.apk`, and the temporary decoded keystore in `android/build/` is deleted when the script finishes. Without those four variables, `npm run android:build` keeps building the debug APK as usual.
