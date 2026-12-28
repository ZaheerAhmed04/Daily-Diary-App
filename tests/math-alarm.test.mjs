import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

function loadMathAlarmModule() {
  const code = read("www/math-alarm.js");
  const ctx = vm.createContext({
    window: {},
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    Boolean,
    JSON,
    Map,
    Set,
    RegExp,
    Error,
    Promise,
    parseInt,
    isFinite,
    isNaN,
    setInterval: () => 1,
    clearInterval: () => {},
    console
  });
  ctx.window = ctx;
  vm.runInContext(code, ctx, { filename: "www/math-alarm.js" });
  return ctx.DailyDiaryMathAlarm;
}

test("TOOLS section, Math Alarm button, view container, and script are integrated cleanly", () => {
  const html = read("www/index.html");
  assert.match(html, /class="nav-tools-section"/);
  assert.match(html, />Tools</);
  assert.match(html, /id="mathAlarmTab"/);
  assert.match(html, /Math Alarm/);
  assert.doesNotMatch(html, /class="nav-tool-badge">NEW</);
  assert.match(html, /body\.cream-theme \.nav-tool-button\.tab-active,body\.cream-theme \.nav-tool-button\.s\{background:linear-gradient\(135deg,#efd475,#d8a83e\)!important/);
  assert.match(html, /body:not\(\.cream-theme\) \.nav-tool-button\.tab-active,body:not\(\.cream-theme\) \.nav-tool-button\.s\{background:#ffffff!important;color:#202124!important;border-color:#ffffff!important;box-shadow:none\}/);
  assert.match(html, /id="mathAlarmView"/);
  assert.match(html, /src="\.\/math-alarm\.js"/);

  // Confirm primary nav items remain unchanged
  const navBlock = html.match(/<nav class="nav-list"[^>]*>([\s\S]*?)<\/nav>/);
  assert.ok(navBlock);
  assert.doesNotMatch(navBlock[1], /mathAlarmTab/);

  // Confirm dark theme rules respect monochrome rules
  const darkMaRules = html.split(/\r?\n/).filter((l) => l.includes("body:not(.cream-theme)") && /\.ma-/.test(l));
  assert.ok(darkMaRules.length >= 6);
  for (const line of darkMaRules) {
    assert.ok(!/(?:background|border(?:-color)?)\s*:[^;}]*#d1d5db/i.test(line), `Unexpected #d1d5db bg/border: ${line}`);
  }
});

test("6 original royalty-free WAV tones exist in both web assets and Android res/raw", () => {
  const ma = loadMathAlarmModule();
  assert.equal(ma.BUILTIN_ALARM_TONES.length, 6);
  for (const tone of ma.BUILTIN_ALARM_TONES) {
    const webFile = path.join(root, "www", "assets", "alarms", `${tone.id}.wav`);
    const rawFile = path.join(root, "android", "app", "src", "main", "res", "raw", `${tone.id}.wav`);
    assert.ok(fs.existsSync(webFile), `Missing web tone: ${webFile}`);
    assert.ok(fs.existsSync(rawFile), `Missing Android raw tone: ${rawFile}`);
    const webBuf = fs.readFileSync(webFile);
    assert.equal(webBuf.slice(0, 4).toString("ascii"), "RIFF");
    assert.equal(webBuf.slice(8, 12).toString("ascii"), "WAVE");
    assert.ok(webBuf.length > 40000, `Tone ${tone.id}.wav should be substantial audio`);
  }
});

test("alarm creation, editing, validation, and audio source safety", () => {
  const ma = loadMathAlarmModule();

  const created = ma.validateAlarmConfig({
    id: "MA-TEST01",
    label: "  Fajr   Wake Up  ",
    hour: 5,
    minute: 15,
    repeatDays: [5, 1, 3, 1, 9, 0],
    enabled: true,
    audioSource: "builtin",
    audioUri: "morning_bell",
    volume: 140,
    vibrate: true,
    difficulty: "hard",
    questionCount: 5,
    snooze: { enabled: true, minutes: 5, maxAttempts: 3, usedCount: 0 }
  });
  assert.equal(created.label, "Fajr Wake Up");
  assert.deepEqual(Array.from(created.repeatDays), [1, 3, 5]);
  assert.equal(created.volume, 100, "volume clamped to 100");
  assert.equal(created.audioLabel, "Morning Bell");
  assert.equal(created.difficulty, "hard");
  assert.equal(created.questionCount, 5);
  assert.equal(created.snooze.enabled, true);

  // Unknown built-in tone falls back safely to morning_bell
  const fallbackTone = ma.validateAlarmConfig({
    hour: 7, minute: 0, audioSource: "builtin", audioUri: "nonexistent"
  });
  assert.equal(fallbackTone.audioUri, "morning_bell");

  // Reject arbitrary file://, javascript:, http://, and data: URIs for custom/system audio
  for (const badUri of [
    "file:///sdcard/secret.mp3",
    "javascript:alert(1)",
    "http://example.com/alarm.mp3",
    "data:audio/wav;base64,AAAA"
  ]) {
    assert.throws(() => ma.validateAlarmConfig({
      hour: 7, minute: 0, audioSource: "custom", audioUri: badUri
    }), /valid audio/i);
  }

  // Allow safe SAF content:// URI
  const custom = ma.validateAlarmConfig({
    id: "MA-CUSTOM1",
    hour: 6,
    minute: 30,
    audioSource: "custom",
    audioUri: "content://com.android.providers.downloads.documents/document/42",
    audioLabel: "my_alarm.mp3"
  });
  assert.equal(custom.audioSource, "custom");
  assert.equal(custom.audioLabel, "my_alarm.mp3");

  // Reject invalid hour/minute/difficulty/questionCount/id
  assert.throws(() => ma.validateAlarmConfig({ hour: 24, minute: 0 }), /Hour/);
  assert.throws(() => ma.validateAlarmConfig({ hour: 7, minute: 60 }), /Minute/);
  assert.throws(() => ma.validateAlarmConfig({ hour: 7, minute: 0, difficulty: "impossible" }), /difficulty/i);
  assert.throws(() => ma.validateAlarmConfig({ hour: 7, minute: 0, questionCount: 7 }), /Question count/);
  assert.throws(() => ma.validateAlarmConfig({ id: "bad/id", hour: 7, minute: 0 }), /Invalid alarm ID/);
});

test("repeat summaries, time formatting, and next alarm calculation", () => {
  const ma = loadMathAlarmModule();

  assert.equal(ma.formatRepeatSummary([]), "Once");
  assert.equal(ma.formatRepeatSummary([1, 2, 3, 4, 5, 6, 7]), "Every day");
  assert.equal(ma.formatRepeatSummary([1, 2, 3, 4, 5]), "Weekdays");
  assert.equal(ma.formatRepeatSummary([6, 7]), "Weekends");
  assert.equal(ma.formatRepeatSummary([1, 3, 5]), "Mon, Wed, Fri");

  assert.equal(ma.formatAlarmTime(0, 5, false), "12:05 AM");
  assert.equal(ma.formatAlarmTime(13, 30, false), "1:30 PM");
  assert.equal(ma.formatAlarmTime(13, 30, true), "13:30");

  // Reference: Friday 2026-12-25 10:00 local time
  const now = new Date(2026, 11, 25, 10, 0, 0, 0).getTime();

  // One-time alarm later today
  const laterToday = ma.computeNextTriggerAt({ enabled: true, hour: 11, minute: 30, repeatDays: [] }, now);
  assert.equal(new Date(laterToday).getDate(), 25);
  assert.equal(new Date(laterToday).getHours(), 11);

  // One-time alarm earlier today rolls to tomorrow
  const tomorrow = ma.computeNextTriggerAt({ enabled: true, hour: 9, minute: 0, repeatDays: [] }, now);
  assert.equal(new Date(tomorrow).getDate(), 26);

  // Repeating Mon/Wed alarm on Friday skips weekend and lands on Monday Dec 28
  const monday = ma.computeNextTriggerAt({ enabled: true, hour: 7, minute: 0, repeatDays: [1, 3] }, now);
  assert.equal(new Date(monday).getDate(), 28);
  assert.equal(new Date(monday).getDay(), 1); // Monday

  // Disabled alarm returns 0
  assert.equal(ma.computeNextTriggerAt({ enabled: false, hour: 12, minute: 0, repeatDays: [] }, now), 0);

  // Snooze timestamp overrides regular schedule while in the future
  const snoozeTarget = now + 5 * 60000;
  assert.equal(
    ma.computeNextTriggerAt({ enabled: true, hour: 23, minute: 0, repeatDays: [], snoozeUntil: snoozeTarget }, now),
    snoozeTarget
  );

  // findNextUpcomingAlarm chooses the soonest enabled alarm
  const next = ma.findNextUpcomingAlarm([
    { id: "MA-A1", enabled: false, hour: 10, minute: 5, repeatDays: [] },
    { id: "MA-A2", enabled: true, hour: 14, minute: 0, repeatDays: [] },
    { id: "MA-A3", enabled: true, hour: 10, minute: 45, repeatDays: [] }
  ], now);
  assert.equal(next.alarm.id, "MA-A3");
  assert.equal(ma.formatCountdown(next.triggerAt, now), "In 45m");
});

test("math challenge generator covers all 4 difficulty levels with zero divide-by-zero", () => {
  const ma = loadMathAlarmModule();

  for (const difficulty of ["easy", "medium", "hard", "expert"]) {
    for (let i = 0; i < 60; i++) {
      const q = ma.generateMathQuestion(difficulty);
      assert.equal(q.difficulty, difficulty);
      assert.ok(typeof q.prompt === "string" && q.prompt.includes("="));
      assert.ok(Number.isInteger(q.answer) && Number.isFinite(q.answer), `Non-integer answer for ${q.prompt}`);
      assert.doesNotMatch(q.prompt, /÷\s*0\b/, "Must never generate division by zero");

      // Correct answer passes; wrong/blank/text fail
      assert.equal(ma.checkMathAnswer(q, String(q.answer)), true);
      assert.equal(ma.checkMathAnswer(q, String(q.answer + 1)), false);
      assert.equal(ma.checkMathAnswer(q, ""), false);
      assert.equal(ma.checkMathAnswer(q, "abc"), false);
      assert.equal(ma.checkMathAnswer(q, `${q.answer}.5`), false);
    }
  }
});

test("duplicate trigger prevention and permission status summary", () => {
  const ma = loadMathAlarmModule();
  const guard = ma.createDuplicateGuard();
  const t0 = 1_798_200_000_000;

  assert.equal(guard.shouldTrigger("MA-ALARM1", t0, false), true);
  assert.equal(guard.shouldTrigger("MA-ALARM1", t0 + 10_000, false), false, "same minute duplicate blocked");
  assert.equal(guard.shouldTrigger("MA-ALARM1", t0 + 10_000, true), true, "snooze event distinct");
  assert.equal(guard.shouldTrigger("MA-ALARM1", t0 + 120_000, false), true, "later minute allowed");
  assert.equal(guard.shouldTrigger("bad/id", t0, false), false, "invalid id rejected");

  assert.deepEqual(
    JSON.parse(JSON.stringify(ma.getPermissionSummary({ notifications: true, exactAlarm: true, fullScreenIntent: true, batteryUnrestricted: true }))),
    { allReady: true, missing: [], needsBatteryAdvice: false }
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(ma.getPermissionSummary({ notifications: false, exactAlarm: false, fullScreenIntent: true, batteryUnrestricted: false }))),
    { allReady: false, missing: ["notifications", "exactAlarm"], needsBatteryAdvice: true }
  );
});

test("native Android alarm classes, manifest permissions, and MainActivity registration exist", () => {
  const manifest = read("android/app/src/main/AndroidManifest.xml");
  for (const perm of [
    "SCHEDULE_EXACT_ALARM",
    "POST_NOTIFICATIONS",
    "USE_FULL_SCREEN_INTENT",
    "RECEIVE_BOOT_COMPLETED",
    "FOREGROUND_SERVICE",
    "FOREGROUND_SERVICE_MEDIA_PLAYBACK",
    "VIBRATE",
    "WAKE_LOCK"
  ]) {
    assert.ok(manifest.includes(`android.permission.${perm}`), `Manifest missing ${perm}`);
  }
  for (const comp of [
    ".alarm.AlarmRingActivity",
    ".alarm.AlarmForegroundService",
    ".alarm.AlarmReceiver",
    ".alarm.BootReceiver"
  ]) {
    assert.ok(manifest.includes(comp), `Manifest missing component ${comp}`);
  }
  assert.match(manifest, /android:foregroundServiceType="mediaPlayback"/);
  assert.match(manifest, /android\.intent\.action\.BOOT_COMPLETED/);
  assert.match(manifest, /android\.intent\.action\.TIME_SET/);
  assert.match(manifest, /android\.intent\.action\.TIMEZONE_CHANGED/);

  const mainActivity = read("android/app/src/main/java/com/zaheer/dailydiary/MainActivity.java");
  assert.match(mainActivity, /registerPlugin\(MathAlarmPlugin\.class\)/);

  const alarmDir = path.join(root, "android", "app", "src", "main", "java", "com", "zaheer", "dailydiary", "alarm");
  for (const file of [
    "AlarmRecord.java",
    "AlarmDatabase.java",
    "AlarmScheduler.java",
    "AlarmMathGenerator.java",
    "AlarmReceiver.java",
    "BootReceiver.java",
    "AlarmForegroundService.java",
    "AlarmRingActivity.java",
    "MathAlarmPlugin.java"
  ]) {
    assert.ok(fs.existsSync(path.join(alarmDir, file)), `Missing native class ${file}`);
  }

  // Verify AlarmRingActivity prevents back dismissal and keeps screen awake
  const ring = read("android/app/src/main/java/com/zaheer/dailydiary/alarm/AlarmRingActivity.java");
  assert.match(ring, /FLAG_KEEP_SCREEN_ON/);
  assert.match(ring, /setShowWhenLocked\(true\)/);
  assert.match(ring, /OnBackPressedCallback/);
  assert.match(ring, /dismissCurrentAlarm/);
});

test("browser mode restores alarms on load, triggers past-minute due alarms, reschedules repeats, and handles autoplay block", async () => {
  const code = read("www/math-alarm.js");
  const intervals = [];
  const logs = { info: [], warn: [], error: [] };
  const store = new Map();
  const createdElements = [];
  const docListeners = {};

  // Alarm scheduled for Friday 2026-12-25 10:00:00 local time (repeating Mon-Fri)
  const alarmTime = new Date(2026, 11, 25, 10, 0, 0, 0).getTime();
  const storedAlarm = {
    id: "MA-BROWSER1",
    label: "Morning Study",
    hour: 10,
    minute: 0,
    repeatDays: [1, 2, 3, 4, 5],
    enabled: true,
    audioSource: "builtin",
    audioUri: "morning_bell",
    audioLabel: "Morning Bell",
    volume: 80,
    vibrate: true,
    difficulty: "easy",
    questionCount: 1,
    snooze: { enabled: false, minutes: 5, maxAttempts: 2, usedCount: 0 },
    nextTriggerAt: alarmTime,
    snoozeUntil: 0,
    createdAt: alarmTime - 60000,
    updatedAt: alarmTime - 60000
  };
  store.set("dailyDiaryMathAlarmsV1", JSON.stringify([storedAlarm]));

  function makeEl(tag) {
    const el = {
      tagName: tag,
      id: "",
      className: "",
      hidden: false,
      innerHTML: "",
      textContent: "",
      value: "",
      attrs: {},
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k] ?? null; },
      focus() {},
      querySelector(sel) {
        if (sel === "#maRingAnswerInput") return this._input || (this._input = makeEl("input"));
        if (sel === "#maRingSubmitBtn") return this._submit || (this._submit = makeEl("button"));
        if (sel === "#maRingPlaySoundBtn") return this._play || (this._play = makeEl("button"));
        if (sel === "#maRingSnoozeBtn") return null;
        return null;
      },
      querySelectorAll() { return []; }
    };
    return el;
  }

  class FakeAudio {
    constructor(src) {
      this.src = src;
      this.loop = false;
      this.volume = 1;
      this.currentTime = 0;
    }
    play() {
      const err = new Error("play() failed because user didn't interact with the document first.");
      err.name = "NotAllowedError";
      return Promise.reject(err);
    }
    pause() {}
  }

  const realNow = alarmTime + 3500; // 3.5 seconds AFTER alarm minute (previously missed!)
  class FakeDate extends Date {
    constructor(...args) {
      if (args.length === 0) super(realNow);
      else super(...args);
    }
    static now() { return realNow; }
  }

  const ctx = vm.createContext({
    window: {},
    document: {
      readyState: "complete",
      body: { appendChild(el) { createdElements.push(el); } },
      getElementById: () => null,
      createElement: (tag) => makeEl(tag),
      addEventListener(ev, fn) { docListeners[ev] = fn; },
      removeEventListener() {}
    },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v))
    },
    Audio: FakeAudio,
    Date: FakeDate,
    Math, Number, String, Array, Object, Boolean, JSON, Map, Set, RegExp, Error, Promise, parseInt, isFinite, isNaN,
    setInterval(fn, ms) { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval() {},
    console: {
      info: (...a) => logs.info.push(a.join(" ")),
      warn: (...a) => logs.warn.push(a.join(" ")),
      error: (...a) => logs.error.push(a.join(" "))
    }
  });
  ctx.window = ctx;
  vm.runInContext(code, ctx, { filename: "www/math-alarm.js" });

  // 1. Watcher auto-started on page load (1s interval) without needing mount()
  assert.ok(intervals.some((i) => i.ms === 1000), "1-second browser watcher must start automatically on load");

  // 2. Due alarm fires even 3.5 seconds past the alarm minute (fixing the 0.5s blind spot)
  const triggered = ctx.DailyDiaryMathAlarm.checkDueWebAlarms(realNow);
  assert.ok(triggered, "Due alarm must trigger 3.5 seconds past scheduled time");
  assert.equal(triggered.id, "MA-BROWSER1");

  // 3. Repeat alarm is immediately rescheduled to next weekday (Monday Dec 28)
  const savedAfter = JSON.parse(store.get("dailyDiaryMathAlarmsV1"));
  assert.equal(savedAfter.length, 1);
  assert.equal(new Date(savedAfter[0].nextTriggerAt).getDate(), 28, "Friday weekday alarm must reschedule to Monday");
  assert.equal(new Date(savedAfter[0].nextTriggerAt).getDay(), 1);

  // 4. Duplicate trigger within same event window is blocked
  assert.equal(ctx.DailyDiaryMathAlarm.checkDueWebAlarms(realNow + 1000), null);

  // 5. Autoplay rejection logs a clear warning and renders the Tap to Play Alarm Sound button
  await new Promise((r) => setImmediate(r));
  assert.ok(logs.warn.some((m) => /autoplay/i.test(m)), "Autoplay block must be logged clearly");
  assert.ok(createdElements.length === 1, "Ringing modal overlay must be created");
  assert.match(createdElements[0].innerHTML, /maRingPlaySoundBtn/, "Modal must show manual play sound button when autoplay blocked");
  assert.match(createdElements[0].innerHTML, /Tap to Play Alarm Sound/);

  // 6. Test Alarm Now button exists in dashboard markup and marks test runs safely
  assert.match(code, /id="maTestNowBtn"/);
  assert.match(code, /Test Alarm Now/);
  assert.match(code, /isTest:\s*true/);
});

test("midnight-crossing alarms, snooze limits, platform separation, and corrupted storage logging", () => {
  const code = read("www/math-alarm.js");

  // 1. Native Android must NOT start JS polling watcher
  const nativeIntervals = [];
  const nativeCtx = vm.createContext({
    window: {
      Capacitor: {
        isNativePlatform: () => true,
        getPlatform: () => "android",
        Plugins: { MathAlarm: { addListener() {} } }
      }
    },
    document: { readyState: "complete", addEventListener() {}, removeEventListener() {}, getElementById: () => null },
    localStorage: { getItem: () => null, setItem() {} },
    Date, Math, Number, String, Array, Object, Boolean, JSON, Map, Set, RegExp, Error, Promise, parseInt, isFinite, isNaN,
    setInterval(fn, ms) { nativeIntervals.push(ms); return 1; },
    clearInterval() {},
    console: { info() {}, warn() {}, error() {} }
  });
  nativeCtx.window.Capacitor = nativeCtx.window.Capacitor;
  Object.assign(nativeCtx, nativeCtx.window);
  vm.runInContext(code, nativeCtx, { filename: "www/math-alarm.js" });
  assert.equal(nativeIntervals.includes(1000), false, "Android native mode must NOT start 1s JS polling");

  // 2. Corrupted localStorage emits console.error instead of crashing silently
  const errorLogs = [];
  const store = new Map([["dailyDiaryMathAlarmsV1", "{not-valid-json"]]);
  const badStoreCtx = vm.createContext({
    window: {},
    document: { readyState: "complete", addEventListener() {}, removeEventListener() {}, getElementById: () => null },
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
    Date, Math, Number, String, Array, Object, Boolean, JSON, Map, Set, RegExp, Error, Promise, parseInt, isFinite, isNaN,
    setInterval: () => 1,
    clearInterval() {},
    console: { info() {}, warn() {}, error: (...a) => errorLogs.push(a.join(" ")) }
  });
  badStoreCtx.window = badStoreCtx;
  vm.runInContext(code, badStoreCtx, { filename: "www/math-alarm.js" });
  assert.ok(errorLogs.some((m) => /localStorage/i.test(m)), "Corrupted localStorage must log an error");

  // 3. Alarm crossing midnight (23:59 -> next day 00:00:02) triggers and advances properly
  // Use a deterministic Date clock inside the VM so this test never flakes as calendar days advance.
  const midnightMinus1Min = new Date(2026, 11, 25, 23, 59, 0, 0).getTime();
  const bootBeforeMidnight = midnightMinus1Min - 30_000; // 23:58:30
  const afterMidnight = new Date(2026, 11, 26, 0, 0, 2, 0).getTime(); // +62s, inside 2-min grace
  class FixedDate extends Date {
    constructor(...args) {
      if (args.length === 0) super(bootBeforeMidnight);
      else super(...args);
    }
    static now() { return bootBeforeMidnight; }
  }
  const midnightStore = new Map([
    ["dailyDiaryMathAlarmsV1", JSON.stringify([{
      id: "MA-MIDNIGHT",
      label: "Late Night Check",
      hour: 23,
      minute: 59,
      repeatDays: [1, 2, 3, 4, 5, 6, 7],
      enabled: true,
      audioSource: "builtin",
      audioUri: "morning_bell",
      audioLabel: "Morning Bell",
      volume: 85,
      vibrate: true,
      difficulty: "easy",
      questionCount: 1,
      snooze: { enabled: true, minutes: 5, maxAttempts: 2, usedCount: 0 },
      nextTriggerAt: midnightMinus1Min,
      snoozeUntil: 0,
      createdAt: midnightMinus1Min - 60000,
      updatedAt: midnightMinus1Min - 60000
    }])]
  ]);
  const modalEls = [];
  const makeMiniEl = () => ({
    hidden: false, innerHTML: "", value: "", attrs: {},
    setAttribute(k, v) { this.attrs[k] = v; },
    querySelector: () => null, querySelectorAll: () => [], focus() {}
  });
  const midnightCtx = vm.createContext({
    window: {},
    document: {
      readyState: "complete",
      body: { appendChild: (el) => modalEls.push(el) },
      getElementById: () => null,
      createElement: makeMiniEl,
      addEventListener() {},
      removeEventListener() {}
    },
    localStorage: { getItem: (k) => midnightStore.get(k) ?? null, setItem: (k, v) => midnightStore.set(k, v) },
    Date: FixedDate, Math, Number, String, Array, Object, Boolean, JSON, Map, Set, RegExp, Error, Promise, parseInt, isFinite, isNaN,
    setInterval: () => 1,
    clearInterval() {},
    console: { info() {}, warn() {}, error() {} }
  });
  midnightCtx.window = midnightCtx;
  vm.runInContext(code, midnightCtx, { filename: "www/math-alarm.js" });

  const fired = midnightCtx.DailyDiaryMathAlarm.checkDueWebAlarms(afterMidnight);
  assert.ok(fired && fired.id === "MA-MIDNIGHT", "23:59 alarm must still fire at 00:00:02 next day");
  const updatedMidnight = JSON.parse(midnightStore.get("dailyDiaryMathAlarmsV1"))[0];
  assert.equal(new Date(updatedMidnight.nextTriggerAt).getDate(), 26, "Daily 23:59 alarm must advance to Dec 26 23:59");
  assert.equal(new Date(updatedMidnight.nextTriggerAt).getHours(), 23);
  assert.equal(new Date(updatedMidnight.nextTriggerAt).getMinutes(), 59);

  // 4. Native Android audit invariants: scheduleAlarmAfter, BootReceiver actions, dismissAlarm ID guard
  const receiverJava = read("android/app/src/main/java/com/zaheer/dailydiary/alarm/AlarmReceiver.java");
  const schedulerJava = read("android/app/src/main/java/com/zaheer/dailydiary/alarm/AlarmScheduler.java");
  const bootJava = read("android/app/src/main/java/com/zaheer/dailydiary/alarm/BootReceiver.java");
  const pluginJava = read("android/app/src/main/java/com/zaheer/dailydiary/alarm/MathAlarmPlugin.java");

  assert.match(schedulerJava, /public static long scheduleAlarmAfter\(/);
  assert.match(schedulerJava, /setAndAllowWhileIdle/);
  assert.match(receiverJava, /scheduleAlarmAfter\(context,\s*alarm,\s*refAfter\)/);
  assert.match(bootJava, /ACTION_BOOT_COMPLETED/);
  assert.match(bootJava, /ACTION_MY_PACKAGE_REPLACED/);
  assert.match(bootJava, /ACTION_TIME_CHANGED/);
  assert.match(bootJava, /ACTION_TIMEZONE_CHANGED/);
  assert.match(bootJava, /ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED/);
  assert.match(pluginJava, /id\.trim\(\)\.equals\(activeId\)/);
});
