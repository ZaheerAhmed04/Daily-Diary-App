// Google Apps Script is the only API endpoint for browser and Android clients.
// Do not use a relative /api path here: on localhost that targets the static
// preview server, which cannot handle POST requests.
window.DAILY_DIARY_API_URL = "https://script.google.com/macros/s/AKfycbziPCvO-SvmS9qWD-mpsSg03feeLHtQakvikhmNJ10cAd0rJYxjJNgQ9O4-7QBl1T6KVg/exec";
