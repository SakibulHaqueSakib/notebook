# Connect OneDrive

OneDrive sync needs your own Microsoft Entra app registration. It is **free**: creating an app registration in the Microsoft Entra admin center costs nothing and does not require a paid Azure subscription.

## 1. Register the app

1. Open the [Microsoft Entra admin center](https://entra.microsoft.com/) and sign in.
2. Go to **Entra ID → App registrations → New registration**.
3. **Name**: `Notebook`.
4. **Supported account types**:
   - Choose **Accounts in any organizational directory (Any Microsoft Entra ID tenant - Multitenant) and personal Microsoft accounts (e.g. Skype, Xbox)** if you want both personal and work/school OneDrive accounts.
   - Choose **Personal Microsoft accounts only** if you only use a personal Outlook/Live/Hotmail OneDrive.
5. Leave **Redirect URI** blank for now and click **Register**.

## 2. Configure authentication

1. On the app's left menu, go to **Manage → Authentication**.
2. Click **Add a platform** and choose **Mobile and desktop applications**.
3. Enter `http://localhost` as a custom redirect URI (or tick it if listed) and click **Configure**.
4. Scroll to **Advanced settings**, set **Allow public client flows** to **Yes**, and click **Save**.
5. Do **not** create a client secret (desktop apps are public clients and Notebook uses PKCE in your system browser).

## 3. Add API permissions

1. Go to **Manage → API permissions**.
2. Click **Add a permission → Microsoft Graph → Delegated permissions**.
3. Search for and tick:
   - `Files.ReadWrite`
   - `offline_access`
4. Click **Add permissions**. Remove any extra permissions you do not need.

## 4. What to copy where

Go to **Overview** on the left menu and copy one value:

| Value in Microsoft Entra | Build variable |
| --- | --- |
| **Application (client) ID** (a GUID) | `MAIN_VITE_NOTEBOOK_ONEDRIVE_CLIENT_ID` |

Build Notebook with that value:

```sh
MAIN_VITE_NOTEBOOK_ONEDRIVE_CLIENT_ID=your-application-id npm run build
```

## 5. Connect in Notebook

1. Open **Settings → Sync** and click **Sign in to OneDrive**.
2. Sign in in your browser and choose the folder inside OneDrive.
3. Review the preview counts and click **Connect**.

## University / work account restrictions

Many universities restrict users from consenting to third-party apps (especially apps requesting `Files.ReadWrite`) and may also block you from creating app registrations in the university directory. If you see an error saying administrator approval is required:

- Ask your university IT administrator to approve your app registration (using your **Application (client) ID**), **or**
- Use a personal Microsoft account for the registration and OneDrive, **or**
- Use **Synced folder** in Notebook with your existing OneDrive mount/sync client instead.

Official Microsoft docs: [Register a desktop application](https://learn.microsoft.com/en-us/entra/identity-platform/scenario-desktop-app-registration), [Quickstart: Register an app](https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app), [Microsoft Graph permissions reference](https://learn.microsoft.com/en-us/graph/permissions-reference).
