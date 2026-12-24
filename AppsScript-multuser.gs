/**
 * Daily Diary Multi-User Backend (Google Apps Script)
 *
 * Authentication & authorization contract (Phase 2 — Firebase via Netlify Proxy):
 * - Every POST request must include proxySecret matching Script Properties
 *   PROXY_SECRET (verified in constant time before any action runs).
 * - All private actions require verifiedAuth:
 *     { uid, email, emailVerified, name, picture }
 *   produced exclusively by the Netlify Function after RS256 Firebase ID token
 *   verification. Client-supplied userId, uid, role, email, or name fields are
 *   never trusted as authentication authority.
 * - Users are mapped strictly by Firebase_UID in Sheet2. Existing accounts and
 *   legacy Sheet1 rows without a verified User ID are never claimed by name or
 *   email automatically.
 * - Guest saving and legacy email/password actions are disabled.
 * - Public leaderboard (getLeaderboard) returns anonymized, opted-in summaries
 *   only. Full analytics and legacy archive rows require Role === "admin".
 * - Run setupDailyDiarySheets() manually after review to append missing headers
 *   without shifting, deleting, or rewriting existing Sheet1/Sheet2 rows.
 */

var DIARY_USERS_HEADERS_ = [
  "User ID",
  "Full Name",
  "Email",
  "Password Hash",
  "Registration Date",
  "Account Status",
  "Leaderboard Opt-In",
  "Session Version",
  "Reset Code Hash",
  "Reset Code Expiry",
  "Reset Attempts",
  "Firebase_UID",
  "Auth_Provider",
  "Email_Verified",
  "Photo_URL",
  "Role",
  "Last_Login_At"
];

var DIARY_LEGACY_ENTRIES_HEADERS_ = [
  "Time",
  "Name",
  "Date",
  "Day",
  "Quran",
  "Lecture",
  "Fajr",
  "Fajr Reason",
  "Zuhr",
  "Zuhr Reason",
  "Asr",
  "Asr Reason",
  "Maghrib",
  "Maghrib Reason",
  "Isha",
  "Isha Reason",
  "Screen Time Min",
  "Note",
  "Wake Time",
  "Sleep Time",
  "Sleep Duration Min",
  "Activities"
];

var DIARY_ENTRIES_HEADERS_ = [
  "User ID",
  "Entry ID",
  "Date",
  "Day",
  "Prayer Tracking",
  "Screen Time Min",
  "Wake Time",
  "Sleep Time",
  "Activities",
  "Task Completion",
  "Note",
  "Created At",
  "Updated At",
  "Guest Session Hash"
];

var DIARY_PRAYERS_ = ["Fajr", "Zuhr", "Asr", "Maghrib", "Isha"];
var DIARY_DISABLED_ACTIONS_ = [
  "startGuestSession",
  "getGuestEntries",
  "saveGuestEntry",
  "register",
  "registerUser",
  "login",
  "getAuthRecord",
  "createSession",
  "requestPasswordReset",
  "resetPassword",
  "logout"
];

function doGet() {
  return diaryJson_({
    ok: true,
    service: "Daily Diary API",
    version: 2,
    status: "ok"
  });
}

function doPost(e) {
  try {
    var rawBody = e && e.postData && e.postData.contents;
    var request;
    try {
      request = JSON.parse(rawBody || "{}");
    } catch (parseError) {
      return diaryJsonError_(400, "The request must contain valid JSON.");
    }
    if (!request || typeof request !== "object" || Array.isArray(request)) {
      return diaryJsonError_(400, "Invalid request payload.");
    }

    // Verify shared proxy secret before processing any request (including leaderboard).
    var expectedSecret = PropertiesService.getScriptProperties().getProperty("PROXY_SECRET");
    if (!expectedSecret || typeof request.proxySecret !== "string" || !diaryConstantEqual_(request.proxySecret, expectedSecret)) {
      return diaryJsonError_(403, "Unauthorized service request.");
    }

    var action = typeof request.action === "string" ? request.action.trim() : "";
    if (!action || DIARY_DISABLED_ACTIONS_.indexOf(action) >= 0) {
      return diaryJsonError_(400, "Unsupported request.");
    }

    // Note: Do NOT run setupDailyDiarySheets() automatically during user requests.
    var result;
    if (action === "getLeaderboard") {
      result = { leaderboard: diaryLeaderboard_(request.period) };
      return diaryJson_({ ok: true, data: result });
    }

    // All other actions strictly require verified Firebase claims from the proxy.
    var verifiedAuth = diaryValidateVerifiedAuth_(request.verifiedAuth);
    var user = diaryFindOrCreateFirebaseUser_(verifiedAuth);
    diaryRequireActiveUser_(user);

    switch (action) {
      case "getProfile":
        result = { profile: diaryPublicProfile_(user) };
        break;
      case "getEntries":
        result = { entries: diaryReadEntries_(user.userId) };
        break;
      case "saveEntry":
        result = { entry: diarySaveEntry_(user, request.entry) };
        break;
      case "deleteEntry":
        result = { deleted: diaryDeleteEntry_(user.userId, request.entryId) };
        break;
      case "setLeaderboardOptIn":
        if (typeof request.enabled !== "boolean") {
          throw diaryHttpError_(400, "Opt-in setting must be a boolean.");
        }
        result = { profile: diarySetLeaderboardOptIn_(user, request.enabled) };
        break;
      case "getAdminAnalytics":
        diaryRequireAdmin_(user);
        result = diaryAdminAnalytics_();
        break;
      default:
        throw diaryHttpError_(400, "Unsupported request.");
    }

    return diaryJson_({ ok: true, data: result });
  } catch (error) {
    var status = error && error.httpStatus ? error.httpStatus : 400;
    var message = error && error.message ? String(error.message) : "The request could not be completed.";
    console.error("Daily Diary API request failed: " + message);
    return diaryJsonError_(status, message);
  }
}

/**
 * Explicit manual setup/migration function.
 * Run manually from the Apps Script editor ONLY after taking a spreadsheet backup
 * and reviewing the changes. Appends missing headers without shifting, deleting,
 * or rewriting existing Sheet1 or Sheet2 data rows.
 */
function setupDailyDiarySheets() {
  diaryEnsureSheets_();
}

function diaryEnsureSheets_() {
  var book = SpreadsheetApp.getActiveSpreadsheet();
  if (!book) throw new Error("Bind this script to its Google spreadsheet first.");
  diaryEnsureUserSheet_(book);
  diaryEnsureDiarySheet_(book.getSheetByName("Sheet1"));
}

function diaryUsersSheet_() {
  var book = SpreadsheetApp.getActiveSpreadsheet();
  if (!book) throw new Error("Bind this script to its Google spreadsheet first.");
  var sheet = book.getSheetByName("Sheet2");
  if (!sheet) throw diaryHttpError_(503, "Sheet2 was not found.");
  return sheet;
}

function diaryEntriesSheet_() {
  var book = SpreadsheetApp.getActiveSpreadsheet();
  if (!book) throw new Error("Bind this script to its Google spreadsheet first.");
  var sheet = book.getSheetByName("Sheet1");
  if (!sheet) throw diaryHttpError_(503, "Sheet1 was not found.");
  return sheet;
}

function diaryEnsureUserSheet_(book) {
  var sheet = book.getSheetByName("Sheet2") || book.insertSheet("Sheet2");
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, DIARY_USERS_HEADERS_.length).setValues([DIARY_USERS_HEADERS_]);
    sheet.setFrozenRows(1);
    return;
  }

  var width = Math.max(sheet.getLastColumn(), 1);
  var existing = sheet.getRange(1, 1, 1, width).getDisplayValues()[0].map(String);
  var requiredBase = [
    "User ID",
    "Full Name",
    "Email",
    "Password Hash",
    "Registration Date",
    "Account Status"
  ];

  if (
    existing.length < requiredBase.length ||
    requiredBase.some(function (header, index) { return diaryKey_(existing[index]) !== diaryKey_(header); })
  ) {
    throw new Error("Sheet2 headers must begin with User_ID, Full_Name, Email, Password_Hash, Registration_Date, Account_Status. No rows were changed.");
  }

  var present = {};
  existing.forEach(function (header) {
    var key = diaryKey_(header);
    if (key) present[key] = true;
  });

  var missing = DIARY_USERS_HEADERS_.filter(function (header) {
    return !present[diaryKey_(header)];
  });

  if (missing.length > 0) {
    sheet.getRange(1, existing.length + 1, 1, missing.length).setValues([missing]);
  }
  sheet.setFrozenRows(1);
}

function diaryEnsureDiarySheet_(sheet) {
  if (!sheet) throw new Error("Sheet1 tab was not found. Keep Sheet1 as the diary data sheet.");
  if (sheet.getLastRow() === 0) {
    var initialHeaders = DIARY_LEGACY_ENTRIES_HEADERS_.slice();
    var initPresent = {};
    initialHeaders.forEach(function (h) { initPresent[diaryKey_(h)] = true; });
    DIARY_ENTRIES_HEADERS_.forEach(function (h) {
      if (!initPresent[diaryKey_(h)]) initialHeaders.push(h);
    });
    sheet.getRange(1, 1, 1, initialHeaders.length).setValues([initialHeaders]);
    sheet.setFrozenRows(1);
    return;
  }

  var lastColumn = Math.max(sheet.getLastColumn(), 1);
  var existing = sheet.getRange(1, 1, 1, lastColumn).getDisplayValues()[0].map(String);
  var present = {};
  existing.forEach(function (header) {
    var key = diaryKey_(header);
    if (key) present[key] = true;
  });

  var missing = DIARY_ENTRIES_HEADERS_.filter(function (header) {
    return !present[diaryKey_(header)];
  });

  if (missing.length > 0) {
    sheet.getRange(1, existing.length + 1, 1, missing.length).setValues([missing]);
  }
  sheet.setFrozenRows(1);
}

function diaryKey_(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function diaryColumnMap_(headers) {
  var result = {};
  headers.forEach(function (header, index) {
    var key = diaryKey_(header);
    if (key && result[key] === undefined) result[key] = index;
  });
  return result;
}

function diaryCell_(row, columns, names) {
  for (var i = 0; i < names.length; i++) {
    var key = diaryKey_(names[i]);
    if (columns[key] !== undefined) return row[columns[key]];
  }
  return "";
}

function diarySetCellByHeader_(sheet, rowNumber, columns, headerName, value) {
  var colIndex = columns[diaryKey_(headerName)];
  if (colIndex !== undefined) {
    sheet.getRange(rowNumber, colIndex + 1).setValue(value);
  }
}

function diaryReadUserHeaders_(sheet) {
  var width = Math.max(sheet.getLastColumn(), 1);
  var headers = sheet.getRange(1, 1, 1, width).getDisplayValues()[0].map(String);
  var columns = diaryColumnMap_(headers);
  if (columns[diaryKey_("Firebase_UID")] === undefined || columns[diaryKey_("Role")] === undefined) {
    throw diaryHttpError_(503, "Sheet2 Firebase columns are not set up yet. Run setupDailyDiarySheets() after review.");
  }
  return { headers: headers, columns: columns };
}

function diaryUserFromRow_(rowNumber, row, columns) {
  var optInRaw = diaryCell_(row, columns, ["Leaderboard Opt-In"]);
  var verifiedRaw = diaryCell_(row, columns, ["Email_Verified", "Email Verified"]);
  var roleRaw = String(diaryCell_(row, columns, ["Role"]) || "").trim().toLowerCase();
  return {
    row: rowNumber,
    userId: String(diaryCell_(row, columns, ["User ID", "User_ID"]) || "").trim(),
    fullName: String(diaryCell_(row, columns, ["Full Name", "Full_Name"]) || "").trim(),
    email: String(diaryCell_(row, columns, ["Email"]) || "").trim().toLowerCase(),
    registeredAt: diaryCell_(row, columns, ["Registration Date", "Registration_Date"]),
    accountStatus: String(diaryCell_(row, columns, ["Account Status", "Account_Status"]) || "").trim(),
    leaderboardOptIn: optInRaw === true || String(optInRaw).toLowerCase() === "true",
    sessionVersion: Number(diaryCell_(row, columns, ["Session Version"])) || 0,
    firebaseUid: String(diaryCell_(row, columns, ["Firebase_UID", "Firebase UID"]) || "").trim(),
    authProvider: String(diaryCell_(row, columns, ["Auth_Provider", "Auth Provider"]) || "").trim(),
    emailVerified: verifiedRaw === true || String(verifiedRaw).toLowerCase() === "true",
    photoURL: String(diaryCell_(row, columns, ["Photo_URL", "Photo URL"]) || "").trim(),
    role: roleRaw === "admin" ? "admin" : "user",
    lastLoginAt: String(diaryCell_(row, columns, ["Last_Login_At", "Last Login At"]) || "").trim()
  };
}

function diaryValidateVerifiedAuth_(verifiedAuth) {
  if (!verifiedAuth || typeof verifiedAuth !== "object" || Array.isArray(verifiedAuth)) {
    throw diaryHttpError_(401, "Verified authentication is required.");
  }
  var uid = typeof verifiedAuth.uid === "string" ? verifiedAuth.uid.trim() : "";
  if (!uid || uid.length > 128) {
    throw diaryHttpError_(401, "Verified Firebase UID is missing or invalid.");
  }

  var email = typeof verifiedAuth.email === "string" ? verifiedAuth.email.trim().toLowerCase() : "";
  if (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
    email = "";
  }

  var name = typeof verifiedAuth.name === "string" ? verifiedAuth.name.trim().replace(/\s+/g, " ") : "";
  if (name.length > 80) name = name.slice(0, 80);

  var picture = typeof verifiedAuth.picture === "string" ? verifiedAuth.picture.trim() : "";
  if (picture && (picture.length > 1000 || !/^https:\/\//i.test(picture))) {
    picture = "";
  }

  return {
    uid: uid,
    email: email,
    emailVerified: verifiedAuth.emailVerified === true,
    name: name || (email ? email.split("@")[0].slice(0, 80) : "Daily Diary User"),
    picture: picture
  };
}

function diaryFindUserByFirebaseUid_(uid, sheet, columns) {
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return null;
  var headersWidth = sheet.getLastColumn();
  var uidCol = columns[diaryKey_("Firebase_UID")];
  if (uidCol === undefined) return null;
  var rows = sheet.getRange(2, 1, lastRow - 1, headersWidth).getValues();
  for (var i = 0; i < rows.length; i++) {
    var rowUid = String(rows[i][uidCol] || "").trim();
    if (rowUid && diaryConstantEqual_(rowUid, uid)) {
      return diaryUserFromRow_(i + 2, rows[i], columns);
    }
  }
  return null;
}

/**
 * Maps a verified Firebase user strictly by Firebase_UID.
 * - Existing accounts without Firebase_UID are NEVER matched by email or name.
 * - New users receive a new internal User_ID and default role "user".
 * - Role, Account_Status, Password_Hash, and Leaderboard Opt-In are never
 *   overwritten from Firebase claims on sign-in.
 */
function diaryFindOrCreateFirebaseUser_(verifiedAuth) {
  var sheet = diaryUsersSheet_();
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var meta = diaryReadUserHeaders_(sheet);
    var headers = meta.headers;
    var columns = meta.columns;
    var existing = diaryFindUserByFirebaseUid_(verifiedAuth.uid, sheet, columns);
    var nowIso = new Date().toISOString();

    if (existing) {
      if (String(existing.accountStatus).toLowerCase() === "active") {
        if (verifiedAuth.name && existing.fullName !== verifiedAuth.name) {
          diarySetCellByHeader_(sheet, existing.row, columns, "Full Name", verifiedAuth.name);
          existing.fullName = verifiedAuth.name;
        }
        if (verifiedAuth.email && existing.email !== verifiedAuth.email) {
          diarySetCellByHeader_(sheet, existing.row, columns, "Email", verifiedAuth.email);
          existing.email = verifiedAuth.email;
        }
        if (existing.emailVerified !== verifiedAuth.emailVerified) {
          diarySetCellByHeader_(sheet, existing.row, columns, "Email_Verified", verifiedAuth.emailVerified);
          existing.emailVerified = verifiedAuth.emailVerified;
        }
        if (verifiedAuth.picture && existing.photoURL !== verifiedAuth.picture) {
          diarySetCellByHeader_(sheet, existing.row, columns, "Photo_URL", verifiedAuth.picture);
          existing.photoURL = verifiedAuth.picture;
        }
        var lastMs = existing.lastLoginAt ? Date.parse(existing.lastLoginAt) : 0;
        if (!lastMs || isNaN(lastMs) || Date.now() - lastMs > 300000) {
          diarySetCellByHeader_(sheet, existing.row, columns, "Last_Login_At", nowIso);
          existing.lastLoginAt = nowIso;
        }
      }
      return existing;
    }

    var newUserId = "DD-" + Utilities.getUuid().replace(/-/g, "").slice(0, 12).toUpperCase();
    var values = {};
    function put(header, data) { values[diaryKey_(header)] = data; }
    put("User ID", newUserId);
    put("Full Name", verifiedAuth.name);
    put("Email", verifiedAuth.email);
    put("Password Hash", "");
    put("Registration Date", nowIso);
    put("Account Status", "Active");
    put("Leaderboard Opt-In", false);
    put("Session Version", 0);
    put("Reset Code Hash", "");
    put("Reset Code Expiry", "");
    put("Reset Attempts", 0);
    put("Firebase_UID", verifiedAuth.uid);
    put("Auth_Provider", "google.com");
    put("Email_Verified", verifiedAuth.emailVerified);
    put("Photo_URL", verifiedAuth.picture);
    put("Role", "user");
    put("Last_Login_At", nowIso);

    var row = headers.map(function (header) {
      var key = diaryKey_(header);
      return values[key] !== undefined ? values[key] : "";
    });
    sheet.appendRow(row);
    return diaryUserFromRow_(sheet.getLastRow(), row, columns);
  } finally {
    lock.releaseLock();
  }
}

function diaryRequireActiveUser_(user) {
  if (!user || !user.userId) {
    throw diaryHttpError_(401, "Account not available.");
  }
  if (String(user.accountStatus || "").trim().toLowerCase() !== "active") {
    throw diaryHttpError_(403, "This account is suspended or inactive.");
  }
}

function diaryRequireAdmin_(user) {
  diaryRequireActiveUser_(user);
  if (String(user.role || "").trim().toLowerCase() !== "admin") {
    throw diaryHttpError_(403, "Admin access required.");
  }
}

function diaryPublicProfile_(user) {
  return {
    userId: user.userId,
    fullName: user.fullName,
    email: user.email,
    emailVerified: user.emailVerified === true,
    photoURL: user.photoURL || "",
    registeredAt: user.registeredAt,
    leaderboardOptIn: user.leaderboardOptIn === true,
    role: user.role === "admin" ? "admin" : "user",
    authProvider: user.authProvider || "google.com"
  };
}

function diaryReadEntries_(userId) {
  var sheet = diaryEntriesSheet_();
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
  var columns = diaryColumnMap_(headers);
  if (columns[diaryKey_("User ID")] === undefined) return [];
  var rows = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
  return rows.filter(function (row) {
    var ownerId = String(diaryCell_(row, columns, ["User ID", "User_ID"]) || "").trim();
    return Boolean(ownerId) && ownerId === userId;
  }).map(function (row) {
    return diaryEntryFromRow_(row, columns);
  });
}

function diaryNormalizePrayerStatus_(value, allowInvalidFallback) {
  if (value === null || value === undefined) return "";
  var raw = String(value).trim();
  if (!raw) return "";
  var s = raw.toLowerCase();
  if (["j", "jamaat", "jamaat ke sath", "\u062c\u0645\u0627\u0639\u062a", "\u062c\u0645\u0627\u0639\u062a \u06a9\u06d2 \u0633\u0627\u062a\u06be"].indexOf(s) >= 0) {
    return "Jamaat";
  }
  if (["a", "alone", "akele", "\u0627\u06a9\u06cc\u0644\u06d2"].indexOf(s) >= 0) {
    return "Alone";
  }
  if (s === "q" || s.indexOf("qaza") >= 0) {
    return "Qaza";
  }
  if (["n", "nahi", "not prayed", "not performed", "did not perform", "\u0646\u06c1\u06cc\u06ba", "\u0646\u06c1\u06cc\u06ba \u067e\u0691\u06be\u06cc"].indexOf(s) >= 0) {
    return "Not prayed";
  }
  if (allowInvalidFallback) return "";
  throw diaryHttpError_(400, "Choose a valid prayer status.");
}

function diaryEntryFromRow_(row, columns) {
  var rawDay = diaryCell_(row, columns, ["Day"]);
  var dayValue = (rawDay === "" || rawDay === null || rawDay === undefined) ? "" : rawDay;

  var parsedPrayers = diaryJsonArray_(diaryCell_(row, columns, ["Prayer Tracking"]), null);
  var prayers = DIARY_PRAYERS_.map(function (name, index) {
    if (Array.isArray(parsedPrayers) && parsedPrayers[index] && typeof parsedPrayers[index] === "object") {
      var stored = parsedPrayers[index];
      var statusRaw = stored.status !== undefined ? stored.status : stored.s;
      var reasonRaw = stored.reason !== undefined ? stored.reason : stored.r;
      return {
        status: diaryNormalizePrayerStatus_(statusRaw, true),
        reason: String(reasonRaw || "").trim()
      };
    }
    // Preserve empty/unselected prayer status; NEVER default to Jamaat.
    var colStatus = diaryCell_(row, columns, [name]);
    return {
      status: diaryNormalizePrayerStatus_(colStatus, true),
      reason: String(diaryCell_(row, columns, [name + " Reason"]) || "").trim()
    };
  });

  var tasks = diaryJsonArray_(diaryCell_(row, columns, ["Task Completion"]), null);
  if (!Array.isArray(tasks)) {
    tasks = [];
    var quranCell = diaryCell_(row, columns, ["Quran"]);
    var lectureCell = diaryCell_(row, columns, ["Lecture"]);
    if (quranCell !== "" && quranCell !== null && quranCell !== undefined) {
      tasks.push({ id: "quran", title: "Read Quran", completed: diaryToBool_(quranCell) });
    }
    if (lectureCell !== "" && lectureCell !== null && lectureCell !== undefined) {
      tasks.push({ id: "lecture", title: "Listen to a lecture", completed: diaryToBool_(lectureCell) });
    }
  }

  var rawScreen = diaryCell_(row, columns, ["Screen Time Min", "Screen Time Minutes"]);
  var screenTime = (rawScreen === "" || rawScreen === null || rawScreen === undefined) ? 0 : (Number(rawScreen) || 0);

  return {
    entryId: String(diaryCell_(row, columns, ["Entry ID"]) || ""),
    date: diaryDateValue_(diaryCell_(row, columns, ["Date"])),
    day: dayValue,
    prayers: prayers,
    screenTimeMinutes: screenTime,
    wakeTime: String(diaryCell_(row, columns, ["Wake Time", "Wake Up Time"]) || ""),
    sleepTime: String(diaryCell_(row, columns, ["Sleep Time", "Sleeping Time"]) || ""),
    activities: String(diaryCell_(row, columns, ["Activities", "Daily Activities"]) || ""),
    tasks: tasks,
    notes: String(diaryCell_(row, columns, ["Note", "Notes"]) || ""),
    createdAt: String(diaryCell_(row, columns, ["Created At", "Time", "Timestamp"]) || ""),
    updatedAt: String(diaryCell_(row, columns, ["Updated At", "Time", "Timestamp"]) || "")
  };
}

function diaryToBool_(value) {
  if (value === true || value === 1) return true;
  var s = String(value || "").trim().toLowerCase();
  return ["1", "true", "yes", "y"].indexOf(s) >= 0;
}

function diaryJsonArray_(value, fallback) {
  try {
    var parsed = JSON.parse(String(value || ""));
    if (Array.isArray(parsed)) return parsed;
  } catch (error) {}
  return fallback;
}

function diaryDateValue_(value) {
  if (value instanceof Date && !isNaN(value.getTime())) {
    return Utilities.formatDate(value, SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone(), "yyyy-MM-dd");
  }
  return String(value || "").slice(0, 10);
}

function diarySaveEntry_(user, entry) {
  var value = diaryValidateEntry_(entry);
  var sheet = diaryEntriesSheet_();
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var lastRow = sheet.getLastRow();
    var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
    var columns = diaryColumnMap_(headers);
    if (columns[diaryKey_("User ID")] === undefined || columns[diaryKey_("Entry ID")] === undefined) {
      throw diaryHttpError_(503, "Sheet1 multi-user columns are not set up yet. Run setupDailyDiarySheets() after review.");
    }

    var rows = lastRow < 2 ? [] : sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
    var existingRow = 0;
    var sameDateRow = 0;
    var createdAt = new Date().toISOString();

    for (var i = 0; i < rows.length; i++) {
      var rowOwnerId = String(diaryCell_(rows[i], columns, ["User ID", "User_ID"]) || "").trim();
      if (!rowOwnerId || rowOwnerId !== user.userId) continue;
      if (value.entryId && String(diaryCell_(rows[i], columns, ["Entry ID"]) || "") === value.entryId) {
        existingRow = i + 2;
      }
      if (diaryDateValue_(diaryCell_(rows[i], columns, ["Date"])) === value.date) {
        sameDateRow = i + 2;
      }
    }

    if (value.entryId && !existingRow) {
      throw diaryHttpError_(404, "This diary entry is not available.");
    }
    if (sameDateRow && sameDateRow !== existingRow) {
      throw diaryHttpError_(409, "An entry already exists for this date.");
    }
    if (existingRow) {
      createdAt = String(diaryCell_(rows[existingRow - 2], columns, ["Created At", "Time", "Timestamp"]) || createdAt);
    }

    var entryId = value.entryId || "DE-" + Utilities.getUuid().replace(/-/g, "").slice(0, 16).toUpperCase();
    var now = new Date().toISOString();
    var values = {};
    function put(keys, data) {
      keys.forEach(function (key) { values[diaryKey_(key)] = data; });
    }

    put(["User ID"], user.userId);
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
    put(["Time", "Timestamp", "Created At"], createdAt);
    put(["Updated At"], now);
    put(["Name"], user.fullName);
    DIARY_PRAYERS_.forEach(function (name, index) {
      put([name], value.prayers[index].status);
      put([name + " Reason"], value.prayers[index].reason);
    });
    put(["Quran"], value.tasks.some(function (task) { return task.id === "quran" && task.completed; }));
    put(["Lecture"], value.tasks.some(function (task) { return task.id === "lecture" && task.completed; }));
    put(["Sleep Duration Min", "Sleep Duration Minutes", "Sleep Minutes"], diarySleepMinutes_(value.wakeTime, value.sleepTime));

    var row = headers.map(function (header) {
      var key = diaryKey_(header);
      if (values[key] !== undefined) return values[key];
      return existingRow ? rows[existingRow - 2][columns[key]] : "";
    });

    if (existingRow) sheet.getRange(existingRow, 1, 1, row.length).setValues([row]);
    else sheet.appendRow(row);

    return diaryEntryFromRow_(row, columns);
  } finally {
    lock.releaseLock();
  }
}

function diarySleepMinutes_(wake, sleep) {
  if (!wake || !sleep) return "";
  var parse = function (value) {
    var parts = value.split(":");
    return Number(parts[0]) * 60 + Number(parts[1]);
  };
  var minutes = parse(wake) - parse(sleep);
  return minutes < 0 ? minutes + 1440 : minutes;
}

function diaryValidateEntry_(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    throw diaryHttpError_(400, "Diary entry is required.");
  }

  var date = String(entry.date || "").trim();
  var parsedDate = new Date(date + "T00:00:00Z");
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    isNaN(parsedDate.getTime()) ||
    Utilities.formatDate(parsedDate, "UTC", "yyyy-MM-dd") !== date
  ) {
    throw diaryHttpError_(400, "Choose a valid diary date.");
  }

  // Day is optional: preserve blank "" when omitted.
  var day = "";
  if (entry.day !== "" && entry.day !== null && entry.day !== undefined) {
    var parsedDay = Number(entry.day);
    if (!Number.isInteger(parsedDay) || parsedDay < 1 || parsedDay > 100000) {
      throw diaryHttpError_(400, "Day must be a positive whole number.");
    }
    day = parsedDay;
  }

  var tasks = [];
  if (Array.isArray(entry.tasks)) {
    if (entry.tasks.length > 30) throw diaryHttpError_(400, "Add at most 30 tasks.");
    tasks = entry.tasks.map(function (task) {
      if (!task || !/^[A-Za-z0-9_-]{1,40}$/.test(String(task.id || ""))) {
        throw diaryHttpError_(400, "A task has an invalid ID.");
      }
      var title = String(task.title || "").trim();
      if (!title || title.length > 120) {
        throw diaryHttpError_(400, "Task names must be 1 to 120 characters.");
      }
      return { id: String(task.id), title: title, completed: task.completed === true };
    });
  } else {
    if (entry.quran !== undefined) {
      tasks.push({ id: "quran", title: "Read Quran", completed: entry.quran === true || entry.quran === 1 });
    }
    if (entry.lecture !== undefined) {
      tasks.push({ id: "lecture", title: "Listen to a lecture", completed: entry.lecture === true || entry.lecture === 1 });
    }
  }

  var rawPrayers = Array.isArray(entry.prayers) ? entry.prayers : (Array.isArray(entry.p) ? entry.p : []);
  if (rawPrayers.length !== 5) {
    throw diaryHttpError_(400, "Provide all five daily prayer slots.");
  }
  var prayers = rawPrayers.map(function (prayer) {
    var statusRaw = prayer && (prayer.status !== undefined ? prayer.status : prayer.s);
    var reasonRaw = prayer && (prayer.reason !== undefined ? prayer.reason : prayer.r);
    var status = diaryNormalizePrayerStatus_(statusRaw, false);
    var reason = String(reasonRaw || "").trim();
    if (status && status !== "Jamaat" && !reason) {
      throw diaryHttpError_(400, "Add a reason for each prayer not performed in congregation.");
    }
    if (reason.length > 500) {
      throw diaryHttpError_(400, "Prayer reasons must be 500 characters or fewer.");
    }
    return { status: status, reason: status === "Jamaat" ? "" : reason };
  });

  var screenRaw = entry.screenTimeMinutes !== undefined ? entry.screenTimeMinutes : entry.social;
  var screenTime = (screenRaw === "" || screenRaw === null || screenRaw === undefined) ? 0 : Number(screenRaw);
  if (!Number.isInteger(screenTime) || screenTime < 0 || screenTime > 1440) {
    throw diaryHttpError_(400, "Screen time must be between 0 and 1,440 minutes.");
  }

  var timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  var wakeTime = String(entry.wakeTime || "").trim();
  var sleepTime = String(entry.sleepTime || "").trim();
  if ((wakeTime && !timePattern.test(wakeTime)) || (sleepTime && !timePattern.test(sleepTime))) {
    throw diaryHttpError_(400, "Enter valid wake and sleep times.");
  }

  var activities = String(entry.activities || "");
  var notes = String(entry.notes !== undefined ? entry.notes : (entry.note || ""));
  if (activities.length > 5000 || notes.length > 5000) {
    throw diaryHttpError_(400, "Activities and notes must be 5,000 characters or fewer.");
  }

  return {
    entryId: String(entry.entryId || "").trim(),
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
  var id = String(entryId || "").trim();
  if (!id) throw diaryHttpError_(400, "Choose a diary entry to delete.");
  var sheet = diaryEntriesSheet_();
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) throw diaryHttpError_(404, "This diary entry is not available.");
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
    var columns = diaryColumnMap_(headers);
    if (columns[diaryKey_("User ID")] === undefined || columns[diaryKey_("Entry ID")] === undefined) {
      throw diaryHttpError_(404, "This diary entry is not available.");
    }
    var rows = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
    for (var i = 0; i < rows.length; i++) {
      var ownerId = String(diaryCell_(rows[i], columns, ["User ID", "User_ID"]) || "").trim();
      var rowEntryId = String(diaryCell_(rows[i], columns, ["Entry ID"]) || "").trim();
      if (ownerId && ownerId === userId && rowEntryId === id) {
        sheet.deleteRow(i + 2);
        return true;
      }
    }
    throw diaryHttpError_(404, "This diary entry is not available.");
  } finally {
    lock.releaseLock();
  }
}

function diarySetLeaderboardOptIn_(user, enabled) {
  var sheet = diaryUsersSheet_();
  var meta = diaryReadUserHeaders_(sheet);
  diarySetCellByHeader_(sheet, user.row, meta.columns, "Leaderboard Opt-In", enabled === true);
  user.leaderboardOptIn = enabled === true;
  return diaryPublicProfile_(user);
}

function diaryAnonymousAlias_(userId) {
  var digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    "dd-lb:" + String(userId || ""),
    Utilities.Charset.UTF_8
  );
  var hex = digest.slice(0, 2).map(function (byte) {
    return ((byte < 0 ? byte + 256 : byte).toString(16)).padStart(2, "0");
  }).join("").toUpperCase();
  return "Member " + hex;
}

/**
 * Public leaderboard: strictly anonymized, opted-in, active users only.
 * Never returns names, emails, photos, UIDs, prayers, notes, activities, sleep,
 * screen time, or legacy unowned rows.
 */
function diaryLeaderboard_(period) {
  var allowed = ["today", "week", "month", "overall"];
  var safePeriod = String(period || "today").trim().toLowerCase();
  if (allowed.indexOf(safePeriod) < 0) {
    throw diaryHttpError_(400, "Choose a valid leaderboard period.");
  }

  var book = SpreadsheetApp.getActiveSpreadsheet();
  var usersSheet = diaryUsersSheet_();
  var entriesSheet = diaryEntriesSheet_();
  var usersLastRow = usersSheet.getLastRow();
  var entriesLastRow = entriesSheet.getLastRow();
  if (usersLastRow < 2 || entriesLastRow < 2) return [];

  var userMeta = diaryReadUserHeaders_(usersSheet);
  var userRowsRaw = usersSheet.getRange(2, 1, usersLastRow - 1, userMeta.headers.length).getValues();
  var entryHeaders = entriesSheet.getRange(1, 1, 1, entriesSheet.getLastColumn()).getDisplayValues()[0];
  var entryColumns = diaryColumnMap_(entryHeaders);
  if (entryColumns[diaryKey_("User ID")] === undefined) return [];
  var entries = entriesSheet.getRange(2, 1, entriesLastRow - 1, entryHeaders.length).getValues();

  var timezone = book.getSpreadsheetTimeZone();
  var today = new Date();
  var start = new Date(today);
  if (safePeriod === "today") start.setHours(0, 0, 0, 0);
  else if (safePeriod === "week") start.setDate(start.getDate() - 6);
  else if (safePeriod === "month") start.setDate(start.getDate() - 29);
  var startDate = safePeriod === "overall" ? "0000-01-01" : Utilities.formatDate(start, timezone, "yyyy-MM-dd");
  var endDate = Utilities.formatDate(today, timezone, "yyyy-MM-dd");

  var optedInUsers = userRowsRaw.map(function (row, idx) {
    return diaryUserFromRow_(idx + 2, row, userMeta.columns);
  }).filter(function (u) {
    return u.userId &&
      String(u.accountStatus || "").toLowerCase() === "active" &&
      u.leaderboardOptIn === true;
  });

  var results = optedInUsers.map(function (u) {
    var selected = entries.filter(function (row) {
      var ownerId = String(diaryCell_(row, entryColumns, ["User ID", "User_ID"]) || "").trim();
      if (!ownerId || ownerId !== u.userId) return false;
      var date = diaryDateValue_(diaryCell_(row, entryColumns, ["Date"]));
      return date >= startDate && date <= endDate;
    });
    if (!selected.length) return null;

    var completed = 0;
    var total = 0;
    var activeDates = {};
    selected.forEach(function (row) {
      activeDates[diaryDateValue_(diaryCell_(row, entryColumns, ["Date"]))] = true;
      var tasks = diaryJsonArray_(diaryCell_(row, entryColumns, ["Task Completion"]), []);
      tasks.forEach(function (task) {
        total++;
        if (task && task.completed === true) completed++;
      });
    });

    if (!total) return null;
    var completion = completed / total;
    var days = Object.keys(activeDates).length;
    var regTime = new Date(u.registeredAt).getTime();
    var elapsedDays = isNaN(regTime) ? 1 : Math.floor((today.getTime() - regTime) / 86400000) + 1;
    var available = safePeriod === "today" ? 1 : safePeriod === "week" ? 7 : safePeriod === "month" ? 30 : Math.max(1, Math.min(365, elapsedDays));
    var consistency = Math.min(days / available, 1);
    var points = Math.round((completion * 0.75 + consistency * 0.25) * 100);

    return {
      alias: diaryAnonymousAlias_(u.userId),
      completedTasks: completed,
      completionPercent: Math.round(completion * 100),
      consistencyPercent: Math.round(consistency * 100),
      productivityPoints: points,
      rating: points >= 85 ? "Excellent" : points >= 70 ? "Strong" : points >= 50 ? "Developing" : "Getting started"
    };
  }).filter(Boolean);

  results.sort(function (a, b) {
    return b.productivityPoints - a.productivityPoints ||
      b.completionPercent - a.completionPercent ||
      a.alias.localeCompare(b.alias);
  });

  return results.slice(0, 100).map(function (item, index) {
    item.rank = index + 1;
    return item;
  });
}

/**
 * Admin-only analytics & legacy archive view.
 * Must only be invoked after diaryRequireAdmin_(user).
 * Never exposes Password Hash or Reset Code Hash values.
 */
function diaryAdminAnalytics_() {
  var usersSheet = diaryUsersSheet_();
  var entriesSheet = diaryEntriesSheet_();
  var userMeta = diaryReadUserHeaders_(usersSheet);
  var usersLastRow = usersSheet.getLastRow();
  var entriesLastRow = entriesSheet.getLastRow();

  var users = usersLastRow < 2 ? [] : usersSheet.getRange(2, 1, usersLastRow - 1, userMeta.headers.length).getValues().map(function (row, idx) {
    return diaryUserFromRow_(idx + 2, row, userMeta.columns);
  });

  var entryHeaders = entriesSheet.getRange(1, 1, 1, entriesSheet.getLastColumn()).getDisplayValues()[0];
  var entryColumns = diaryColumnMap_(entryHeaders);
  var entryRows = entriesLastRow < 2 ? [] : entriesSheet.getRange(2, 1, entriesLastRow - 1, entryHeaders.length).getValues();

  var countsByUser = {};
  var ownedEntries = 0;
  var legacyArchive = [];
  var todayKey = Utilities.formatDate(new Date(), SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone(), "yyyy-MM-dd");
  var todayEntries = 0;

  entryRows.forEach(function (row) {
    var ownerId = String(diaryCell_(row, entryColumns, ["User ID", "User_ID"]) || "").trim();
    var entry = diaryEntryFromRow_(row, entryColumns);
    if (entry.date === todayKey) todayEntries++;
    if (ownerId) {
      ownedEntries++;
      countsByUser[ownerId] = (countsByUser[ownerId] || 0) + 1;
    } else {
      legacyArchive.push({
        legacyName: String(diaryCell_(row, entryColumns, ["Name"]) || "").trim(),
        date: entry.date,
        day: entry.day,
        screenTimeMinutes: entry.screenTimeMinutes,
        wakeTime: entry.wakeTime,
        sleepTime: entry.sleepTime,
        prayers: entry.prayers,
        tasks: entry.tasks,
        activities: entry.activities,
        notes: entry.notes
      });
    }
  });

  var activeUsers = 0;
  var suspendedUsers = 0;
  var optedInUsers = 0;
  var userSummaries = users.map(function (u) {
    var isActive = String(u.accountStatus || "").toLowerCase() === "active";
    if (isActive) activeUsers++;
    else suspendedUsers++;
    if (u.leaderboardOptIn) optedInUsers++;
    return {
      userId: u.userId,
      fullName: u.fullName,
      email: u.email,
      accountStatus: u.accountStatus,
      role: u.role,
      leaderboardOptIn: u.leaderboardOptIn,
      registeredAt: u.registeredAt,
      lastLoginAt: u.lastLoginAt,
      entryCount: countsByUser[u.userId] || 0
    };
  });

  return {
    summary: {
      totalUsers: users.length,
      activeUsers: activeUsers,
      suspendedUsers: suspendedUsers,
      optedInUsers: optedInUsers,
      totalEntries: entryRows.length,
      ownedEntries: ownedEntries,
      legacyEntriesCount: legacyArchive.length,
      todayEntriesCount: todayEntries
    },
    users: userSummaries,
    legacyArchive: legacyArchive
  };
}

function diaryHttpError_(status, message) {
  var error = new Error(message);
  error.httpStatus = status;
  return error;
}

function diaryConstantEqual_(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  if (left.length !== right.length) return false;
  var diff = 0;
  for (var i = 0; i < left.length; i++) diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return diff === 0;
}

function diaryJson_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}

function diaryJsonError_(status, message) {
  return diaryJson_({ ok: false, status: status, error: message });
}
