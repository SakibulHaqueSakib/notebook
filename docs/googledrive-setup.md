# Connect Google Drive

Google Drive sync needs your own Google OAuth desktop client. It is **free**: creating a Google Cloud project, enabling the Drive API, and staying inside the default Standard Tier quota cost nothing and do not require a billing account or credit card.

## 1. Create a project and enable the Drive API

1. Open the [Google Cloud Console](https://console.cloud.google.com/) and sign in with the Google account you want to own the project.
2. Open the project picker in the top bar, click **New Project**, name it `Notebook`, and click **Create**. Select the new project.
3. Open the menu and go to **APIs & Services → Library**.
4. Search for **Google Drive API**, open it, and click **Enable**.

## 2. Configure the Google Auth platform

1. Open **Google Auth platform** from the left menu (if you see *Google Auth platform not configured yet*, click **Get Started**).
2. **Branding**: enter an app name (`Notebook`), your email as **User support email**, and your email under **Developer contact information**. Save.
3. **Audience**:
   - Choose **External** for personal Google accounts, or **Internal** if you are inside a Google Workspace organisation and only people in your organisation will sign in.
   - If you chose **External**, your app starts in **Testing** publishing status. Under **Test users**, click **Add users** and add every Google account that will sign in (up to 100).
   - **What "Testing" means:** Google expires refresh tokens **7 days after sign-in** for External apps in **Testing** status whenever they request non-basic scopes (including `drive.file`). You will have to sign in again every week while it stays in **Testing**.
   - To avoid the 7-day sign-in expiry for your own personal account, click **Publish app** on the **Audience** page to move it to **In production**, then sign in again in Notebook so you get a fresh token. (For a personal unverified app with `drive.file`, Google shows an "Unverified app" warning screen on sign-in; you can proceed past it via **Advanced**. Apps using **Internal** status do not hit the 7-day limit.)
4. **Data Access**: click **Add or remove scopes**, add only `https://www.googleapis.com/auth/drive.file`, update, and save. Google classifies `drive.file` as a **non-sensitive** scope: Notebook can only see and edit files it created or that were explicitly opened with it.
5. **Clients**: click **Create client**.
   - **Application type**: **Desktop app**
   - **Name**: `Notebook`
   - Click **Create**.

## 3. What to copy where

On the confirmation dialog (or later under **Google Auth platform → Clients → Notebook**), copy two values:

| Value in Google Cloud | Build variable |
| --- | --- |
| **Client ID** (ends in `.apps.googleusercontent.com`) | `MAIN_VITE_NOTEBOOK_GOOGLE_CLIENT_ID` |
| **Client secret** | `MAIN_VITE_NOTEBOOK_GOOGLE_CLIENT_SECRET` |

Build Notebook with both values (Google treats desktop client secrets as distributed with the app, not confidential):

```sh
MAIN_VITE_NOTEBOOK_GOOGLE_CLIENT_ID=your-client-id \
MAIN_VITE_NOTEBOOK_GOOGLE_CLIENT_SECRET=your-client-secret \
npm run build
```

## 4. Connect in Notebook

1. Open **Settings → Sync** and click **Sign in to Google Drive**.
2. Sign in in your browser. If Notebook is on a desktop Linux system without a keyring, the sign-in lasts only until you close the app.
3. Click **New Google Drive folder** to create a marked Notebook folder, or **Find Google Drive desks** to pick one created earlier by Notebook.
4. Review the preview counts and click **Connect**.

## University / Google Workspace restrictions

A university Google Workspace account may block **unconfigured third-party apps** from accessing Google Drive scopes (under Admin Console → Security → Access and data control → API controls). If sign-in is blocked by your university:

- Ask your IT administrator to trust your OAuth Client ID, **or**
- Use a personal Google account instead, **or**
- Use **Synced folder** in Notebook instead of direct Google Drive sync.

## Later Android builds

In the same project under **Clients**, create a second OAuth client of type **Android** with the app's package name and signing certificate SHA-1, keeping the same `drive.file` scope.

Official Google docs: [OAuth 2.0 for Mobile & Desktop Apps](https://developers.google.com/identity/protocols/oauth2/native-app), [OAuth 2.0 refresh token expiration](https://developers.google.com/identity/protocols/oauth2#expiration), [Google Drive API scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth), [Drive API usage limits](https://developers.google.com/workspace/drive/api/guides/limits).
