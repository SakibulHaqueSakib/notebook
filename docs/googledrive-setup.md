# Connect Google Drive

1. Open Google Cloud Console. Select the project menu, create a project named Notebook, and select it.
2. In APIs & Services, open Library, find Google Drive API, and enable it.
3. Open Google Auth platform. Set Branding (app name, support email and contact email). Under Audience, choose External for personal accounts or Internal for your organisation. While testing an external app, add each account under Test users.
4. Under Data Access, add only `https://www.googleapis.com/auth/drive.file`. Notebook can access files it creates or that are explicitly shared with the app.
5. Under Clients, choose Create client, Desktop app, and name it Notebook. Copy the client ID and desktop client secret.
6. Build with those values. The desktop secret is distributed in the app.

   ```sh
   MAIN_VITE_NOTEBOOK_GOOGLE_CLIENT_ID=your-client-id \
   MAIN_VITE_NOTEBOOK_GOOGLE_CLIENT_SECRET=your-desktop-secret npm run build
   ```

7. In Settings, sign in to Google Drive. Create a new Notebook folder or choose a marked folder already created by Notebook. Review the preview and connect.
8. For a later Android build, create a second OAuth client of type Android in the same project. Enter the app's package name and signing certificate SHA-1. Keep the same Drive scope.

Google documentation: [desktop OAuth](https://developers.google.com/identity/protocols/oauth2/native-app), [Drive API scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth), [app properties](https://developers.google.com/workspace/drive/api/guides/properties).
