/**
 * Secured status-only doGet handler.
 *
 * Public spreadsheet reads of Sheet1/Sheet2 and JSONP responses have been
 * removed so no user records, diary entries, prayer details, notes, or account
 * information can ever be exposed without authentication.
 */
function doGet() {
  return ContentService
    .createTextOutput(JSON.stringify({
      ok: true,
      service: "Daily Diary API",
      version: 2,
      status: "ok"
    }))
    .setMimeType(ContentService.MimeType.JSON);
}
