# Temporary guest diary saves

Account creation is paused. The English main screen now opens directly in guest mode and sends new diary entries to the Google Apps Script Web App configured in `www/config.js`.

## Apps Script deployment

1. Open the spreadsheet's **Extensions → Apps Script** project.
2. Replace its old `doPost` handler with the current `AppsScript-multuser.gs` file. Keep only one `doPost` and one `doGet` function in the project.
3. Deploy a new web app version at the same deployment URL, executing as the spreadsheet owner and allowing access to anyone. The guest action is `saveGuestEntry`; it writes only to Sheet1 and returns JSON through ContentService.
4. Keep Sheet2 private. The public `doGet` returns service status only; it does not return Sheet1 or Sheet2 contents.
5. Publish the updated `www` files to Netlify, or serve the static files with the preview tool you already use. The browser POST target is the Apps Script URL, never a local `/api` path.

The write is append-only and leaves the User_ID cell blank because no account is being created. Apps Script issues a random guest session token; only its SHA-256 hash is stored in a new `Guest Session Hash` column. Fetches are filtered by that hash, so the app does not load other guest records or legacy unowned rows. Existing rows are not edited or assigned. Guest entries remain available in the same browser while its local session token is retained. Account creation and authenticated diary actions remain paused in the frontend.

## Check the deployed flow

After the Apps Script and frontend deployments are updated, open the main screen and save one entry. In the browser Network panel, confirm the POST request URL starts with `https://script.google.com/macros/s/` and ends with `/exec`; its JSON body should contain `"action":"saveGuestEntry"` and `guestToken`. A successful response is JSON with `ok: true` and `data.entry`. Then confirm the new row was appended to Sheet1 with blank `User ID` and a `Guest Session Hash`; old rows remain unchanged. Sheet2 should receive no new account row.

The guest endpoint does not read, edit, or delete records belonging to other sessions. Guest entries are unowned and cannot be edited or deleted until account authentication is resumed. Anyone who obtains a guest token can access that browser session's entries, so keep the browser profile private.
