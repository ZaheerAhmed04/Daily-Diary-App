// Daily Diary API Endpoint Configuration.
// All data and authentication requests route through the Netlify Function proxy,
// which verifies Firebase ID tokens and forwards only allow-listed actions to
// Google Apps Script. No Apps Script URLs or secrets belong in frontend code.
(function () {
  var isNative = Boolean(
    window.Capacitor &&
    typeof window.Capacitor.isNativePlatform === "function" &&
    window.Capacitor.isNativePlatform()
  );
  // Website (Netlify production) and local dev server (scripts/dev-server.mjs)
  // both serve the proxy at same-origin /api. Native Android uses production HTTPS.
  window.DAILY_DIARY_API_URL = isNative
    ? "https://dailydairyapp.netlify.app/api"
    : "/api";
})();
