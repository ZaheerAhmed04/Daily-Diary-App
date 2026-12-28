import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readText = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

const PROXY_SECRET = "test-shared-proxy-secret-32-chars-minimum";
const FULL_USER_HEADERS = [
  "User ID", "Full Name", "Email", "Password Hash", "Registration Date",
  "Account Status", "Leaderboard Opt-In", "Session Version",
  "Reset Code Hash", "Reset Code Expiry", "Reset Attempts",
  "Firebase_UID", "Auth_Provider", "Email_Verified", "Photo_URL", "Role", "Last_Login_At"
];
const FULL_ENTRY_HEADERS = [
  "Time", "Name", "Date", "Day", "Quran", "Lecture",
  "Fajr", "Fajr Reason", "Zuhr", "Zuhr Reason", "Asr", "Asr Reason",
  "Maghrib", "Maghrib Reason", "Isha", "Isha Reason",
  "Screen Time Min", "Note", "Wake Time", "Sleep Time",
  "Sleep Duration Min", "Activities",
  "User ID", "Entry ID", "Prayer Tracking", "Task Completion",
  "Created At", "Updated At", "Guest Session Hash"
];

function createSheet(headers, rows = []) {
  return {
    headers: [...headers],
    rows: rows.map((r) => [...r]),
    frozenRows: 0,
    getLastRow() { return this.rows.length + 1; },
    getLastColumn() { return this.headers.length; },
    getRange(row, col, rowCount = 1, colCount = 1) {
      const sheet = this;
      return {
        getValues() {
          if (row === 1) return [sheet.headers.slice(col - 1, col - 1 + colCount)];
          const out = [];
          for (let i = 0; i < rowCount; i++) {
            const src = sheet.rows[row - 2 + i] || [];
            const slice = [];
            for (let j = 0; j < colCount; j++) {
              slice.push(src[col - 1 + j] === undefined ? "" : src[col - 1 + j]);
            }
            out.push(slice);
          }
          return out;
        },
        getDisplayValues() {
          return this.getValues().map((r) => r.map((v) => String(v === undefined || v === null ? "" : v)));
        },
        setValue(value) {
          if (row === 1) {
            sheet.headers[col - 1] = value;
          } else {
            const target = sheet.rows[row - 2];
            while (target.length < col) target.push("");
            target[col - 1] = value;
          }
        },
        setValues(values) {
          if (row === 1) {
            const next = values[0];
            for (let j = 0; j < next.length; j++) sheet.headers[col - 1 + j] = next[j];
          } else {
            for (let i = 0; i < values.length; i++) {
              const target = sheet.rows[row - 2 + i];
              for (let j = 0; j < values[i].length; j++) {
                while (target.length <= col - 1 + j) target.push("");
                target[col - 1 + j] = values[i][j];
              }
            }
          }
        }
      };
    },
    appendRow(row) { this.rows.push([...row]); },
    setFrozenRows(n) { this.frozenRows = n; },
    deleteRow(row) { this.rows.splice(row - 2, 1); }
  };
}

function createContext({
  userHeaders = FULL_USER_HEADERS,
  userRows = [],
  entryHeaders = FULL_ENTRY_HEADERS,
  entryRows = [],
  proxySecret = PROXY_SECRET
} = {}) {
  const users = createSheet(userHeaders, userRows);
  const entries = createSheet(entryHeaders, entryRows);
  const book = {
    getSheetByName(name) { return name === "Sheet2" ? users : name === "Sheet1" ? entries : null; },
    insertSheet(name) { return name === "Sheet2" ? users : entries; },
    getSpreadsheetTimeZone() { return "UTC"; }
  };
  const context = vm.createContext({
    SpreadsheetApp: { getActiveSpreadsheet: () => book },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (key) => (key === "PROXY_SECRET" ? proxySecret : "")
      })
    },
    Utilities: {
      computeDigest: (_alg, value) => [...createHash("sha256").update(String(value)).digest()],
      DigestAlgorithm: { SHA_256: "SHA-256" },
      Charset: { UTF_8: "UTF-8" },
      formatDate: (date) => date.toISOString().slice(0, 10),
      getUuid: randomUUID
    },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    ContentService: {
      createTextOutput: (value) => ({ value, setMimeType() { return this; } }),
      MimeType: { JSON: "application/json" }
    },
    console: { error() {}, log() {} }
  });
  new vm.Script(readText("AppsScript-multuser.gs")).runInContext(context);
  const call = (body) => JSON.parse(context.doPost({ postData: { contents: JSON.stringify(body) } }).value);
  return { context, users, entries, call };
}

function userRow(overrides = {}) {
  const map = {
    "User ID": "DD-USER1",
    "Full Name": "User One",
    "Email": "one@example.com",
    "Password Hash": "",
    "Registration Date": "2026-12-01T00:00:00.000Z",
    "Account Status": "Active",
    "Leaderboard Opt-In": false,
    "Session Version": 0,
    "Reset Code Hash": "",
    "Reset Code Expiry": "",
    "Reset Attempts": 0,
    "Firebase_UID": "fb-uid-1",
    "Auth_Provider": "google.com",
    "Email_Verified": true,
    "Photo_URL": "https://lh3.googleusercontent.com/u1.png",
    "Role": "user",
    "Last_Login_At": new Date().toISOString(),
    ...overrides
  };
  return FULL_USER_HEADERS.map((h) => map[h]);
}

function entryRow(overrides = {}) {
  const map = {
    "Time": "2026-12-24T00:00:00.000Z",
    "Name": "User One",
    "Date": "2026-12-24",
    "Day": 1,
    "Quran": true,
    "Lecture": false,
    "Fajr": "Jamaat", "Fajr Reason": "",
    "Zuhr": "Alone", "Zuhr Reason": "Office",
    "Asr": "", "Asr Reason": "",
    "Maghrib": "Qaza", "Maghrib Reason": "Traffic",
    "Isha": "Not prayed", "Isha Reason": "Ill",
    "Screen Time Min": 30,
    "Note": "Private note",
    "Wake Time": "06:00",
    "Sleep Time": "23:00",
    "Sleep Duration Min": 420,
    "Activities": "Private activity",
    "User ID": "DD-USER1",
    "Entry ID": "DE-ENTRY1",
    "Prayer Tracking": JSON.stringify([
      { status: "Jamaat", reason: "" },
      { status: "Alone", reason: "Office" },
      { status: "", reason: "" },
      { status: "Qaza", reason: "Traffic" },
      { status: "Not prayed", reason: "Ill" }
    ]),
    "Task Completion": JSON.stringify([
      { id: "quran", title: "Read Quran", completed: true },
      { id: "lecture", title: "Listen to a lecture", completed: false }
    ]),
    "Created At": "2026-12-24T00:00:00.000Z",
    "Updated At": "2026-12-24T00:00:00.000Z",
    "Guest Session Hash": "",
    ...overrides
  };
  return FULL_ENTRY_HEADERS.map((h) => map[h]);
}

test("AppsScript-multuser.gs and AppsScript-doGet.gs parse cleanly", () => {
  assert.doesNotThrow(() => new vm.Script(readText("AppsScript-multuser.gs")));
  assert.doesNotThrow(() => new vm.Script(readText("AppsScript-doGet.gs")));
});

test("AppsScript-doGet.gs returns status-only JSON and blocks JSONP and sheet reads", () => {
  let spreadsheetTouched = false;
  const ctx = vm.createContext({
    SpreadsheetApp: { getActiveSpreadsheet() { spreadsheetTouched = true; throw new Error("Should not touch sheets"); } },
    ContentService: {
      createTextOutput: (value) => ({ value, setMimeType() { return this; } }),
      MimeType: { JSON: "application/json" }
    }
  });
  new vm.Script(readText("AppsScript-doGet.gs")).runInContext(ctx);
  const res = ctx.doGet({ parameter: { action: "stats", callback: "evilCallback" } });
  const parsed = JSON.parse(res.value);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.status, "ok");
  assert.equal("records" in parsed, false);
  assert.equal("data" in parsed, false);
  assert.equal(spreadsheetTouched, false);
});

test("rejects missing and invalid proxySecret and missing verifiedAuth", () => {
  const { call } = createContext({ userRows: [userRow()] });

  const missingSecret = call({ action: "getProfile", verifiedAuth: { uid: "fb-uid-1" } });
  assert.equal(missingSecret.ok, false);
  assert.equal(missingSecret.status, 403);

  const badSecret = call({ action: "getLeaderboard", period: "today", proxySecret: "wrong-secret" });
  assert.equal(badSecret.ok, false);
  assert.equal(badSecret.status, 403);

  const missingAuth = call({ action: "getEntries", proxySecret: PROXY_SECRET });
  assert.equal(missingAuth.ok, false);
  assert.equal(missingAuth.status, 401);

  const badUid = call({ action: "getEntries", proxySecret: PROXY_SECRET, verifiedAuth: { uid: "   " } });
  assert.equal(badUid.ok, false);
  assert.equal(badUid.status, 401);
});

test("maps users strictly by Firebase_UID, ignores forged userId/role, never claims legacy accounts", () => {
  const legacyUserRow = userRow({
    "User ID": "DD-LEGACY",
    "Full Name": "Same Name",
    "Email": "same@example.com",
    "Password Hash": "$2b$12$" + "x".repeat(53),
    "Firebase_UID": ""
  });
  const { call, users } = createContext({ userRows: [legacyUserRow] });

  const res = call({
    action: "getProfile",
    proxySecret: PROXY_SECRET,
    userId: "DD-LEGACY",
    role: "admin",
    verifiedAuth: {
      uid: "new-google-uid",
      email: "same@example.com",
      emailVerified: true,
      name: "Same Name",
      picture: "https://lh3.googleusercontent.com/new.png"
    }
  });

  assert.equal(res.ok, true);
  assert.equal(users.rows.length, 2, "must create a new user instead of claiming legacy row");
  assert.notEqual(res.data.profile.userId, "DD-LEGACY");
  assert.equal(res.data.profile.role, "user", "forged role must be ignored");
  assert.equal(users.rows[0][FULL_USER_HEADERS.indexOf("Firebase_UID")], "", "legacy row must remain untouched");
});

test("blocks suspended accounts and prevents cross-user read, update, and delete", () => {
  const { call } = createContext({
    userRows: [
      userRow({ "User ID": "DD-U1", "Firebase_UID": "fb-1", "Account Status": "Active" }),
      userRow({ "User ID": "DD-U2", "Firebase_UID": "fb-2", "Account Status": "Active" }),
      userRow({ "User ID": "DD-SUSP", "Firebase_UID": "fb-susp", "Account Status": "Suspended" })
    ],
    entryRows: [
      entryRow({ "User ID": "DD-U1", "Entry ID": "DE-U1" }),
      entryRow({ "User ID": "", "Entry ID": "", "Name": "Legacy Owner", "Activities": "Legacy secret" })
    ]
  });

  // Suspended user blocked
  const susp = call({ action: "getEntries", proxySecret: PROXY_SECRET, verifiedAuth: { uid: "fb-susp" } });
  assert.equal(susp.ok, false);
  assert.equal(susp.status, 403);

  // User 2 cannot read User 1's entry or legacy blank row
  const u2Read = call({ action: "getEntries", proxySecret: PROXY_SECRET, verifiedAuth: { uid: "fb-2" } });
  assert.equal(u2Read.ok, true);
  assert.equal(u2Read.data.entries.length, 0);

  // User 2 cannot overwrite User 1's entry
  const u2Update = call({
    action: "saveEntry",
    proxySecret: PROXY_SECRET,
    verifiedAuth: { uid: "fb-2" },
    userId: "DD-U1",
    entry: {
      entryId: "DE-U1",
      date: "2026-12-24",
      day: 1,
      prayers: Array.from({ length: 5 }, () => ({ status: "", reason: "" })),
      tasks: []
    }
  });
  assert.equal(u2Update.ok, false);
  assert.equal(u2Update.status, 404);

  // User 2 cannot delete User 1's entry
  const u2Del = call({
    action: "deleteEntry",
    proxySecret: PROXY_SECRET,
    verifiedAuth: { uid: "fb-2" },
    entryId: "DE-U1"
  });
  assert.equal(u2Del.ok, false);
  assert.equal(u2Del.status, 404);
});

test("rejects guest and legacy password actions", () => {
  const { call } = createContext({ userRows: [userRow()] });
  for (const action of [
    "startGuestSession", "getGuestEntries", "saveGuestEntry",
    "register", "registerUser", "login", "getAuthRecord",
    "createSession", "requestPasswordReset", "resetPassword", "logout"
  ]) {
    const res = call({ action, proxySecret: PROXY_SECRET, verifiedAuth: { uid: "fb-uid-1" } });
    assert.equal(res.ok, false, `${action} must be rejected`);
    assert.equal(res.status, 400);
  }
});

test("restricts getAdminAnalytics and legacy archive strictly to Role === admin", () => {
  const { call } = createContext({
    userRows: [
      userRow({ "User ID": "DD-U1", "Firebase_UID": "fb-user", "Role": "user" }),
      userRow({ "User ID": "DD-ADM", "Firebase_UID": "fb-admin", "Role": "admin", "Password Hash": "secret-hash" })
    ],
    entryRows: [
      entryRow({ "User ID": "DD-U1", "Entry ID": "DE-OWNED" }),
      entryRow({ "User ID": "", "Entry ID": "", "Name": "Old Unowned", "Activities": "Archive item" })
    ]
  });

  const denied = call({
    action: "getAdminAnalytics",
    proxySecret: PROXY_SECRET,
    role: "admin",
    verifiedAuth: { uid: "fb-user" }
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.status, 403);

  const allowed = call({
    action: "getAdminAnalytics",
    proxySecret: PROXY_SECRET,
    verifiedAuth: { uid: "fb-admin" }
  });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.data.summary.ownedEntries, 1);
  assert.equal(allowed.data.summary.legacyEntriesCount, 1);
  assert.equal(allowed.data.legacyArchive[0].legacyName, "Old Unowned");
  assert.equal(JSON.stringify(allowed.data).includes("secret-hash"), false);
});

test("getLeaderboard returns only Full_Name, Photo_URL, and approved stats for active opted-in users", () => {
  const today = new Date().toISOString().slice(0, 10);
  const { call } = createContext({
    userRows: [
      userRow({
        "User ID": "DD-OPTIN",
        "Full Name": "Ayesha Khan",
        "Email": "ayesha@example.com",
        "Firebase_UID": "fb-1",
        "Photo_URL": "https://lh3.googleusercontent.com/ayesha.png",
        "Leaderboard Opt-In": true
      }),
      userRow({
        "User ID": "DD-NOPHOTO",
        "Full Name": "Bilal Ahmed",
        "Email": "bilal@example.com",
        "Firebase_UID": "fb-nophoto",
        "Photo_URL": "javascript:alert(1)",
        "Leaderboard Opt-In": true
      }),
      userRow({
        "User ID": "DD-EMAILNAME",
        "Full Name": "leak@example.com",
        "Email": "leak@example.com",
        "Firebase_UID": "fb-email",
        "Photo_URL": "",
        "Leaderboard Opt-In": true
      }),
      userRow({
        "User ID": "DD-PHONENAME",
        "Full Name": "+91 98765 43210",
        "Email": "phone@example.com",
        "Firebase_UID": "fb-phone",
        "Photo_URL": "",
        "Leaderboard Opt-In": true
      }),
      userRow({
        "User ID": "DD-PRIVATE",
        "Full Name": "Hidden Name",
        "Email": "hidden@example.com",
        "Firebase_UID": "fb-2",
        "Photo_URL": "https://lh3.googleusercontent.com/hidden.png",
        "Leaderboard Opt-In": false
      }),
      userRow({
        "User ID": "DD-SUSP",
        "Full Name": "Suspended Name",
        "Email": "susp@example.com",
        "Firebase_UID": "fb-3",
        "Photo_URL": "https://lh3.googleusercontent.com/susp.png",
        "Leaderboard Opt-In": true,
        "Account Status": "Suspended"
      })
    ],
    entryRows: [
      entryRow({ "User ID": "DD-OPTIN", "Date": today }),
      entryRow({ "User ID": "DD-NOPHOTO", "Date": today }),
      entryRow({ "User ID": "DD-EMAILNAME", "Date": today }),
      entryRow({ "User ID": "DD-PHONENAME", "Date": today }),
      entryRow({ "User ID": "DD-PRIVATE", "Date": today }),
      entryRow({ "User ID": "DD-SUSP", "Date": today }),
      entryRow({ "User ID": "", "Date": today, "Name": "Legacy Name" })
    ]
  });

  const res = call({ action: "getLeaderboard", period: "today", proxySecret: PROXY_SECRET });
  assert.equal(res.ok, true);
  assert.equal(res.data.leaderboard.length, 4);

  const byName = Object.fromEntries(res.data.leaderboard.map((r) => [r.Full_Name, r]));
  assert.equal(byName["Ayesha Khan"].Photo_URL, "https://lh3.googleusercontent.com/ayesha.png");
  assert.equal(byName["Bilal Ahmed"].Photo_URL, "", "unsafe Photo_URL must be stripped");

  const rawJson = JSON.stringify(res.data.leaderboard);
  assert.equal(rawJson.includes("Hidden Name"), false, "opted-out user name must be excluded");
  assert.equal(rawJson.includes("hidden.png"), false, "opted-out user photo must be excluded");
  assert.equal(rawJson.includes("Suspended Name"), false, "suspended user must be excluded");
  assert.equal(rawJson.includes("Legacy Name"), false, "legacy unowned row must be excluded");
  assert.equal(rawJson.includes("ayesha@example.com"), false, "email must never leak");
  assert.equal(rawJson.includes("leak@example.com"), false, "email stored in Full Name must be sanitized");
  assert.equal(rawJson.includes("+91 98765 43210"), false, "phone number stored in Full Name must be sanitized");
  assert.equal(rawJson.includes("fb-1"), false, "Firebase UID must never leak");
  assert.equal(rawJson.includes("DD-OPTIN"), false, "internal User ID must never leak");

  const allowedKeys = new Set([
    "Full_Name",
    "Photo_URL",
    "completedTasks",
    "completionPercent",
    "consistencyPercent",
    "productivityPoints",
    "rating",
    "currentStreak",
    "longestStreak",
    "prayerBadgeCount",
    "totalBadges",
    "isSelf",
    "rank"
  ]);
  for (const item of res.data.leaderboard) {
    assert.deepEqual(
      Object.keys(item).filter((k) => !allowedKeys.has(k)),
      [],
      "leaderboard item must contain only allow-listed public fields"
    );
    for (const forbidden of [
      "alias", "name", "email", "photoURL", "uid", "firebaseUid", "userId",
      "phone", "phoneNumber", "prayers", "qaza", "qazaPrayersCount", "notes", "activities", "screenTimeMinutes"
    ]) {
      assert.equal(forbidden in item, false, `leaderboard must not expose ${forbidden}`);
    }
  }
  assert.ok(Array.isArray(res.data.streakLeaderboard), "streakLeaderboard must be returned");
  assert.ok(Array.isArray(res.data.achievementLeaderboard), "achievementLeaderboard must be returned");
});

test("Prayer streak engine computes Jamaat/Alone streaks, tracks Qaza separately, blocks forged claims & duplicates, unlocks 3..365 badges once, and sets isSelf safely", () => {
  const utcNow = new Date();
  const ymdUtc = (dt) => dt.toISOString().slice(0, 10);
  const addUtcDays = (base, delta) => {
    const dt = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate() + delta));
    return ymdUtc(dt);
  };
  const today = ymdUtc(utcNow);
  const yesterday = addUtcDays(utcNow, -1);

  const makeAllFive = (statuses) => statuses.map((s) => ({ status: s, reason: s === "Jamaat" ? "" : "Reason" }));
  const makePrayerEntryRow = ({ userId, date, statuses, updatedAt = "", entryId = "" }) => entryRow({
    "User ID": userId,
    "Entry ID": entryId || `DE-${userId}-${date}`,
    "Date": date,
    "Prayer Tracking": JSON.stringify(makeAllFive(statuses)),
    "Updated At": updatedAt || `${date}T12:00:00Z`
  });

  // Build 365 consecutive on-time days (mixing Jamaat and Alone) for User A ending yesterday
  const userARows = [];
  for (let i = 365; i >= 1; i--) {
    const dt = addUtcDays(utcNow, -i);
    userARows.push(makePrayerEntryRow({
      userId: "DD-A",
      date: dt,
      statuses: i % 2 === 0
        ? ["Jamaat", "Jamaat", "Jamaat", "Jamaat", "Jamaat"]
        : ["Alone", "Jamaat", "Alone", "Jamaat", "Alone"]
    }));
  }
  // Future-dated entry beyond local today must NOT count
  userARows.push(makePrayerEntryRow({
    userId: "DD-A",
    date: addUtcDays(utcNow, 5),
    statuses: ["Jamaat", "Jamaat", "Jamaat", "Jamaat", "Jamaat"]
  }));

  // User B: 5-day streak then 1 Qaza day (breaks streak, Qaza tracked separately) then 2-day run ending today
  const userBRows = [];
  for (let i = 8; i >= 4; i--) {
    userBRows.push(makePrayerEntryRow({
      userId: "DD-B",
      date: addUtcDays(utcNow, -i),
      statuses: ["Jamaat", "Alone", "Jamaat", "Jamaat", "Alone"]
    }));
  }
  // Qaza day 3 days ago breaks streak!
  userBRows.push(makePrayerEntryRow({
    userId: "DD-B",
    date: addUtcDays(utcNow, -3),
    statuses: ["Jamaat", "Jamaat", "Qaza", "Jamaat", "Jamaat"]
  }));
  // Missed/empty day 2 days ago
  userBRows.push(makePrayerEntryRow({
    userId: "DD-B",
    date: addUtcDays(utcNow, -2),
    statuses: ["Jamaat", "Jamaat", "Not prayed", "Jamaat", "Jamaat"]
  }));
  // Duplicate rows for yesterday: earlier all-Jamaat, later incomplete (Qaza) -> latest wins (anti-farming)
  userBRows.push(makePrayerEntryRow({
    userId: "DD-B",
    date: yesterday,
    statuses: ["Jamaat", "Jamaat", "Jamaat", "Jamaat", "Jamaat"],
    updatedAt: `${yesterday}T08:00:00Z`,
    entryId: "DE-DUP-1"
  }));
  userBRows.push(makePrayerEntryRow({
    userId: "DD-B",
    date: yesterday,
    statuses: ["Jamaat", "Jamaat", "Jamaat", "Qaza", "Jamaat"],
    updatedAt: `${yesterday}T22:00:00Z`,
    entryId: "DE-DUP-2"
  }));
  userBRows.push(makePrayerEntryRow({
    userId: "DD-B",
    date: today,
    statuses: ["Jamaat", "Jamaat", "Jamaat", "Jamaat", "Jamaat"]
  }));

  // Opted-out User C with 10-day streak (must NEVER appear publicly)
  const userCRows = [];
  for (let i = 10; i >= 1; i--) {
    userCRows.push(makePrayerEntryRow({
      userId: "DD-C",
      date: addUtcDays(utcNow, -i),
      statuses: ["Jamaat", "Jamaat", "Jamaat", "Jamaat", "Jamaat"]
    }));
  }

  const { call } = createContext({
    userRows: [
      userRow({ "User ID": "DD-A", "Full Name": "Umar Farooq", "Firebase_UID": "fb-a", "Email": "umar@example.com", "Leaderboard Opt-In": true }),
      userRow({ "User ID": "DD-B", "Full Name": "Bilal Siddiqui", "Firebase_UID": "fb-b", "Email": "bilal@example.com", "Leaderboard Opt-In": true }),
      userRow({ "User ID": "DD-C", "Full Name": "Private User", "Firebase_UID": "fb-c", "Email": "priv@example.com", "Leaderboard Opt-In": false })
    ],
    entryRows: [...userARows, ...userBRows, ...userCRows]
  });

  // 1. User A: 365 consecutive on-time days -> all 11 prayer badges unlocked once!
  const entriesA = call({
    action: "getEntries",
    proxySecret: PROXY_SECRET,
    localDate: "2099-01-01", // Far-future spoof must be ignored/clamped!
    verifiedAuth: { uid: "fb-a", email: "umar@example.com", emailVerified: true }
  });
  assert.equal(entriesA.ok, true);
  assert.equal(entriesA.data.prayerStats.currentStreak, 365);
  assert.equal(entriesA.data.prayerStats.longestStreak, 365);
  assert.equal(entriesA.data.prayerStats.prayerBadgeCount, 11);
  assert.equal(entriesA.data.prayerStats.todayStr, today, "Spoofed future localDate must fall back to server date");
  assert.deepEqual(
    entriesA.data.prayerStats.earnedPrayerBadges.map((b) => b.days),
    [3, 7, 12, 22, 30, 40, 60, 90, 100, 180, 365]
  );

  // 2. User B: Qaza tracked separately, duplicate latest Qaza disqualifies yesterday, forged save claims ignored
  const entriesB = call({
    action: "getEntries",
    proxySecret: PROXY_SECRET,
    localDate: today,
    verifiedAuth: { uid: "fb-b", email: "bilal@example.com", emailVerified: true }
  });
  assert.equal(entriesB.ok, true);
  assert.equal(entriesB.data.prayerStats.longestStreak, 5);
  assert.equal(entriesB.data.prayerStats.currentStreak, 1, "Only today qualifies; yesterday's latest update had Qaza");
  assert.equal(entriesB.data.prayerStats.qazaPrayersCount, 2, "2 Qaza prayers tracked separately (3 days ago + yesterday)");
  assert.equal(entriesB.data.prayerStats.qazaDaysCount, 2);
  assert.equal(entriesB.data.prayerStats.prayerBadgeCount, 1, "Only 3-day badge earned and kept after break");

  // 3. Duplicate submission for existing date returns 409; forged streak fields ignored
  const dupSave = call({
    action: "saveEntry",
    proxySecret: PROXY_SECRET,
    verifiedAuth: { uid: "fb-b", email: "bilal@example.com", emailVerified: true },
    entry: {
      date: today,
      prayers: makeAllFive(["Jamaat", "Jamaat", "Jamaat", "Jamaat", "Jamaat"]),
      tasks: [{ id: "quran", title: "Read Quran", completed: true }],
      currentStreak: 999,
      longestStreak: 999,
      badges: ["streak-365"]
    }
  });
  assert.equal(dupSave.ok, false);
  assert.equal(dupSave.status, 409);

  // 4. Signed-out leaderboard sets isSelf: false for everyone and excludes opted-out User C
  const pubLb = call({ action: "getLeaderboard", period: "today", proxySecret: PROXY_SECRET });
  assert.equal(pubLb.ok, true);
  assert.equal(pubLb.data.streakLeaderboard.length, 2);
  assert.equal(pubLb.data.streakLeaderboard[0].Full_Name, "Umar Farooq");
  assert.equal(pubLb.data.streakLeaderboard[0].currentStreak, 365);
  assert.equal(pubLb.data.streakLeaderboard[0].isSelf, false);
  assert.equal(pubLb.data.streakLeaderboard[1].Full_Name, "Bilal Siddiqui");
  assert.equal(pubLb.data.streakLeaderboard[1].currentStreak, 1);
  assert.equal(pubLb.data.streakLeaderboard[1].longestStreak, 5);
  assert.equal(pubLb.data.achievementLeaderboard[0].Full_Name, "Umar Farooq");
  assert.equal(pubLb.data.achievementLeaderboard[0].prayerBadgeCount, 11);
  assert.equal(pubLb.data.achievementLeaderboard[1].prayerBadgeCount, 1);
  assert.equal(JSON.stringify(pubLb.data).includes("Private User"), false);
  assert.equal(JSON.stringify(pubLb.data).includes("fb-a"), false);
  assert.equal(JSON.stringify(pubLb.data).includes("qaza"), false);

  // 5. Authenticated leaderboard highlights ONLY the caller's own row via isSelf without exposing UID
  const authLb = call({
    action: "getLeaderboard",
    period: "today",
    proxySecret: PROXY_SECRET,
    verifiedAuth: { uid: "fb-b", email: "bilal@example.com", emailVerified: true }
  });
  assert.equal(authLb.ok, true);
  assert.equal(authLb.data.streakLeaderboard[0].isSelf, false);
  assert.equal(authLb.data.streakLeaderboard[1].isSelf, true);
  assert.equal(authLb.data.achievementLeaderboard[1].isSelf, true);
  assert.equal(JSON.stringify(authLb.data).includes("fb-b"), false);
  assert.equal(JSON.stringify(authLb.data).includes("bilal@example.com"), false);
});

test("setupDailyDiarySheets appends missing headers without modifying existing Sheet1 or Sheet2 rows", () => {
  const sixColHeaders = ["User_ID", "Full_Name", "Email", "Password_Hash", "Registration_Date", "Account_Status"];
  const oldUser = ["DD-OLD", "Old User", "old@example.com", "$2b$12$" + "a".repeat(53), "2026-01-01", "Active"];
  const legacyEntryHeaders = FULL_ENTRY_HEADERS.slice(0, 22);
  const oldEntry = legacyEntryHeaders.map((h, i) => (h === "Name" ? "Legacy Keep" : h === "Date" ? "2026-01-02" : `v${i}`));

  const { context, users, entries, call } = createContext({
    userHeaders: sixColHeaders,
    userRows: [oldUser],
    entryHeaders: legacyEntryHeaders,
    entryRows: [oldEntry]
  });

  // doPost must NOT run setup automatically
  const beforeHeaders = [...users.headers];
  const req = call({ action: "getProfile", proxySecret: PROXY_SECRET, verifiedAuth: { uid: "fb-1" } });
  assert.equal(req.ok, false);
  assert.equal(req.status, 503);
  assert.deepEqual(users.headers, beforeHeaders);

  // Explicit manual setup appends missing columns without altering existing data rows
  context.setupDailyDiarySheets();
  assert.deepEqual(users.rows[0], oldUser);
  assert.deepEqual(entries.rows[0], oldEntry);
  assert.ok(users.headers.includes("Firebase_UID"));
  assert.ok(users.headers.includes("Role"));
  assert.ok(users.headers.includes("Last_Login_At"));
  assert.ok(entries.headers.includes("User ID"));
  assert.ok(entries.headers.includes("Entry ID"));
});

test("normalizes legacy prayer values, preserves empty status, and allows blank Day", () => {
  const { call, entries } = createContext({
    userRows: [userRow({ "User ID": "DD-U1", "Firebase_UID": "fb-1" })]
  });

  const saved = call({
    action: "saveEntry",
    proxySecret: PROXY_SECRET,
    verifiedAuth: { uid: "fb-1" },
    entry: {
      date: "2026-12-24",
      day: "",
      p: [
        { s: "Jamaat", r: "" },
        { s: "Akele", r: "Travelling" },
        { s: "Qaza", r: "Overslept" },
        { s: "Nahi", r: "Sick" },
        { s: "", r: "" }
      ],
      quran: 1,
      lecture: 0,
      social: 45,
      wakeTime: "06:30",
      sleepTime: "23:00",
      activities: "Study",
      note: "Good day"
    }
  });

  assert.equal(saved.ok, true);
  assert.equal(saved.data.entry.day, "");
  assert.deepEqual(
    saved.data.entry.prayers.map((p) => p.status),
    ["Jamaat", "Alone", "Qaza", "Not prayed", ""]
  );
  assert.equal(entries.rows.length, 1);

  // Re-reading must preserve the empty 5th prayer status (never default to Jamaat)
  const readBack = call({ action: "getEntries", proxySecret: PROXY_SECRET, verifiedAuth: { uid: "fb-1" } });
  assert.equal(readBack.ok, true);
  assert.equal(readBack.data.entries[0].prayers[4].status, "");
  assert.equal(readBack.data.entries[0].day, "");
});

test("Google profile sync creates new users, updates existing accounts by Firebase_UID, and never overwrites with empty data", () => {
  const today = new Date().toISOString().slice(0, 10);
  const { call, users } = createContext({
    userRows: [
      userRow({
        "User ID": "DD-EXIST",
        "Full Name": "Member",
        "Email": "exist@example.com",
        "Firebase_UID": "fb-exist-uid",
        "Photo_URL": "",
        "Leaderboard Opt-In": true
      })
    ],
    entryRows: [
      entryRow({ "User ID": "DD-EXIST", "Date": today })
    ]
  });

  // 1. Existing user signs in with real Google name and HTTPS photo -> updates row matched by Firebase_UID
  const updated = call({
    action: "getProfile",
    proxySecret: PROXY_SECRET,
    verifiedAuth: {
      uid: "fb-exist-uid",
      email: "exist@example.com",
      emailVerified: true,
      name: "Ayesha Siddiqui",
      picture: "https://lh3.googleusercontent.com/a/ayesha-real=s96-c"
    }
  });
  assert.equal(updated.ok, true);
  assert.equal(updated.data.profile.fullName, "Ayesha Siddiqui");
  assert.equal(updated.data.profile.photoURL, "https://lh3.googleusercontent.com/a/ayesha-real=s96-c");
  assert.equal(users.rows.length, 1);

  // 2. Existing user signs in with missing name/photo and invalid http:// URL -> preserves valid data
  const missingSync = call({
    action: "getProfile",
    proxySecret: PROXY_SECRET,
    verifiedAuth: {
      uid: "fb-exist-uid",
      email: "exist@example.com",
      emailVerified: true,
      name: "",
      picture: "http://insecure.example.com/photo.jpg"
    }
  });
  assert.equal(missingSync.ok, true);
  assert.equal(missingSync.data.profile.fullName, "Ayesha Siddiqui");
  assert.equal(missingSync.data.profile.photoURL, "https://lh3.googleusercontent.com/a/ayesha-real=s96-c");

  // 3. New Google user with valid name/photo -> creates row with actual Google identity (opted out by default)
  const created = call({
    action: "getProfile",
    proxySecret: PROXY_SECRET,
    verifiedAuth: {
      uid: "fb-new-uid",
      email: "newuser@example.com",
      emailVerified: true,
      name: "Omar Farooq",
      picture: "https://lh3.googleusercontent.com/a/omar-real=s96-c"
    }
  });
  assert.equal(created.ok, true);
  assert.equal(created.data.profile.fullName, "Omar Farooq");
  assert.equal(created.data.profile.photoURL, "https://lh3.googleusercontent.com/a/omar-real=s96-c");
  assert.equal(created.data.profile.leaderboardOptIn, false);
  assert.equal(users.rows.length, 2);

  // 4. New Google user with missing profile data -> does NOT fabricate "Daily Diary User" or email prefix
  const createdBlank = call({
    action: "getProfile",
    proxySecret: PROXY_SECRET,
    verifiedAuth: {
      uid: "fb-blank-uid",
      email: "blankuser@example.com",
      emailVerified: true,
      name: "",
      picture: ""
    }
  });
  assert.equal(createdBlank.ok, true);
  assert.equal(createdBlank.data.profile.fullName, "");
  assert.equal(createdBlank.data.profile.photoURL, "");

  // 5. Same email as existing account with DIFFERENT Firebase_UID must NEVER claim existing row
  const differentUid = call({
    action: "getProfile",
    proxySecret: PROXY_SECRET,
    verifiedAuth: {
      uid: "fb-other-uid",
      email: "exist@example.com",
      emailVerified: true,
      name: "Other Person",
      picture: "https://lh3.googleusercontent.com/other.png"
    }
  });
  assert.equal(differentUid.ok, true);
  assert.notEqual(differentUid.data.profile.userId, "DD-EXIST");
  assert.equal(users.rows.length, 4);

  // 6. Leaderboard reflects synced Google name and HTTPS photo for active opted-in user only
  const lb = call({ action: "getLeaderboard", period: "today", proxySecret: PROXY_SECRET });
  assert.equal(lb.ok, true);
  assert.equal(lb.data.leaderboard.length, 1);
  assert.equal(lb.data.leaderboard[0].Full_Name, "Ayesha Siddiqui");
  assert.equal(lb.data.leaderboard[0].Photo_URL, "https://lh3.googleusercontent.com/a/ayesha-real=s96-c");
});
