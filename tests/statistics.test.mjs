import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = fs.readFileSync(path.join(root, "www/index.html"), "utf8");
const inlineScript = html.match(/<script>([\s\S]*?)<\/script>/)[1];

function loadStatsHelpers() {
  const start = inlineScript.indexOf("function parseTimeMinutes(");
  const end = inlineScript.indexOf("function renderCompletionSvg(");
  assert.ok(start > 0 && end > start, "statistics helper block must exist in www/index.html");

  const prelude = [
    'const PR = ["Fajr","Zuhr","Asr","Maghrib","Isha"];',
    'const STATUS_TO_CODE = { j: "Jamaat", a: "Alone", q: "Qaza", n: "Not prayed" };',
    'function ymd(d){return [d.getFullYear(),String(d.getMonth()+1).padStart(2,"0"),String(d.getDate()).padStart(2,"0")].join("-")}',
    'function normalizeStatusKey(v){const s=String(v??"").trim().toLowerCase();if(!s)return "";if(["j","jamaat","jamaat ke sath"].includes(s))return "j";if(["a","alone","akele"].includes(s))return "a";if(s==="q"||s.includes("qaza"))return "q";if(["n","nahi","not prayed","not performed","did not perform"].includes(s))return "n";return "";}'
  ].join("\n");

  const ctx = vm.createContext({ Date, Math, Number, String, Array, Object, Boolean, JSON, Map, parseInt, isFinite });
  new vm.Script(prelude + "\n" + inlineScript.slice(start, end)).runInContext(ctx);
  return ctx;
}

test("Statistics tab, auth gate, range filters, and required sections exist in www/index.html", () => {
  assert.match(html, /id="analyticsTab"/);
  assert.match(html, /id="analyticsView"/);
  assert.match(html, /id="analyticsAuthGate"/);
  assert.match(html, /data-analytics-range="today"/);
  assert.match(html, /data-analytics-range="7"/);
  assert.match(html, /data-analytics-range="30"/);
  assert.match(html, /Daily Overview/);
  assert.match(html, /Weekly Progress/);
  assert.match(html, /Habit Tracking/);
  assert.match(html, /Health &amp; Routine/);
  assert.match(html, /Quran &amp; Lecture Consistency/);
  assert.match(html, /loadPersonalStatistics/);
  assert.doesNotMatch(html, /script\.google\.com|no-cors|fetchStatsJsonp/i);
});

test("Statistics tab is visible to normal users inside the navigation drawer", () => {
  const navBlock = html.match(/<nav class="nav-list"[^>]*>([\s\S]*?)<\/nav>/);
  assert.ok(navBlock, ".nav-list container must exist inside drawer");
  assert.match(navBlock[1], /id="analyticsTab"/);
  assert.doesNotMatch(navBlock[1], /id="analyticsTab"[^>]*\bhidden\b/);
  assert.match(navBlock[1], /id="adminTab"[^>]*\bhidden\b/);
  assert.match(html, /\.nav-item\{[^}]*width:100%;/);
});

test("extractEntryMetrics supports normalized API fields and legacy Sheet column names", () => {
  const ctx = loadStatsHelpers();

  const modern = ctx.extractEntryMetrics({
    date: "2026-12-24",
    tasks: [
      { id: "quran", title: "Read Quran", completed: true },
      { id: "lecture", title: "Listen to a lecture", completed: false }
    ],
    prayers: [
      { status: "Jamaat", reason: "" },
      { status: "Akele", reason: "Work" },
      { status: "Qaza", reason: "Traffic" },
      { status: "Nahi", reason: "Sick" },
      { status: "", reason: "" }
    ],
    screenTimeMinutes: 90,
    wakeTime: "06:30",
    sleepTime: "23:00"
  });

  assert.equal(modern.completedTasks, 1);
  assert.equal(modern.totalTasks, 2);
  assert.equal(modern.quranDone, true);
  assert.equal(modern.lectureDone, false);
  assert.deepEqual(Array.from(modern.prayers), ["Jamaat", "Alone", "Qaza", "Not prayed", ""]);
  assert.equal(modern.screenTimeMinutes, 90);
  assert.equal(modern.sleepDurationMinutes, 450); // 23:00 -> 06:30 overnight

  // Legacy sheet-style field aliases
  const legacy = ctx.extractEntryMetrics({
    Date: "2026-12-23",
    "Task Completion": JSON.stringify([{ id: "quran", title: "Read Quran", completed: true }]),
    "Prayer Tracking": JSON.stringify([{ s: "j" }, { s: "a" }, { s: "" }, { s: "q" }, { s: "n" }]),
    "Social Min": 120,
    "Wake Time": "07:00",
    "Sleep Time": "00:00"
  });

  assert.equal(legacy.screenTimeMinutes, 120);
  assert.equal(legacy.sleepDurationMinutes, 420);
  assert.deepEqual(Array.from(legacy.prayers), ["Jamaat", "Alone", "", "Qaza", "Not prayed"]);
});

test("circularAverageTime averages midnight-crossing bedtimes accurately", () => {
  const ctx = loadStatsHelpers();
  // 23:30 (1410) and 00:30 (30) average to 00:00 (0), not 12:00 (720)
  const avg = ctx.circularAverageTime([1410, 30]);
  assert.equal(avg, 0);
  assert.equal(ctx.formatClockMinutes(avg), "12:00 AM");
});

test("computePersonalStatistics filters Today / 7 Days / 30 Days accurately", () => {
  const ctx = loadStatsHelpers();
  const entries = [
    {
      date: "2026-12-24", // Today
      tasks: [{ id: "quran", completed: true }, { id: "lecture", completed: true }],
      prayers: [{ status: "Jamaat" }, { status: "Jamaat" }, { status: "Alone" }, { status: "Qaza" }, { status: "" }],
      screenTimeMinutes: 60,
      wakeTime: "06:00",
      sleepTime: "23:00"
    },
    {
      date: "2026-12-20", // Within 7 days
      tasks: [{ id: "quran", completed: false }, { id: "lecture", completed: true }],
      prayers: [{ status: "Alone" }, { status: "Not prayed" }, { status: "Jamaat" }, { status: "Jamaat" }, { status: "Jamaat" }],
      screenTimeMinutes: 120,
      wakeTime: "07:00",
      sleepTime: "23:30"
    },
    {
      date: "2026-12-05", // Within 30 days, outside 7 days
      tasks: [{ id: "quran", completed: true }, { id: "lecture", completed: false }],
      prayers: [{ status: "Jamaat" }, { status: "Jamaat" }, { status: "Jamaat" }, { status: "Jamaat" }, { status: "Jamaat" }],
      screenTimeMinutes: 30,
      wakeTime: "05:30",
      sleepTime: "22:30"
    },
    {
      date: "2026-10-01", // Outside 30 days
      tasks: [{ id: "quran", completed: false }, { id: "lecture", completed: false }],
      prayers: [{ status: "Not prayed" }, { status: "Not prayed" }, { status: "Not prayed" }, { status: "Not prayed" }, { status: "Not prayed" }],
      screenTimeMinutes: 300,
      wakeTime: "10:00",
      sleepTime: "02:00"
    }
  ];

  const today = ctx.computePersonalStatistics(entries, "today", "2026-12-24");
  assert.equal(today.entryCount, 1);
  assert.equal(today.taskPercent, 100);
  assert.equal(today.recordedPrayers, 4);
  assert.equal(today.performedPrayers, 3); // 2 Jamaat + 1 Alone
  assert.equal(today.prayerPercent, 75);
  assert.equal(today.avgScreenMinutes, 60);
  assert.equal(today.weekly.length, 7);

  const week = ctx.computePersonalStatistics(entries, "7", "2026-12-24");
  assert.equal(week.entryCount, 2);
  assert.equal(week.completedTasks, 3);
  assert.equal(week.totalTasks, 4);
  assert.equal(week.taskPercent, 75);
  assert.equal(week.quranDone, 1);
  assert.equal(week.quranTotal, 2);
  assert.equal(week.lectureDone, 2);
  assert.equal(week.avgScreenMinutes, 90);
  assert.equal(week.totalScreenMinutes, 180);

  const month = ctx.computePersonalStatistics(entries, "30", "2026-12-24");
  assert.equal(month.entryCount, 3);
  assert.equal(month.completedTasks, 4);
  assert.equal(month.totalTasks, 6);
  assert.equal(month.taskPercent, 67);
  assert.equal(month.avgScreenMinutes, 70);
});

test("computePersonalStatistics handles empty records gracefully with no dummy data or NaN", () => {
  const ctx = loadStatsHelpers();
  const empty = ctx.computePersonalStatistics([], "7", "2026-12-24");
  assert.equal(empty.entryCount, 0);
  assert.equal(empty.taskPercent, null);
  assert.equal(empty.prayerPercent, null);
  assert.equal(empty.quranPercent, null);
  assert.equal(empty.lecturePercent, null);
  assert.equal(empty.avgScreenMinutes, null);
  assert.equal(empty.avgWakeMinutes, null);
  assert.equal(empty.avgSleepMinutes, null);
  assert.equal(empty.avgSleepDurationMinutes, null);
  assert.equal(empty.weekly.length, 7);
  assert.equal(empty.weekly.every((d) => !d.hasEntry && d.taskPct === null), true);
});
