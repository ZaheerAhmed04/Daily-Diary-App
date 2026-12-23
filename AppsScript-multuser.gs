var DIARY_USERS_HEADERS_ = ["User ID", "Full Name", "Email", "Password Hash", "Registration Date", "Account Status", "Leaderboard Opt-In", "Session Version", "Reset Code Hash", "Reset Code Expiry", "Reset Attempts"];
var DIARY_ENTRIES_HEADERS_ = ["User ID", "Entry ID", "Date", "Day", "Prayer Tracking", "Screen Time Min", "Wake Time", "Sleep Time", "Activities", "Task Completion", "Note", "Created At", "Updated At", "Guest Session Hash"];
var DIARY_SESSION_DAYS_ = 30;
var DIARY_RESET_SECONDS_ = 600;

function doGet() {
  return diaryJson_({ ok: true, service: "Daily Diary API", version: 1 });
}

function doPost(e) {
  try {
    var request = JSON.parse(e && e.postData && e.postData.contents || "{}");
    var guestAction = ["startGuestSession", "getGuestEntries", "saveGuestEntry"].indexOf(request.action) >= 0;
    var expected = PropertiesService.getScriptProperties().getProperty("PROXY_SECRET");
    if (!guestAction && (!expected || !diaryConstantEqual_(String(request.proxySecret || ""), expected))) {
      return diaryJson_({ ok: false, error: "Unauthorized service request." });
    }

    diaryEnsureSheets_();
    var result;
    switch (request.action) {
      case "startGuestSession":
        result = { guestToken: diaryCreateGuestToken_() };
        break;
      case "getGuestEntries":
        result = { entries: diaryReadGuestEntries_(request.guestToken) };
        break;
      case "saveGuestEntry":
        result = { entry: diarySaveGuestEntry_(request.entry, request.guestToken) };
        break;
      case "registerUser":
        result = diaryRegisterUser_(request);
        break;
      case "getAuthRecord":
        result = { user: diaryAuthRecord_(request.email) };
        break;
      case "createSession":
        result = diarySessionForEmail_(request.email);
        break;
      case "requestPasswordReset":
        result = diaryRequestPasswordReset_(request.email);
        break;
      case "resetPassword":
        result = diaryResetPassword_(request);
        break;
      default:
        var user = diaryAuthorize_(request.token);
        switch (request.action) {
          case "getProfile":
            result = { profile: diaryPublicProfile_(user) };
            break;
          case "logout":
            result = { loggedOut: diaryRevokeSessions_(user) };
            break;
          case "getEntries":
            result = { entries: diaryReadEntries_(user.userId) };
            break;
          case "saveEntry":
            result = { entry: diarySaveEntry_(user.userId, request.entry) };
            break;
          case "deleteEntry":
            result = { deleted: diaryDeleteEntry_(user.userId, request.entryId) };
            break;
          case "setLeaderboardOptIn":
            result = { profile: diarySetLeaderboardOptIn_(user, request.enabled === true) };
            break;
          case "getLeaderboard":
            result = { leaderboard: diaryLeaderboard_(request.period) };
            break;
          default:
            throw new Error("Unsupported request.");
        }
    }
    return diaryJson_({ ok: true, data: result });
  } catch (error) {
    console.error("Daily Diary API request failed: " + error.message);
    return diaryJson_({ ok: false, error: error.message || "The request could not be completed." });
  }
}

function setupDailyDiarySheets() {
  diaryEnsureSheets_();
}

function authorizeDailyDiaryEmail() {
  MailApp.getRemainingDailyQuota();
}

function diaryEnsureSheets_() {
  var book = SpreadsheetApp.getActiveSpreadsheet();
  if (!book) throw new Error("Bind this script to its Google spreadsheet first.");
  diaryEnsureUserSheet_(book);
  diaryEnsureDiarySheet_(book.getSheetByName("Sheet1"));
}

function diaryUsersSheet_() {
  return SpreadsheetApp.getActiveSpreadsheet().getSheetByName("Sheet2");
}

function diaryEntriesSheet_() {
  return SpreadsheetApp.getActiveSpreadsheet().getSheetByName("Sheet1");
}

function diaryEnsureSheet_(book, name, headers) {
  var sheet = book.getSheetByName(name) || book.insertSheet(name);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.setFrozenRows(1);
    return;
  }
  var actual = sheet.getRange(1, 1, 1, headers.length).getDisplayValues()[0];
  if (headers.some(function (header, index) { return actual[index] !== header; })) {
    throw new Error("The " + name + " sheet has unexpected columns. Do not overwrite existing data.");
  }
}

function diaryEnsureUserSheet_(book) {
  var sheet = book.getSheetByName("Sheet2") || book.insertSheet("Sheet2");
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, DIARY_USERS_HEADERS_.length).setValues([DIARY_USERS_HEADERS_]);
    sheet.setFrozenRows(1);
    return;
  }
  var width = Math.max(sheet.getLastColumn(), 1);
  var actual = sheet.getRange(1, 1, 1, width).getDisplayValues()[0].map(String);
  var firstSix = ["User ID", "Full Name", "Email", "Password Hash", "Registration Date", "Account Status"];
  if (actual.length < firstSix.length || firstSix.some(function (header, index) { return diaryKey_(actual[index]) !== diaryKey_(header); })) {
    throw new Error("Sheet2 headers must begin with User_ID, Full_Name, Email, Password_Hash, Registration_Date, Account_Status. No rows were changed.");
  }
  for (var i = firstSix.length; i < Math.min(actual.length, DIARY_USERS_HEADERS_.length); i++) {
    if (diaryKey_(actual[i]) !== diaryKey_(DIARY_USERS_HEADERS_[i])) throw new Error("Sheet2 has unexpected account columns. No rows were changed.");
  }
  if (actual.length > DIARY_USERS_HEADERS_.length) throw new Error("Sheet2 has extra columns that require review. No rows were changed.");
  if (actual.length < DIARY_USERS_HEADERS_.length) {
    sheet.getRange(1, actual.length + 1, 1, DIARY_USERS_HEADERS_.length - actual.length).setValues([DIARY_USERS_HEADERS_.slice(actual.length)]);
  }
  sheet.setFrozenRows(1);
}

function diaryEnsureDiarySheet_(sheet) {
  if (!sheet) throw new Error("Sheet1 tab nahi mila. Keep Sheet1 as the diary data sheet.");
  var lastColumn = Math.max(sheet.getLastColumn(), 1);
  var headers = sheet.getLastRow() === 0 ? [] : sheet.getRange(1, 1, 1, lastColumn).getDisplayValues()[0].map(String);
  if (!headers.some(function (value) { return value.trim(); })) headers = ["Time", "Name", "Date", "Day", "Quran", "Lecture", "Fajr", "Fajr Reason", "Zuhr", "Zuhr Reason", "Asr", "Asr Reason", "Maghrib", "Maghrib Reason", "Isha", "Isha Reason", "Screen Time Min", "Note", "Wake Time", "Sleep Time", "Sleep Duration Min", "Activities"];
  var present = {};
  headers.forEach(function (header) { present[diaryKey_(header)] = true; });
  DIARY_ENTRIES_HEADERS_.forEach(function (header) { if (!present[diaryKey_(header)]) headers.push(header); });
  sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
  sheet.setFrozenRows(1);
}

function diaryKey_(value) { return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, ""); }
function diaryEntryColumns_(headers) {
  var result = {};
  headers.forEach(function (header, index) { result[diaryKey_(header)] = index; });
  return result;
}
function diaryCell_(row, columns, names) {
  for (var i = 0; i < names.length; i++) {
    var key = diaryKey_(names[i]);
    if (columns[key] !== undefined) return row[columns[key]];
  }
  return "";
}

function diaryRegisterUser_(request) {
  var email = diaryEmail_(request.email);
  var name = diaryName_(request.fullName);
  var hash = String(request.passwordHash || "");
  if (!/^\$2[aby]\$12\$[./A-Za-z0-9]{53}$/.test(hash)) throw new Error("A valid bcrypt password hash is required.");
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    if (diaryFindUserByEmail_(email)) throw new Error("An account with this email already exists. Please log in.");
    var sheet = diaryUsersSheet_();
    var user = { userId: "DD-" + Utilities.getUuid().replace(/-/g, "").slice(0, 12).toUpperCase(), fullName: name, email: email, passwordHash: hash, registeredAt: new Date().toISOString(), accountStatus: "Active", leaderboardOptIn: false, sessionVersion: 0 };
    sheet.appendRow([user.userId, user.fullName, user.email, user.passwordHash, user.registeredAt, user.accountStatus, false, 0, "", "", 0]);
    return { token: diaryCreateToken_(user), profile: diaryPublicProfile_(user) };
  } finally { lock.releaseLock(); }
}

function diaryAuthRecord_(value) {
  var user = diaryFindUserByEmail_(diaryEmail_(value));
  if (!user || user.accountStatus !== "Active") return null;
  return { email: user.email, passwordHash: user.passwordHash, accountStatus: user.accountStatus };
}

function diarySessionForEmail_(value) {
  var user = diaryFindUserByEmail_(diaryEmail_(value));
  if (!user || user.accountStatus !== "Active") throw new Error("Email or password is incorrect.");
  return { token: diaryCreateToken_(user), profile: diaryPublicProfile_(user) };
}

function diaryRequestPasswordReset_(value) {
  var email = diaryEmail_(value);
  var cache = CacheService.getScriptCache();
  var rateKey = "reset_rate_" + diaryHash_(email).slice(0, 40);
  var requests = Number(cache.get(rateKey) || 0);
  if (requests >= 3) return { message: "If an account exists for this email, a reset code has been sent." };
  cache.put(rateKey, String(requests + 1), 600);
  var user = diaryFindUserByEmail_(email);
  if (user && user.accountStatus === "Active") {
    var code = ("000000" + (parseInt(Utilities.getUuid().replace(/-/g, "").slice(0, 12), 16) % 1000000)).slice(-6);
    var sheet = diaryUsersSheet_();
    sheet.getRange(user.row, 9, 1, 3).setValues([[diaryHash_(email + ":" + code), Date.now() + DIARY_RESET_SECONDS_ * 1000, 0]]);
    try {
      MailApp.sendEmail({ to: email, subject: "Reset your Daily Diary password", body: "Your password reset code is " + code + ". It expires in ten minutes. If you did not request it, you can ignore this email." });
    } catch (error) {
      console.error("Password reset email delivery failed.");
      sheet.getRange(user.row, 9, 1, 3).clearContent();
    }
  }
  return { message: "If an account exists for this email, a reset code has been sent." };
}

function diaryResetPassword_(request) {
  var email = diaryEmail_(request.email);
  var code = String(request.code || "").trim();
  var hash = String(request.passwordHash || "");
  if (!/^\d{6}$/.test(code)) throw new Error("Enter the six-digit reset code.");
  if (!/^\$2[aby]\$12\$[./A-Za-z0-9]{53}$/.test(hash)) throw new Error("A valid bcrypt password hash is required.");
  var user = diaryFindUserByEmail_(email);
  if (!user || !user.resetCodeHash || Number(user.resetCodeExpiry) < Date.now() || user.resetAttempts >= 5) throw new Error("That reset code is invalid or expired.");
  if (!diaryConstantEqual_(user.resetCodeHash, diaryHash_(email + ":" + code))) {
    var attempts = (user.resetAttempts || 0) + 1;
    var sheetForAttempts = diaryUsersSheet_();
    sheetForAttempts.getRange(user.row, 11).setValue(attempts);
    if (attempts >= 5) sheetForAttempts.getRange(user.row, 9, 1, 3).clearContent();
    throw new Error("That reset code is invalid or expired.");
  }
  var sheet = diaryUsersSheet_();
  sheet.getRange(user.row, 4).setValue(hash);
  sheet.getRange(user.row, 8, 1, 4).setValues([[user.sessionVersion + 1, "", "", ""]]);
  user.passwordHash = hash;
  user.sessionVersion++;
  return { token: diaryCreateToken_(user), profile: diaryPublicProfile_(user) };
}

function diaryFindUserByEmail_(email) {
  var sheet = diaryUsersSheet_();
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return null;
  var rows = sheet.getRange(2, 1, lastRow - 1, DIARY_USERS_HEADERS_.length).getValues();
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i][2] || "").trim().toLowerCase() === email) {
      return {
        row: i + 2,
        userId: String(rows[i][0]),
        fullName: String(rows[i][1]),
        email: String(rows[i][2]),
        passwordHash: String(rows[i][3] || ""),
        registeredAt: rows[i][4],
        accountStatus: String(rows[i][5]),
        leaderboardOptIn: rows[i][6] === true,
        sessionVersion: Number(rows[i][7]) || 0,
        resetCodeHash: String(rows[i][8] || ""),
        resetCodeExpiry: rows[i][9],
        resetAttempts: Number(rows[i][10]) || 0
      };
    }
  }
  return null;
}

function diaryCreateToken_(user) {
  var expiresAt = Math.floor(Date.now() / 1000) + DIARY_SESSION_DAYS_ * 86400;
  var payload = Utilities.base64EncodeWebSafe(JSON.stringify({
    userId: user.userId,
    sessionVersion: user.sessionVersion,
    exp: expiresAt
  })).replace(/=+$/, "");
  var signature = diarySign_(payload);
  return payload + "." + signature;
}

function diaryAuthorize_(token) {
  var parts = String(token || "").split(".");
  if (parts.length !== 2 || !diaryConstantEqual_(diarySign_(parts[0]), parts[1])) {
    throw new Error("Your session has expired. Please sign in again.");
  }
  var payload;
  try {
    payload = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString());
  } catch (error) {
    throw new Error("Your session has expired. Please sign in again.");
  }
  if (!payload.userId || Number(payload.exp) <= Math.floor(Date.now() / 1000)) {
    throw new Error("Your session has expired. Please sign in again.");
  }
  var user = diaryFindUserById_(String(payload.userId));
  if (!user || user.accountStatus !== "Active" || Number(payload.sessionVersion) !== user.sessionVersion) {
    throw new Error("Your session has expired. Please sign in again.");
  }
  return user;
}

function diaryFindUserById_(userId) {
  var sheet = diaryUsersSheet_();
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return null;
  var rows = sheet.getRange(2, 1, lastRow - 1, DIARY_USERS_HEADERS_.length).getValues();
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i][0]) === userId) {
      return {
        row: i + 2,
        userId: String(rows[i][0]),
        fullName: String(rows[i][1]),
        email: String(rows[i][2]),
        passwordHash: String(rows[i][3] || ""),
        registeredAt: rows[i][4],
        accountStatus: String(rows[i][5]),
        leaderboardOptIn: rows[i][6] === true,
        sessionVersion: Number(rows[i][7]) || 0,
        resetCodeHash: String(rows[i][8] || ""),
        resetCodeExpiry: rows[i][9],
        resetAttempts: Number(rows[i][10]) || 0
      };
    }
  }
  return null;
}

function diaryPublicProfile_(user) {
  return {
    userId: user.userId,
    fullName: user.fullName,
    email: user.email,
    registeredAt: user.registeredAt,
    leaderboardOptIn: user.leaderboardOptIn === true
  };
}

function diaryReadEntries_(userId) {
  var sheet = diaryEntriesSheet_();
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
  var columns = diaryEntryColumns_(headers);
  var rows = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
  return rows.filter(function (row) { return String(diaryCell_(row, columns, ["User ID"])) === userId; }).map(function (row) { return diaryEntryFromRow_(row, columns); });
}

function diaryEntryFromRow_(row, columns) {
  return {
    entryId: String(diaryCell_(row, columns, ["Entry ID"])),
    date: diaryDateValue_(diaryCell_(row, columns, ["Date"])),
    day: diaryCell_(row, columns, ["Day"]),
    prayers: diaryJsonArray_(diaryCell_(row, columns, ["Prayer Tracking"]), ["Fajr", "Zuhr", "Asr", "Maghrib", "Isha"].map(function (name) {
      var status = String(diaryCell_(row, columns, [name]) || "");
      return { status: status || "Jamaat", reason: String(diaryCell_(row, columns, [name + " Reason"]) || "") };
    })),
    screenTimeMinutes: Number(diaryCell_(row, columns, ["Screen Time Min", "Screen Time Minutes"])) || 0,
    wakeTime: String(diaryCell_(row, columns, ["Wake Time", "Wake Up Time"]) || ""),
    sleepTime: String(diaryCell_(row, columns, ["Sleep Time", "Sleeping Time"]) || ""),
    activities: String(diaryCell_(row, columns, ["Activities", "Daily Activities"]) || ""),
    tasks: diaryJsonArray_(diaryCell_(row, columns, ["Task Completion"]), []),
    notes: String(diaryCell_(row, columns, ["Note", "Notes"]) || ""),
    createdAt: String(diaryCell_(row, columns, ["Created At", "Time", "Timestamp"]) || ""),
    updatedAt: String(diaryCell_(row, columns, ["Updated At", "Time", "Timestamp"]) || "")
  };
}

function diaryJsonArray_(value, fallback) {
  try { var parsed = JSON.parse(String(value || "")); if (Array.isArray(parsed)) return parsed; } catch (error) {}
  return fallback;
}
function diaryDateValue_(value) {
  if (value instanceof Date && !isNaN(value.getTime())) return Utilities.formatDate(value, SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone(), "yyyy-MM-dd");
  return String(value || "");
}

function diarySaveEntry_(userId, entry) {
  var value = diaryValidateEntry_(entry);
  var sheet = diaryEntriesSheet_();
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var lastRow = sheet.getLastRow();
    var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
    var columns = diaryEntryColumns_(headers);
    var rows = lastRow < 2 ? [] : sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
    var existingRow = 0;
    var sameDateRow = 0;
    var createdAt = new Date().toISOString();
    for (var i = 0; i < rows.length; i++) {
      if (String(diaryCell_(rows[i], columns, ["User ID"])) !== userId) continue;
      if (value.entryId && String(diaryCell_(rows[i], columns, ["Entry ID"])) === value.entryId) existingRow = i + 2;
      if (diaryDateValue_(diaryCell_(rows[i], columns, ["Date"])) === value.date) sameDateRow = i + 2;
    }
    if (value.entryId && !existingRow) throw new Error("This diary entry is not available.");
    if (sameDateRow && sameDateRow !== existingRow) throw new Error("An entry already exists for this date.");
    if (existingRow) createdAt = String(diaryCell_(rows[existingRow - 2], columns, ["Created At", "Time", "Timestamp"]) || createdAt);
    var entryId = value.entryId || "DE-" + Utilities.getUuid().replace(/-/g, "").slice(0, 16).toUpperCase();
    var now = new Date().toISOString();
    var taskJson = JSON.stringify(value.tasks);
    var values = {};
    function put(keys, data) { keys.forEach(function (key) { values[diaryKey_(key)] = data; }); }
    put(["User ID"], userId); put(["Entry ID"], entryId); put(["Date"], value.date); put(["Day"], value.day);
    put(["Prayer Tracking"], JSON.stringify(value.prayers)); put(["Screen Time Min", "Screen Time Minutes"], value.screenTimeMinutes);
    put(["Wake Time", "Wake Up Time"], value.wakeTime); put(["Sleep Time", "Sleeping Time"], value.sleepTime);
    put(["Activities", "Daily Activities"], value.activities); put(["Task Completion"], taskJson); put(["Note", "Notes"], value.notes);
    put(["Time", "Timestamp", "Created At"], createdAt); put(["Updated At"], now); put(["Name"], diaryFindUserById_(userId).fullName);
    ["Fajr", "Zuhr", "Asr", "Maghrib", "Isha"].forEach(function (name, index) { put([name], value.prayers[index].status); put([name + " Reason"], value.prayers[index].reason); });
    put(["Quran"], value.tasks.some(function (task) { return task.id === "quran" && task.completed; }));
    put(["Lecture"], value.tasks.some(function (task) { return task.id === "lecture" && task.completed; }));
    put(["Sleep Duration Min", "Sleep Duration Minutes", "Sleep Minutes"], diarySleepMinutes_(value.wakeTime, value.sleepTime));
    var row = headers.map(function (header) { return values[diaryKey_(header)] !== undefined ? values[diaryKey_(header)] : (existingRow ? rows[existingRow - 2][columns[diaryKey_(header)]] : ""); });
    if (existingRow) sheet.getRange(existingRow, 1, 1, row.length).setValues([row]); else sheet.appendRow(row);
    return diaryEntryFromRow_(row, columns);
  } finally {
    lock.releaseLock();
  }
}

// Temporary, append-only diary save while account creation is paused.
// It intentionally never reads, edits, deletes, or assigns an owner to rows.
function diaryCreateGuestToken_() {
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, "").toLowerCase();
}

function diaryGuestTokenHash_(token) {
  var value = String(token || "");
  if (!/^[a-f0-9]{64}$/.test(value)) throw new Error("The guest session is invalid. Refresh the app to start a new session.");
  var digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, value, Utilities.Charset.UTF_8);
  return Utilities.base64EncodeWebSafe(digest).replace(/=+$/, "");
}

function diaryReadGuestEntries_(token) {
  var wantedHash = diaryGuestTokenHash_(token);
  var sheet = diaryEntriesSheet_();
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
  var columns = diaryEntryColumns_(headers);
  var hashColumn = columns[diaryKey_("Guest Session Hash")];
  if (hashColumn === undefined) return [];
  var rows = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
  return rows.filter(function (row) {
    return diaryConstantEqual_(String(row[hashColumn] || ""), wantedHash);
  }).map(function (row) { return diaryEntryFromRow_(row, columns); });
}

function diarySaveGuestEntry_(entry, token) {
  var guestHash = diaryGuestTokenHash_(token);
  var value = diaryValidateEntry_(entry);
  if (value.entryId) throw new Error("Guest diary entries can only be added as new records.");
  var sheet = diaryEntriesSheet_();
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
    var entryId = "DE-" + Utilities.getUuid().replace(/-/g, "").slice(0, 16).toUpperCase();
    var now = new Date().toISOString();
    var values = {};
    function put(keys, data) { keys.forEach(function (key) { values[diaryKey_(key)] = data; }); }
    put(["User ID"], "");
    put(["Entry ID"], entryId);
    put(["Date"], value.date);
    put(["Day"], value.day);
    put(["Prayer Tracking"], JSON.stringify(value.prayers));
    put(["Screen Time Min", "Screen Time Minutes"], value.screenTimeMinutes);
    put(["Wake Time", "Wake Up Time"], value.wakeTime);
    put(["Sleep Time", "Sleeping Time"], value.sleepTime);
    put(["Activities", "Daily Activities"], value.activities);
    put(["Task Completion"], JSON.stringify(value.tasks));
    put(["Note", "Notes"], value.notes);
    put(["Time", "Timestamp", "Created At"], now);
    put(["Updated At"], now);
    put(["Name"], "Guest");
    put(["Guest Session Hash"], guestHash);
    ["Fajr", "Zuhr", "Asr", "Maghrib", "Isha"].forEach(function (name, index) {
      put([name], value.prayers[index].status);
      put([name + " Reason"], value.prayers[index].reason);
    });
    put(["Quran"], value.tasks.some(function (task) { return task.id === "quran" && task.completed; }));
    put(["Lecture"], value.tasks.some(function (task) { return task.id === "lecture" && task.completed; }));
    put(["Sleep Duration Min", "Sleep Duration Minutes", "Sleep Minutes"], diarySleepMinutes_(value.wakeTime, value.sleepTime));
    var row = headers.map(function (header) { return values[diaryKey_(header)] !== undefined ? values[diaryKey_(header)] : ""; });
    sheet.appendRow(row);
    return diaryEntryFromRow_(row, diaryEntryColumns_(headers));
  } finally {
    lock.releaseLock();
  }
}

function diarySleepMinutes_(wake, sleep) {
  if (!wake || !sleep) return "";
  var parse = function (value) { var parts = value.split(":"); return Number(parts[0]) * 60 + Number(parts[1]); };
  var minutes = parse(wake) - parse(sleep);
  return minutes < 0 ? minutes + 1440 : minutes;
}

function diaryValidateEntry_(entry) {
  if (!entry || typeof entry !== "object") throw new Error("Diary entry is required.");
  var date = String(entry.date || "");
  var parsedDate = new Date(date + "T00:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(parsedDate.getTime()) ||
      Utilities.formatDate(parsedDate, "UTC", "yyyy-MM-dd") !== date) {
    throw new Error("Choose a valid diary date.");
  }
  var tasks = Array.isArray(entry.tasks) ? entry.tasks : [];
  if (!tasks.length || tasks.length > 30) throw new Error("Add between 1 and 30 tasks.");
  tasks = tasks.map(function (task) {
    if (!task || !/^[A-Za-z0-9_-]{1,40}$/.test(String(task.id || ""))) throw new Error("A task has an invalid ID.");
    var title = String(task.title || "").trim();
    if (!title || title.length > 120) throw new Error("Task names must be 1 to 120 characters.");
    return { id: String(task.id), title: title, completed: task.completed === true };
  });
  var prayers = Array.isArray(entry.prayers) ? entry.prayers : [];
  if (prayers.length !== 5) throw new Error("Track all five daily prayers.");
  prayers = prayers.map(function (prayer) {
    var status = String(prayer && prayer.status || "");
    if (["Jamaat", "Alone", "Not prayed"].indexOf(status) < 0) throw new Error("Choose a valid prayer status.");
    var reason = String(prayer.reason || "").trim();
    if (status !== "Jamaat" && !reason) throw new Error("Add a reason for each prayer not performed in congregation.");
    if (reason.length > 500) throw new Error("Prayer reasons must be 500 characters or fewer.");
    return { status: status, reason: reason };
  });
  var screenTime = Number(entry.screenTimeMinutes);
  var day = Number(entry.day);
  if (!Number.isInteger(screenTime) || screenTime < 0 || screenTime > 1440) throw new Error("Screen time must be between 0 and 1,440 minutes.");
  if (!Number.isInteger(day) || day < 1 || day > 100000) throw new Error("Day must be a positive whole number.");
  var timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  var wakeTime = String(entry.wakeTime || "");
  var sleepTime = String(entry.sleepTime || "");
  if ((wakeTime && !timePattern.test(wakeTime)) || (sleepTime && !timePattern.test(sleepTime))) throw new Error("Enter valid wake and sleep times.");
  var activities = String(entry.activities || "");
  var notes = String(entry.notes || "");
  if (activities.length > 5000 || notes.length > 5000) throw new Error("Activities and notes must be 5,000 characters or fewer.");
  return {
    entryId: String(entry.entryId || ""),
    date: date,
    day: day,
    prayers: prayers,
    screenTimeMinutes: screenTime,
    wakeTime: wakeTime,
    sleepTime: sleepTime,
    activities: activities,
    tasks: tasks,
    notes: notes
  };
}

function diaryDeleteEntry_(userId, entryId) {
  var id = String(entryId || "");
  if (!id) throw new Error("Choose a diary entry to delete.");
  var sheet = diaryEntriesSheet_();
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) throw new Error("This diary entry is not available.");
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
  var columns = diaryEntryColumns_(headers);
  var rows = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
  for (var i = 0; i < rows.length; i++) {
    if (String(diaryCell_(rows[i], columns, ["Entry ID"])) === id && String(diaryCell_(rows[i], columns, ["User ID"])) === userId) {
      sheet.deleteRow(i + 2);
      return true;
    }
  }
  throw new Error("This diary entry is not available.");
}

function diarySetLeaderboardOptIn_(user, enabled) {
  var sheet = diaryUsersSheet_();
  sheet.getRange(user.row, 7).setValue(enabled);
  user.leaderboardOptIn = enabled;
  return diaryPublicProfile_(user);
}

function diaryRevokeSessions_(user) {
  diaryUsersSheet_().getRange(user.row, 8).setValue(user.sessionVersion + 1);
  return true;
}

function diaryLeaderboard_(period) {
  var allowed = ["today", "week", "month", "overall"];
  if (allowed.indexOf(period) < 0) throw new Error("Choose a valid leaderboard period.");
  var book = SpreadsheetApp.getActiveSpreadsheet();
  var usersSheet = diaryUsersSheet_();
  var entriesSheet = diaryEntriesSheet_();
  var users = usersSheet.getLastRow() < 2 ? [] : usersSheet.getRange(2, 1, usersSheet.getLastRow() - 1, DIARY_USERS_HEADERS_.length).getValues();
  var entryHeaders = entriesSheet.getRange(1, 1, 1, entriesSheet.getLastColumn()).getDisplayValues()[0];
  var entryColumns = diaryEntryColumns_(entryHeaders);
  var entries = entriesSheet.getLastRow() < 2 ? [] : entriesSheet.getRange(2, 1, entriesSheet.getLastRow() - 1, entryHeaders.length).getValues();
  var today = new Date();
  var start = new Date(today);
  if (period === "today") start.setHours(0, 0, 0, 0);
  else if (period === "week") start.setDate(start.getDate() - 6);
  else if (period === "month") start.setDate(start.getDate() - 29);
  var startDate = period === "overall" ? "0000-01-01" : Utilities.formatDate(start, book.getSpreadsheetTimeZone(), "yyyy-MM-dd");
  var endDate = Utilities.formatDate(today, book.getSpreadsheetTimeZone(), "yyyy-MM-dd");
  var userRows = users.filter(function (row) { return row[5] === "Active" && row[6] === true; });
  var results = userRows.map(function (user) {
    var selected = entries.filter(function (row) {
      var date = diaryDateValue_(diaryCell_(row, entryColumns, ["Date"]));
      return String(diaryCell_(row, entryColumns, ["User ID"])) === String(user[0]) && date >= startDate && date <= endDate;
    });
    var completed = 0;
    var total = 0;
    var activeDates = {};
    selected.forEach(function (row) {
      activeDates[diaryDateValue_(diaryCell_(row, entryColumns, ["Date"]))] = true;
      diaryJsonArray_(diaryCell_(row, entryColumns, ["Task Completion"]), []).forEach(function (task) {
        total++;
        if (task.completed === true) completed++;
      });
    });
    if (!total) return null;
    var completion = completed / total;
    var days = Object.keys(activeDates).length;
    var available = period === "today" ? 1 : period === "week" ? 7 : period === "month" ? 30 : Math.max(1, Math.min(365, Math.floor((today.getTime() - new Date(user[4]).getTime()) / 86400000) + 1));
    var consistency = Math.min(days / available, 1);
    var points = Math.round((completion * 0.75 + consistency * 0.25) * 100);
    return {
      name: String(user[1]),
      initials: String(user[1]).split(/\s+/).slice(0, 2).map(function (part) { return part.charAt(0).toUpperCase(); }).join(""),
      completedTasks: completed,
      completionPercent: Math.round(completion * 100),
      consistencyPercent: Math.round(consistency * 100),
      productivityPoints: points,
      rating: points >= 85 ? "Excellent" : points >= 70 ? "Strong" : points >= 50 ? "Developing" : "Getting started"
    };
  }).filter(Boolean);
  results.sort(function (a, b) { return b.productivityPoints - a.productivityPoints || b.completionPercent - a.completionPercent || a.name.localeCompare(b.name); });
  return results.slice(0, 100).map(function (item, index) {
    item.rank = index + 1;
    return item;
  });
}

function diaryEmail_(value) {
  var email = String(value || "").trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Enter a valid email address.");
  return email;
}

function diaryName_(value) {
  var name = String(value || "").trim().replace(/\s+/g, " ");
  if (!name || name.length > 80) throw new Error("Enter a name between 1 and 80 characters.");
  return name;
}

function diaryHash_(value) {
  var secret = PropertiesService.getScriptProperties().getProperty("TOKEN_SECRET");
  if (!secret || secret.length < 32) throw new Error("The service has not been configured.");
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(String(value), secret)).replace(/=+$/, "");
}

function diarySign_(value) {
  var secret = PropertiesService.getScriptProperties().getProperty("TOKEN_SECRET");
  if (!secret || secret.length < 32) throw new Error("The service has not been configured.");
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(String(value), secret)).replace(/=+$/, "");
}

function diaryConstantEqual_(left, right) {
  if (left.length !== right.length) return false;
  var diff = 0;
  for (var i = 0; i < left.length; i++) diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return diff === 0;
}

function diaryJson_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}
