# Daily Diary secure platform setup

> Account creation is currently paused. For the active guest save flow, use [TEMP_GUEST_DIARY_SETUP.md](./TEMP_GUEST_DIARY_SETUP.md). That flow posts directly to Apps Script and does not use the Node proxy documented below.

The multi-user backend uses the existing workbook: `Sheet1` remains the diary sheet and `Sheet2` stores account credentials. Existing rows in `Sheet1` are preserved; new authenticated rows include a server-derived User ID. Rows saved before accounts existed have no verified owner and are not shown in an account automatically.

## 1. Configure the existing workbook and Apps Script

1. Keep the workbook private to the application owner. Confirm the existing diary tab is named `Sheet1`; use `Sheet2` for account records.
2. In the spreadsheet, choose **Extensions → Apps Script**.
3. Replace the old `doPost` and public `doGet` code with `AppsScript-multuser.gs` from this repository and save. Do not leave duplicate `doPost`/`doGet` functions in the project.
4. In **Project Settings → Script properties**, add:
   - `PROXY_SECRET`: a newly generated random value of at least 32 characters. This must match the private Netlify environment variable below.
   - `TOKEN_SECRET`: a different random value of at least 32 characters. Keep this only in Apps Script.
5. From the Apps Script editor, run `setupDailyDiarySheets` and approve spreadsheet access. It checks Sheet2's six existing headers, appends secure session/reset columns after them, and appends owner/app columns after Sheet1's existing headers. Existing diary data rows are not changed.
6. Run `authorizeDailyDiaryEmail` once and approve email access. Password reset code delivery uses the Apps Script email quota.
7. Deploy as a web app, executing as the spreadsheet owner. The web app must accept requests from the Netlify server-side function; its application-level proxy secret protects every POST. Do not share that secret with the browser.
8. Copy the deployment URL ending in `/exec`.

Generate two different secret values locally, for example:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

Store the values in Apps Script Script Properties and Netlify's private environment settings. Do not add them to source control or frontend configuration.

## 2. Configure Netlify and local development

Set these variables in the Netlify site's environment settings, then redeploy:

| Variable | Value |
| --- | --- |
| `DAILY_DIARY_APPS_SCRIPT_URL` | `https://script.google.com/macros/s/AKfycbziPCvO-SvmS9qWD-mpsSg03feeLHtQakvikhmNJ10cAd0rJYxjJNgQ9O4-7QBl1T6KVg/exec` |
| `DAILY_DIARY_PROXY_SECRET` | The same value as Apps Script `PROXY_SECRET` |

`npm run build` copies the installed PDF libraries into `www/assets`. Netlify publishes `www` and routes same-origin `/api` requests through `netlify/functions/api.mjs`. The function forwards only allow-listed API actions and injects the shared secret on the server.

Use `.env.local` for local server-only settings. Copy `.env.example` to `.env.local`, then fill in the same URL and proxy secret:

```powershell
Copy-Item .env.example .env.local
# Edit .env.local and set DAILY_DIARY_PROXY_SECRET to the exact Apps Script PROXY_SECRET value.
npm run dev
```

Then open `http://127.0.0.1:8000`. Stop any existing Python/static server on that port first (Ctrl+C); it returns 501 for POST. The dev server serves `www` and routes `/api` through the same Netlify function code. `.env.local` is git-ignored. Do not put either value in `www/config.js` or other frontend files.

For Android, rebuild and publish the app after the Netlify deployment is live so the native app can reach the same `/api` service.

## 3. Protect existing records before launch

The old public `doGet` returned rows from `Sheet1` and `Sheet2` without authentication. Retire or update that deployment before using Sheet2 for account records; otherwise account data could be exposed.

1. Replace the old public `doGet` and old `doPost` with the secure handler above, then deploy the updated version.
2. Review spreadsheet sharing and remove public sharing if it is not intended.
3. Keep the old `Sheet1` diary rows. They remain visible in the sheet but are not assigned to a user unless ownership is verified and migrated deliberately.

Existing records stay in `Sheet1`; new records are appended there with an owner User ID. `Sheet2` stores account records separately.

## 4. Local checks

```powershell
npm install
npm test
npm run build
```

To test the local web server, configure both local environment variables first and run `npm run dev`. The app and API are served from `http://127.0.0.1:8000`.

## Data and privacy behavior

- Registration and login use email/password. The Netlify server function hashes and verifies passwords with bcrypt (cost 12); plain-text passwords are never written to Sheets.
- Password reset sends an expiring six-digit code to the account email. Codes are hashed in Sheets, expire after ten minutes and allow at most five attempts.
- Sessions are HMAC-signed and checked server-side on every private action. Signing out increments the account session version and invalidates its active sessions.
- The backend scopes diary reads, updates and deletes by verified User ID. A member can have one entry per date.
- Leaderboard participation is off by default. Only members who opt in are listed; public results include a name and normalized task/consistency statistics, never diary content, prayer tracking, notes, screen time, sleep or email.
- PDF files are generated on the signed-in user's device from that user's entries only.
