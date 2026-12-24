// Daily Diary API Endpoint Configuration.
// Production web and native Android route through the Cloudflare Worker proxy
// (cloudflare/worker.js), which verifies Firebase ID tokens and forwards only
// allow-listed actions to Google Apps Script. Local dev server keeps /api.
// No Apps Script URLs or secrets belong in frontend code.
(function () {
  var CLOUDFLARE_WORKER_URL = "https://daily-diary-api.zaheerkhanzaheer015.workers.dev/";
  var isNative = Boolean(
    window.Capacitor &&
    typeof window.Capacitor.isNativePlatform === "function" &&
    window.Capacitor.isNativePlatform()
  );
  var origin = window.location && window.location.origin ? window.location.origin : "";
  var isLocalDev =
    origin === "http://127.0.0.1:8000" ||
    origin === "http://localhost:8000";

  window.DAILY_DIARY_API_URL = !isNative && isLocalDev
    ? "/api"
    : CLOUDFLARE_WORKER_URL;
})();
