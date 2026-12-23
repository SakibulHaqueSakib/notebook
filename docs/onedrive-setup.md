# Connect OneDrive

1. Open the Microsoft Entra admin center and choose App registrations, then New registration.
2. Name the app Thesis Desk. Choose accounts in any organisation and personal Microsoft accounts if you want both kinds of OneDrive.
3. Copy the Application (client) ID.
4. Under Authentication, add the Mobile and desktop applications platform. Add `http://localhost` as a redirect URI and allow public client flows.
5. Under API permissions, add Microsoft Graph delegated `Files.ReadWrite` and `offline_access`. Remove unused permissions. Do not create a client secret.
6. Build the app with the client ID. Electron Vite exposes build variables with the main-process prefix:

   ```sh
   export THESIS_DESK_ONEDRIVE_CLIENT_ID=your-application-id
   MAIN_VITE_THESIS_DESK_ONEDRIVE_CLIENT_ID="$THESIS_DESK_ONEDRIVE_CLIENT_ID" npm run build
   ```

7. Open Settings and sign in to OneDrive using the system browser. Choose the folder and review the sync preview before confirming.
8. If Microsoft says administrator approval is needed, ask your university IT administrator to approve the app. You can also use a synced folder.

Microsoft documentation: [desktop registration](https://learn.microsoft.com/en-us/entra/identity-platform/scenario-desktop-app-registration), [Graph permissions](https://learn.microsoft.com/en-us/graph/permissions-reference).
