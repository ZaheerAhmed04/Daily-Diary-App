import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const text = (relativePath) => fs.readFileSync(path.join(root, relativePath), "utf8");

const USER_HEADERS = ["User_ID", "Full_Name", "Email", "Password_Hash", "Registration_Date", "Account_Status", "Leaderboard Opt-In", "Session Version", "Reset Code Hash", "Reset Code Expiry", "Reset Attempts"];
const ENTRY_HEADERS = ["User ID", "Entry ID", "Date", "Day", "Prayer Tracking", "Screen Time Min", "Wake Time", "Sleep Time", "Activities", "Task Completion", "Note", "Created At", "Updated At"];

function appsScriptContext(userRows = [], entryRows = [], userHeaders = USER_HEADERS, entryHeaders = ENTRY_HEADERS) {
  const sheet = (headers, rows) => ({
    headers,
    rows,
    getLastRow() { return this.rows.length + 1; },
    getLastColumn() { return this.headers.length; },
    getRange(row, column, rowCount, columnCount) {
      const selected = row === 1 ? [this.headers] : this.rows.slice(row - 2, row - 2 + rowCount);
      return {
        getValues: () => selected.map((value) => value.slice(column - 1, column - 1 + columnCount)),
        getDisplayValues: () => selected.map((value) => value.slice(column - 1, column - 1 + columnCount).map(String)),
        setValue: (value) => { this.rows[row - 2][column - 1] = value; },
        setValues: (values) => {
          if (row === 1) this.headers.splice(column - 1, columnCount, ...values[0]);
          else values.forEach((value, index) => { this.rows[row - 2 + index].splice(column - 1, columnCount, ...value); });
        },
        clearContent: () => { this.rows[row - 2].splice(column - 1, columnCount, ...Array(columnCount).fill("")); }
      };
    },
    appendRow(row) { this.rows.push(row); },
    setFrozenRows() {},
    deleteRow(row) { this.rows.splice(row - 2, 1); }
  });
  const users = sheet([...userHeaders], userRows);
  const entries = sheet([...entryHeaders], entryRows);
  const book = {
    getSheetByName(name) { return name === "Sheet2" ? users : name === "Sheet1" ? entries : null; },
    getSpreadsheetTimeZone() { return "UTC"; }
  };
  const context = vm.createContext({
    SpreadsheetApp: { getActiveSpreadsheet: () => book },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (key) => key === "PROXY_SECRET" ? "proxy-secret" : "test-token-secret-32-characters-long" }) },
    Utilities: {
      base64EncodeWebSafe: (value) => Buffer.from(value).toString("base64url"),
      base64DecodeWebSafe: (value) => Buffer.from(value, "base64url"),
      computeHmacSha256Signature: (value, secret) => createHmac("sha256", secret).update(value).digest(),
      computeDigest: (_algorithm, value) => createHash("sha256").update(String(value)).digest(),
      DigestAlgorithm: { SHA_256: "SHA-256" },
      Charset: { UTF_8: "UTF-8" },
      newBlob: (value) => ({ getDataAsString: () => Buffer.from(value).toString("utf8") }),
      formatDate: (date) => date.toISOString().slice(0, 10),
      getUuid: randomUUID
    },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    CacheService: { getScriptCache: () => ({ get() { return null; }, put() {}, remove() {} }) },
    MailApp: { sendEmail() {}, getRemainingDailyQuota() { return 100; } },
    ContentService: { createTextOutput: (value) => ({ value, setMimeType() { return this; } }), MimeType: { JSON: "application/json" } },
    console
  });
  new vm.Script(text("AppsScript-multuser.gs")).runInContext(context);
  return { context, users, entries };
}

test("Apps Script backend parses as valid JavaScript", () => {
  assert.doesNotThrow(() => new vm.Script(text("AppsScript-multuser.gs")));
});

test("Apps Script scopes private entries to the authenticated user and revokes sessions on logout", () => {
  const today = new Date().toISOString().slice(0, 10);
  const prayerData = JSON.stringify(Array.from({ length: 5 }, () => ({ status: "Jamaat", reason: "" })));
  const tasks = JSON.stringify([{ id: "quran", title: "Read Quran", completed: true }]);
  const { context } = appsScriptContext([
    ["user-1", "Member One", "one@example.com", "$2b$12$" + "a".repeat(53), new Date().toISOString(), "Active", false, 0, "", "", 0],
    ["user-2", "Member Two", "two@example.com", "$2b$12$" + "b".repeat(53), new Date().toISOString(), "Active", false, 0, "", "", 0]
  ], [
    ["user-1", "entry-1", today, 1, prayerData, 30, "", "", "private one", tasks, "private note one", "created", "updated"],
    ["user-2", "entry-2", today, 1, prayerData, 60, "", "", "private two", tasks, "private note two", "created", "updated"]
  ]);
  const token = context.diaryCreateToken_({ userId: "user-1", sessionVersion: 0 });
  const authenticated = context.diaryAuthorize_(token);
  assert.equal(authenticated.userId, "user-1");
  assert.deepEqual(Array.from(context.diaryReadEntries_(authenticated.userId), (entry) => entry.entryId), ["entry-1"]);
  assert.throws(() => context.diaryDeleteEntry_("user-1", "entry-2"), /not available/i);
  context.diaryRevokeSessions_(authenticated);
  assert.throws(() => context.diaryAuthorize_(token), /session has expired/i);
});

test("Sheet setup appends account and ownership columns without changing existing diary rows", () => {
  const oldDiaryHeaders = ["Time", "Name", "Date", "Day", "Quran", "Lecture", "Fajr", "Fajr Reason", "Zuhr", "Zuhr Reason", "Asr", "Asr Reason", "Maghrib", "Maghrib Reason", "Isha", "Isha Reason", "Screen Time Min", "Note", "Wake Time", "Sleep Time", "Sleep Duration Min", "Activities"];
  const oldDiaryRow = [new Date("2026-11-26T22:38:03Z"), "Private old record", "2026-11-26", 1, 1, 0, "Akele", "", "Jamaat", "", "Jamaat", "", "Jamaat", "", "Jamaat", "", 45, "keep this", "06:00", "22:00", 480, "old activity"];
  const { context, users, entries } = appsScriptContext([], [oldDiaryRow], USER_HEADERS.slice(0, 6), oldDiaryHeaders);
  context.setupDailyDiarySheets();
  assert.deepEqual(entries.rows[0], oldDiaryRow);
  assert.deepEqual(users.headers.slice(0, 6).map((value) => value.toLowerCase()), ["user_id", "full_name", "email", "password_hash", "registration_date", "account_status"]);
  assert.equal(users.headers.length, USER_HEADERS.length);
  assert.ok(entries.headers.includes("User ID"));
  assert.equal(entries.rows[0][entries.headers.indexOf("User ID")], undefined);
});

test("Sheet1 reads only owned records and never assigns legacy rows", () => {
  const today = new Date().toISOString().slice(0, 10);
  const privateEntry = ["user-1", "owned", today, 1, "[]", 0, "", "", "private", "[]", "note", "created", "updated"];
  const legacyEntry = ["", "legacy", today, 2, "[]", 0, "", "", "legacy private", "[]", "old note", "created", "updated"];
  const { context } = appsScriptContext([], [privateEntry, legacyEntry]);
  const entries = context.diaryReadEntries_("user-1");
  assert.deepEqual(Array.from(entries, (entry) => entry.entryId), ["owned"]);
  assert.equal(legacyEntry[0], "");
});

test("guest save appends only a new unowned Sheet1 row and leaves existing rows unchanged", () => {
  const old = ["old time", "Legacy record", "2026-01-01", 1, true, false, "Jamaat", "", "Jamaat", "", "Jamaat", "", "Jamaat", "", "Jamaat", "", 20, "keep", "06:00", "22:00", 480, "old activity", "", "", "", "", "", "", "", "", "", "", "", ""];
  const { context, entries } = appsScriptContext([], [old]);
  const before = old.slice();
  const body = {
    action: "saveGuestEntry",
    guestToken: "a".repeat(64),
    entry: {
      date: "2026-12-22",
      day: 3,
      prayers: Array.from({ length: 5 }, () => ({ status: "Jamaat", reason: "" })),
      screenTimeMinutes: 30,
      wakeTime: "06:00",
      sleepTime: "22:00",
      activities: "Guest session test",
      tasks: [{ id: "quran", title: "Read Quran", completed: true }],
      notes: ""
    }
  };
  const response = context.doPost({ postData: { contents: JSON.stringify(body) } });
  const payload = JSON.parse(response.value);
  assert.equal(payload.ok, true);
  assert.equal(payload.data.entry.date, "2026-12-22");
  assert.equal(entries.rows.length, 2);
  assert.deepEqual(entries.rows[0], before);
  assert.equal(entries.rows[1][entries.headers.indexOf("User ID")], "");
  assert.equal(entries.rows[1][entries.headers.indexOf("Activities")], "Guest session test");
  assert.equal(Array.from(context.diaryReadGuestEntries_(body.guestToken), (entry) => entry.activities).join(""), "Guest session test");
  assert.equal(context.diaryReadGuestEntries_("b".repeat(64)).length, 0);
});

test("leaderboard exposes only opted-in public statistics and uses normalized completion", () => {
  const today = new Date().toISOString().slice(0, 10);
  const registeredAt = new Date().toISOString();
  const prayerData = JSON.stringify(Array.from({ length: 5 }, () => ({ status: "Not prayed", reason: "private" })));
  const userOneTasks = JSON.stringify([{ id: "quran", title: "Read Quran", completed: true }]);
  const userTwoTasks = JSON.stringify([
    { id: "quran", title: "Read Quran", completed: true },
    { id: "lecture", title: "Listen to a lecture", completed: true }
  ]);
  const { context } = appsScriptContext([
    ["user-1", "Member One", "one@example.com", "$2b$12$" + "a".repeat(53), registeredAt, "Active", true, 0, "", "", 0],
    ["user-2", "Member Two", "two@example.com", "$2b$12$" + "b".repeat(53), registeredAt, "Active", true, 0, "", "", 0],
    ["private-user", "Private Member", "private@example.com", "$2b$12$" + "c".repeat(53), registeredAt, "Active", false, 0, "", "", 0]
  ], [
    ["user-1", "entry-1", today, 1, prayerData, 30, "07:00", "23:00", "private activity", userOneTasks, "private note", "created", "updated"],
    ["user-2", "entry-2", today, 1, prayerData, 60, "08:00", "22:00", "private activity", userTwoTasks, "private note", "created", "updated"],
    ["private-user", "entry-3", today, 1, prayerData, 60, "08:00", "22:00", "private activity", userTwoTasks, "private note", "created", "updated"]
  ]);
  const leaderboard = context.diaryLeaderboard_("overall");
  assert.deepEqual(Array.from(leaderboard, (member) => member.name).sort(), ["Member One", "Member Two"]);
  assert.equal(leaderboard[0].productivityPoints, leaderboard[1].productivityPoints);
  assert.equal(leaderboard[0].completedTasks + leaderboard[1].completedTasks, 3);
  for (const member of leaderboard) {
    assert.equal("email" in member, false);
    assert.equal("notes" in member, false);
    assert.equal("prayers" in member, false);
    assert.equal("screenTimeMinutes" in member, false);
  }
});

test("all shipped interface source is English", () => {
  for (const file of ["www/index.html", "www/app.js", "www/app.css", "www/native-bridge.js"]) {
    assert.doesNotMatch(text(file), /[\u0600-\u06ff]/u, `${file} contains non-English Urdu/Arabic interface text`);
  }
});

test("frontend references only IDs present in its HTML", () => {
  const html = text("www/index.html");
  const app = text("www/app.js");
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]));
  ids.add("retryLeaderboard");
  const refs = [...app.matchAll(/\$\("([A-Za-z][A-Za-z0-9_-]*)"\)/g)].map((match) => match[1]);
  const missing = [...new Set(refs.filter((id) => !ids.has(id)))];
  assert.deepEqual(missing, []);
});

test("guest diary saves post directly to the deployed Apps Script Web App", () => {
  const config = text("www/config.js");
  const app = text("www/app.js");
  assert.match(config, /https:\/\/script\.google\.com\/macros\/s\/[^\"]+\/exec/);
  assert.doesNotMatch(config, /window\.DAILY_DIARY_API_URL\s*=\s*["']\/api["']/);
  assert.match(app, /api\("saveGuestEntry",\s*\{\s*entry\s*\}\)/);
  assert.match(app, /content-type": "text\/plain;charset=UTF-8"/);
});

