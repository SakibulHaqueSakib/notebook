# Connect OneDrive (computer and Android phone)

OneDrive sync needs a Microsoft Entra **app registration** ID compiled into Notebook. Registering an app in Microsoft Entra ID Free costs nothing, and you only do this once: the same ID works for both the computer app and the Android phone app.

## Before you start: personal account vs. university/work account

Microsoft requires every app registration to live inside a **directory** (also called a **tenant**). What you see when you open Microsoft's portal depends on the account you sign in with:

- **If you only have a personal Microsoft account** (`@outlook.com`, `@hotmail.com`, `@live.com`) **and have never used Azure**:
  When you sign into [Microsoft Entra admin center](https://entra.microsoft.com/) or the [Azure portal](https://portal.azure.com/), Microsoft puts you in a built-in *"Microsoft Services"* view without a directory. Clicking **App registrations** usually shows **"Access denied"**, **"No tenant"**, or:
  > *"The ability to create applications outside of a directory has been deprecated. You may get a new directory by joining the M365 Developer Program or signing up for Azure."*
  
  To get a free directory with a personal account:
  1. Go to [azure.microsoft.com/free](https://azure.microsoft.com/free/) and sign in with your personal Microsoft account.
  2. Follow the sign-up steps. Microsoft asks for a phone number and a credit or debit card to check your identity; creating an app registration in Entra ID Free does **not** incur charges as long as you do not create paid Azure resources.
  3. Once finished, Microsoft creates a **Default Directory** for you. Sign into [portal.azure.com](https://portal.azure.com/) (or [entra.microsoft.com](https://entra.microsoft.com/)), click your profile picture in the top-right corner → **Switch directory**, and make sure you are inside your new directory (not *Microsoft Services*).
  
  *(Note: Microsoft changes its portal menus and M365 Developer Program eligibility periodically—the developer sandbox is now mostly limited to Visual Studio subscribers—so exact button names may differ slightly.)*

- **If you have a university or work Microsoft account**:
  You can try opening [entra.microsoft.com](https://entra.microsoft.com/) with your university account, but many universities block regular users from creating app registrations. If **New registration** is greyed out or says **Access denied**, register the app in a personal Azure Free directory instead (above) and choose the **multitenant + personal accounts** option in Step 1—your university OneDrive can still sign in to it as long as your university allows user sign-in for `Files.ReadWrite`.

## 1. Register the app

1. Open the [Microsoft Entra admin center](https://entra.microsoft.com/) (or [portal.azure.com](https://portal.azure.com/)) and sign in.
2. In the left menu, click **Identity → Applications → App registrations** (in the Azure portal, type `App registrations` in the top search bar and click it).
3. Click **+ New registration** near the top.
4. **Name**: type `Notebook`.
5. **Supported account types**: select **Accounts in any organizational directory (Any Microsoft Entra ID tenant - Multitenant) and personal Microsoft accounts (e.g. Skype, Xbox)**.
   - Choose this option **even if you only use a personal OneDrive** — Notebook connects through Microsoft's `/common` sign-in address, which requires this setting.
6. Leave **Redirect URI** blank for now.
7. Click **Register**.

## 2. Add sign-in addresses (computer and phone)

You are now on your new app's page.

1. In the left menu, under **Manage**, click **Authentication**.
2. Click **+ Add a platform**.
3. Click **Mobile and desktop applications**.
4. Add the redirect addresses for the devices you use:
   - **Computer app**: under **Custom redirect URIs**, enter `http://localhost` (or tick it if Microsoft lists it), then click **Configure**.
   - **Android phone app**: back on the **Authentication** page, under **Mobile and desktop applications**, click **Add URI**, enter `app.notebook://signin`, and click **Save**.
   *(If you use both a computer and a phone, keep both `http://localhost` and `app.notebook://signin` under **Mobile and desktop applications**.)*
5. Still on **Authentication**, scroll down to **Advanced settings**.
6. Set **Allow public client flows** to **Yes**.
7. Click **Save** at the bottom of the page.
8. Do **not** create a client secret. Both the computer and phone apps sign in with PKCE in your browser and never use a secret.

## 3. Add API permissions

1. In the left menu, under **Manage**, click **API permissions**.
2. Click **+ Add a permission**.
3. Click **Microsoft Graph**, then click **Delegated permissions**.
4. In the search box, find and tick **only** these permissions:
   - `Files.ReadWrite` *(do **not** pick `Files.ReadWrite.All` or any `Sites.*` permission — `Files.ReadWrite` accesses only your own OneDrive and is allowed under Microsoft's default user-consent rules for university and work accounts)*
   - `offline_access` *(keeps you signed in)*
   - `openid` and `profile` *(shows your account name in Settings)*
5. Click **Add permissions**.

## 4. Copy the Application (client) ID and build Notebook

1. In the left menu, click **Overview**.
2. Hover over **Application (client) ID** (a long ID made of letters, digits, and dashes) and click the copy icon.
3. Build Notebook with that ID in `VITE_NOTEBOOK_ONEDRIVE_CLIENT_ID` (one variable works for both the computer and Android builds; `MAIN_VITE_NOTEBOOK_ONEDRIVE_CLIENT_ID` still works on computers too):

```sh
# Computer app
VITE_NOTEBOOK_ONEDRIVE_CLIENT_ID=your-application-id npm run build

# Android phone app
VITE_NOTEBOOK_ONEDRIVE_CLIENT_ID=your-application-id npm run android:build
```

Without this variable, OneDrive is hidden and the phone uses **Save a copy** / **Bring in a copy** (`.zip`).

## 5. Connect in Notebook

- **On a computer**: open **Settings → Sync**, click **Sign in to OneDrive**, sign in in your browser, choose your desk folder, review the preview counts, and click **Connect**.
- **On an Android phone (first run)**: tap **Open your synced desk → Sign in to OneDrive**. Notebook finds folders in OneDrive that already hold a `desk.json` and offers them first. Tap your desk, check the note count and total size, and tap **Download** (you can cancel and continue where it stopped).
- **On an Android phone that already has a desk** (from a `.zip` copy): open **More → Settings → Sync**, tap **Sign in to OneDrive**, and pick the same desk's folder to connect it. Two different desks are never mixed.

## University / work account restrictions

Notebook asks only for `Files.ReadWrite`, which Microsoft's default policy allows standard university users to approve themselves. However, some universities block **all** unapproved third-party apps (`AADSTS65001`, `AADSTS90094`, `AADSTS90095`, or *"Need admin approval"*). If you see that message:

- Ask your university IT administrator to approve your app registration (give them your **Application (client) ID** and tell them it uses delegated `Files.ReadWrite` only), **or**
- Use a personal Microsoft account for OneDrive, **or**
- On a computer, use **Synced folder** with your existing OneDrive sync client, and carry changes to and from the phone with **Settings → Sync → Save a copy** and **Bring in a copy**.

Official Microsoft docs: [Register a desktop application](https://learn.microsoft.com/en-us/entra/identity-platform/scenario-desktop-app-registration), [Quickstart: Register an app](https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app), [Microsoft Graph permissions reference](https://learn.microsoft.com/en-us/graph/permissions-reference).
