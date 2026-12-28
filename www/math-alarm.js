// Daily Diary — Math Alarm module (Web UI + Capacitor Native Android bridge).
// Alarms are persisted strictly offline on the device (native SQLite on Android,
// localStorage fallback in web browsers). Zero Firebase or Google Sheets calls.
(function (global) {
  "use strict";

  const STORAGE_KEY = "dailyDiaryMathAlarmsV1";
  const PREF_24H_KEY = "dailyDiaryAlarm24Hour";
  const MAX_LABEL_LEN = 60;

  const BUILTIN_ALARM_TONES = [
    { id: "morning_bell", label: "Morning Bell", src: "./assets/alarms/morning_bell.wav" },
    { id: "gentle_wake", label: "Gentle Wake", src: "./assets/alarms/gentle_wake.wav" },
    { id: "classic_alarm", label: "Classic Alarm", src: "./assets/alarms/classic_alarm.wav" },
    { id: "digital_alarm", label: "Digital Alarm", src: "./assets/alarms/digital_alarm.wav" },
    { id: "sunrise", label: "Sunrise", src: "./assets/alarms/sunrise.wav" },
    { id: "strong_wake_up", label: "Strong Wake Up", src: "./assets/alarms/strong_wake_up.wav" }
  ];

  const TONE_MAP = new Map(BUILTIN_ALARM_TONES.map((t) => [t.id, t]));
  const VALID_AUDIO_SOURCES = new Set(["builtin", "system", "custom"]);
  const VALID_DIFFICULTIES = new Set(["easy", "medium", "hard", "expert"]);
  const VALID_QUESTION_COUNTS = new Set([1, 3, 5, 10]);
  const DAY_SHORT = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const DAY_FULL = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

  function isNativeAndroid() {
    const cap = global.Capacitor;
    if (!cap || typeof cap.isNativePlatform !== "function" || !cap.isNativePlatform()) {
      return false;
    }
    return typeof cap.getPlatform === "function" ? cap.getPlatform() === "android" : true;
  }

  function getNativePlugin() {
    const cap = global.Capacitor;
    return cap && cap.Plugins && cap.Plugins.MathAlarm ? cap.Plugins.MathAlarm : null;
  }

  function escHtml(val) {
    return String(val ?? "").replace(/[&<>"']/g, (c) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    }[c]));
  }

  function generateAlarmId() {
    const rand = Math.random().toString(16).slice(2, 10).toUpperCase();
    const ts = Date.now().toString(36).slice(-4).toUpperCase();
    return ("MA-" + ts + rand).slice(0, 15);
  }

  function isValidAlarmId(id) {
    return typeof id === "string" && /^[A-Za-z0-9_-]{4,64}$/.test(id.trim());
  }

  function isSafeAudioUri(uri) {
    if (typeof uri !== "string") return false;
    const trimmed = uri.trim();
    if (!trimmed || trimmed.length > 2000) return false;
    return trimmed.startsWith("content://") || trimmed.startsWith("android.resource://");
  }

  function normalizeRepeatDays(rawDays) {
    if (!Array.isArray(rawDays)) return [];
    const seen = new Set();
    for (const d of rawDays) {
      const n = Number(d);
      if (Number.isInteger(n) && n >= 1 && n <= 7) seen.add(n);
    }
    return Array.from(seen).sort((a, b) => a - b);
  }

  function validateAlarmConfig(input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new Error("Alarm configuration is required.");
    }
    const id = input.id ? String(input.id).trim() : generateAlarmId();
    if (!isValidAlarmId(id)) {
      throw new Error("Invalid alarm ID.");
    }
    const hour = Number(input.hour);
    const minute = Number(input.minute);
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
      throw new Error("Hour must be between 0 and 23.");
    }
    if (!Number.isInteger(minute) || minute < 0 || minute > 59) {
      throw new Error("Minute must be between 0 and 59.");
    }
    const label = String(input.label || "").trim().replace(/\s+/g, " ").slice(0, MAX_LABEL_LEN);
    const repeatDays = normalizeRepeatDays(input.repeatDays);
    const enabled = input.enabled !== false;

    const audioSource = String(input.audioSource || "builtin").trim().toLowerCase();
    if (!VALID_AUDIO_SOURCES.has(audioSource)) {
      throw new Error("Invalid audio source.");
    }
    let audioUri = String(input.audioUri || "").trim();
    let audioLabel = String(input.audioLabel || "").trim().slice(0, 80);

    if (audioSource === "builtin") {
      if (!TONE_MAP.has(audioUri)) {
        audioUri = "morning_bell";
      }
      audioLabel = TONE_MAP.get(audioUri).label;
    } else {
      if (!isSafeAudioUri(audioUri)) {
        throw new Error("Please select a valid audio tone or file.");
      }
      if (!audioLabel) {
        audioLabel = audioSource === "system" ? "System Alarm Tone" : "Custom Audio";
      }
    }

    const volRaw = Number(input.volume);
    const volume = Number.isFinite(volRaw) ? Math.max(10, Math.min(100, Math.round(volRaw))) : 85;
    const vibrate = input.vibrate !== false;

    const difficulty = String(input.difficulty || "easy").trim().toLowerCase();
    if (!VALID_DIFFICULTIES.has(difficulty)) {
      throw new Error("Invalid difficulty level.");
    }

    const questionCount = Number(input.questionCount ?? 3);
    if (!VALID_QUESTION_COUNTS.has(questionCount)) {
      throw new Error("Question count must be 1, 3, 5, or 10.");
    }

    const snz = input.snooze && typeof input.snooze === "object" ? input.snooze : {};
    const snoozeEnabled = Boolean(snz.enabled ?? input.snoozeEnabled ?? false);
    const snzMinRaw = Number(snz.minutes ?? input.snoozeMinutes ?? 5);
    const snzMaxRaw = Number(snz.maxAttempts ?? input.snoozeMaxAttempts ?? 2);
    const snzUsedRaw = Number(snz.usedCount ?? input.snoozeUsedCount ?? 0);
    const snoozeMinutes = Number.isFinite(snzMinRaw) ? Math.max(1, Math.min(30, Math.round(snzMinRaw))) : 5;
    const snoozeMaxAttempts = Number.isFinite(snzMaxRaw) ? Math.max(1, Math.min(5, Math.round(snzMaxRaw))) : 2;
    const snoozeUsedCount = Number.isFinite(snzUsedRaw) ? Math.max(0, Math.min(snoozeMaxAttempts, Math.round(snzUsedRaw))) : 0;

    return {
      id,
      label,
      hour,
      minute,
      repeatDays,
      enabled,
      audioSource,
      audioUri,
      audioLabel,
      volume,
      vibrate,
      difficulty,
      questionCount,
      snooze: {
        enabled: snoozeEnabled,
        minutes: snoozeMinutes,
        maxAttempts: snoozeMaxAttempts,
        usedCount: snoozeUsedCount
      },
      nextTriggerAt: Number(input.nextTriggerAt || 0) || 0,
      snoozeUntil: Number(input.snoozeUntil || 0) || 0,
      createdAt: Number(input.createdAt || Date.now()) || Date.now(),
      updatedAt: Number(input.updatedAt || Date.now()) || Date.now()
    };
  }

  function isoDayFromDate(date) {
    const jsDay = date.getDay(); // 0=Sun .. 6=Sat
    return jsDay === 0 ? 7 : jsDay;
  }

  function computeNextTriggerAt(alarm, nowMs = Date.now()) {
    if (!alarm || !alarm.enabled) return 0;
    if (alarm.snoozeUntil && alarm.snoozeUntil > nowMs) {
      return alarm.snoozeUntil;
    }
    const base = new Date(nowMs);
    const candidate = new Date(base.getFullYear(), base.getMonth(), base.getDate(), alarm.hour, alarm.minute, 0, 0);
    const days = normalizeRepeatDays(alarm.repeatDays);

    if (days.length === 0) {
      if (candidate.getTime() <= nowMs + 500) {
        candidate.setDate(candidate.getDate() + 1);
      }
      return candidate.getTime();
    }

    for (let offset = 0; offset <= 7; offset++) {
      const check = new Date(candidate.getFullYear(), candidate.getMonth(), candidate.getDate() + offset, alarm.hour, alarm.minute, 0, 0);
      if (days.includes(isoDayFromDate(check)) && check.getTime() > nowMs + 500) {
        return check.getTime();
      }
    }
    return 0;
  }

  function findNextUpcomingAlarm(alarms, nowMs = Date.now()) {
    if (!Array.isArray(alarms)) return null;
    let best = null;
    for (const alarm of alarms) {
      if (!alarm || !alarm.enabled) continue;
      const triggerAt = computeNextTriggerAt(alarm, nowMs);
      if (!triggerAt) continue;
      if (!best || triggerAt < best.triggerAt) {
        best = { alarm, triggerAt };
      }
    }
    return best;
  }

  function formatAlarmTime(hour, minute, is24Hour = false) {
    const h = Math.max(0, Math.min(23, Number(hour) || 0));
    const m = Math.max(0, Math.min(59, Number(minute) || 0));
    const mm = String(m).padStart(2, "0");
    if (is24Hour) {
      return String(h).padStart(2, "0") + ":" + mm;
    }
    const period = h >= 12 ? "PM" : "AM";
    const h12 = h % 12 || 12;
    return h12 + ":" + mm + " " + period;
  }

  function formatRepeatSummary(repeatDays) {
    const days = normalizeRepeatDays(repeatDays);
    if (days.length === 0) return "Once";
    if (days.length === 7) return "Every day";
    if (days.length === 5 && [1, 2, 3, 4, 5].every((d) => days.includes(d))) return "Weekdays";
    if (days.length === 2 && days.includes(6) && days.includes(7)) return "Weekends";
    return days.map((d) => DAY_SHORT[d]).join(", ");
  }

  function formatCountdown(targetMs, nowMs = Date.now()) {
    if (!targetMs || targetMs <= nowMs) return "Due now";
    const totalMinutes = Math.ceil((targetMs - nowMs) / 60000);
    if (totalMinutes < 1) return "In less than a minute";
    const days = Math.floor(totalMinutes / 1440);
    const hours = Math.floor((totalMinutes % 1440) / 60);
    const mins = totalMinutes % 60;
    const parts = [];
    if (days > 0) parts.push(days + "d");
    if (hours > 0) parts.push(hours + "h");
    if (mins > 0 && days === 0) parts.push(mins + "m");
    return "In " + (parts.join(" ") || "1m");
  }

  function randInt(min, max, rng = Math.random) {
    return min + Math.floor(rng() * (max - min + 1));
  }

  function generateMathQuestion(difficulty = "easy", rng = Math.random) {
    const diff = VALID_DIFFICULTIES.has(String(difficulty || "").toLowerCase())
      ? String(difficulty).toLowerCase()
      : "easy";

    if (diff === "easy") {
      if (rng() < 0.5) {
        const a = randInt(8, 49, rng);
        const b = randInt(6, 39, rng);
        return { prompt: `${a} + ${b} = ?`, answer: a + b, difficulty: diff };
      }
      const a = randInt(25, 89, rng);
      const b = randInt(5, a - 4, rng);
      return { prompt: `${a} - ${b} = ?`, answer: a - b, difficulty: diff };
    }

    if (diff === "medium") {
      if (rng() < 0.5) {
        const a = randInt(4, 15, rng);
        const b = randInt(3, 12, rng);
        return { prompt: `${a} × ${b} = ?`, answer: a * b, difficulty: diff };
      }
      const divisor = randInt(2, 12, rng);
      const quotient = randInt(3, 15, rng);
      return { prompt: `${divisor * quotient} ÷ ${divisor} = ?`, answer: quotient, difficulty: diff };
    }

    if (diff === "hard") {
      const kind = randInt(0, 2, rng);
      if (kind === 0) {
        const a = randInt(4, 12, rng);
        const b = randInt(3, 11, rng);
        const c = randInt(7, 35, rng);
        return { prompt: `(${a} × ${b}) + ${c} = ?`, answer: (a * b) + c, difficulty: diff };
      }
      if (kind === 1) {
        const d = randInt(2, 9, rng);
        const q = randInt(4, 14, rng);
        const a = randInt(5, 16, rng);
        const b = randInt(2, 8, rng);
        return { prompt: `${a} × ${b} + ${d * q} ÷ ${d} = ?`, answer: (a * b) + q, difficulty: diff };
      }
      const a = randInt(6, 15, rng);
      const b = randInt(4, 12, rng);
      const sub = randInt(5, a * b - 5, rng);
      return { prompt: `(${a} × ${b}) - ${sub} = ?`, answer: (a * b) - sub, difficulty: diff };
    }

    // Expert
    const kind = randInt(0, 2, rng);
    if (kind === 0) {
      const base = randInt(4, 13, rng);
      const a = randInt(3, 9, rng);
      const b = randInt(2, 11, rng);
      const c = randInt(5, 25, rng);
      return {
        prompt: `${base}² + (${a} × ${b}) - ${c} = ?`,
        answer: (base * base) + (a * b) - c,
        difficulty: diff
      };
    }
    if (kind === 1) {
      const d = randInt(3, 9, rng);
      const q = randInt(4, 15, rng);
      const m1 = randInt(6, 14, rng);
      const m2 = randInt(4, 12, rng);
      const add = randInt(10, 40, rng);
      return {
        prompt: `(${m1} × ${m2}) - (${d * q} ÷ ${d}) + ${add} = ?`,
        answer: (m1 * m2) - q + add,
        difficulty: diff
      };
    }
    const x = randInt(3, 11, rng);
    const y = randInt(4, 9, rng);
    const z = randInt(2, 7, rng);
    const w = randInt(8, 24, rng);
    return {
      prompt: `(${x} + ${y}) × ${z} + ${w} = ?`,
      answer: ((x + y) * z) + w,
      difficulty: diff
    };
  }

  function checkMathAnswer(question, rawInput) {
    if (!question || typeof question.answer !== "number" || !Number.isFinite(question.answer)) {
      return false;
    }
    const cleaned = String(rawInput ?? "").trim();
    if (!/^-?\d+$/.test(cleaned)) return false;
    return Number(cleaned) === question.answer;
  }

  function createDuplicateGuard() {
    const fired = new Set();
    return {
      shouldTrigger(alarmId, scheduledAtMs, isSnooze = false) {
        if (!isValidAlarmId(alarmId)) return false;
        const bucket = Math.floor((Number(scheduledAtMs) || Date.now()) / 60000);
        const key = `${alarmId}:${isSnooze ? "snz" : "reg"}:${bucket}`;
        if (fired.has(key)) return false;
        fired.add(key);
        return true;
      },
      clear() {
        fired.clear();
      }
    };
  }

  function getPermissionSummary(status) {
    const s = status || {};
    const missing = [];
    if (s.notifications === false) missing.push("notifications");
    if (s.exactAlarm === false) missing.push("exactAlarm");
    if (s.fullScreenIntent === false) missing.push("fullScreenIntent");
    return {
      allReady: missing.length === 0,
      missing,
      needsBatteryAdvice: s.batteryUnrestricted === false
    };
  }

  // --- UI Controller ---
  let alarms = [];
  let is24Hour = false;
  let permissionStatus = null;
  let editingDraft = null;
  let mode = "list"; // "list" | "editor"
  let rootEl = null;
  let modalEl = null;
  let previewAudioEl = null;
  let previewToneId = "";
  let clockTimer = 0;
  let webCheckTimer = 0;
  let webBootstrapDone = false;
  let initialized = false;
  let audioUnlocked = false;
  let audioUnlockBound = false;
  let audioContext = null;
  let lastScheduleMessage = "";
  const webDupGuard = createDuplicateGuard();

  // Active web ringing challenge state (answer stays inside closure — never written to DOM)
  let webRing = null;

  function logInfo(...args) {
    if (typeof console !== "undefined" && typeof console.info === "function") {
      console.info("[MathAlarm]", ...args);
    }
  }

  function logWarn(...args) {
    if (typeof console !== "undefined" && typeof console.warn === "function") {
      console.warn("[MathAlarm]", ...args);
    }
  }

  function logError(...args) {
    if (typeof console !== "undefined" && typeof console.error === "function") {
      console.error("[MathAlarm]", ...args);
    }
  }

  function getOrCreateAudioContext() {
    const AudioCtx = global.AudioContext || global.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!audioContext) {
      try {
        audioContext = new AudioCtx();
      } catch (err) {
        logError("Could not initialize AudioContext:", err);
        return null;
      }
    }
    return audioContext;
  }

  function unlockBrowserAudio() {
    audioUnlocked = true;
    const ctx = getOrCreateAudioContext();
    if (ctx && ctx.state === "suspended" && typeof ctx.resume === "function") {
      ctx.resume().catch((err) => {
        logWarn("AudioContext resume deferred:", err && err.message ? err.message : err);
      });
    }
    if (rootEl && mode === "list") {
      const badge = rootEl.querySelector("#maAudioStatus");
      if (badge) {
        badge.textContent = "Audio ready";
        badge.classList.add("is-ready");
      }
    }
  }

  function bindAudioUnlockListeners() {
    if (isNativeAndroid() || audioUnlockBound || typeof document === "undefined") return;
    audioUnlockBound = true;
    const onGesture = () => {
      unlockBrowserAudio();
      document.removeEventListener("pointerdown", onGesture, true);
      document.removeEventListener("keydown", onGesture, true);
    };
    document.addEventListener("pointerdown", onGesture, true);
    document.addEventListener("keydown", onGesture, true);
  }

  function formatTriggerDateTime(targetMs, use24Hour = is24Hour) {
    if (!targetMs || !Number.isFinite(targetMs)) return "Not scheduled";
    const dt = new Date(targetMs);
    const dayStr = dt.toLocaleDateString("en-GB", { weekday: "short", day: "2-digit", month: "short" });
    return dayStr + ", " + formatAlarmTime(dt.getHours(), dt.getMinutes(), use24Hour);
  }

  function loadLocalAlarms() {
    try {
      if (!global.localStorage) {
        logError("localStorage is unavailable; browser alarms cannot persist across reloads.");
        return [];
      }
      const raw = global.localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) {
        logError("Stored Math Alarms data is invalid (expected array).");
        return [];
      }
      return parsed.map((item) => {
        try {
          return validateAlarmConfig(item);
        } catch (err) {
          logError("Dropped invalid stored alarm record:", err && err.message ? err.message : err, item);
          return null;
        }
      }).filter(Boolean);
    } catch (err) {
      logError("Failed to read alarms from localStorage:", err);
      return [];
    }
  }

  function saveLocalAlarms(list) {
    try {
      if (!global.localStorage) {
        logError("localStorage is unavailable; changes were not saved.");
        return false;
      }
      global.localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
      return true;
    } catch (err) {
      logError("Failed to save alarms to localStorage:", err);
      showNotice("Could not save alarm to browser storage.");
      return false;
    }
  }

  function reconcileWebSchedules(nowMs = Date.now(), graceMs = 120000) {
    let changed = false;
    for (const a of alarms) {
      if (!a.enabled) {
        if (a.nextTriggerAt !== 0) {
          a.nextTriggerAt = 0;
          changed = true;
        }
        continue;
      }
      if (!a.nextTriggerAt || !Number.isFinite(a.nextTriggerAt)) {
        a.nextTriggerAt = computeNextTriggerAt(a, nowMs);
        changed = true;
      } else if (nowMs - a.nextTriggerAt > graceMs) {
        // Missed while browser/tab was closed: reschedule forward cleanly.
        logWarn("Skipped missed alarm window for", a.id, "scheduled at", new Date(a.nextTriggerAt).toISOString());
        a.snoozeUntil = 0;
        if (a.repeatDays && a.repeatDays.length > 0) {
          a.nextTriggerAt = computeNextTriggerAt(a, nowMs);
        } else {
          a.nextTriggerAt = computeNextTriggerAt(a, nowMs);
        }
        changed = true;
      }
    }
    if (changed && !isNativeAndroid()) {
      saveLocalAlarms(alarms);
    }
  }

  function load24HourPref() {
    try {
      const raw = global.localStorage && global.localStorage.getItem(PREF_24H_KEY);
      if (raw === "true") return true;
      if (raw === "false") return false;
    } catch {}
    return false;
  }

  function save24HourPref(val) {
    try {
      if (global.localStorage) {
        global.localStorage.setItem(PREF_24H_KEY, String(Boolean(val)));
      }
    } catch {}
  }

  function showNotice(message) {
    const ui = global.DailyDiaryAuthUI;
    if (ui && typeof ui.showNotice === "function") {
      ui.showNotice(message);
    }
  }

  async function refreshFromStore() {
    const plugin = getNativePlugin();
    if (isNativeAndroid() && plugin) {
      try {
        const res = await plugin.getAlarms();
        alarms = Array.isArray(res && res.alarms) ? res.alarms : [];
        if (typeof res?.is24Hour === "boolean") {
          const pref = (() => {
            try { return global.localStorage.getItem(PREF_24H_KEY); } catch { return null; }
          })();
          if (pref === null) is24Hour = res.is24Hour;
        }
        permissionStatus = await plugin.getAlarmPermissionStatus().catch(() => null);
      } catch (err) {
        showNotice(err && err.message ? err.message : "Could not load alarms.");
      }
    } else {
      alarms = loadLocalAlarms();
      reconcileWebSchedules(Date.now());
      permissionStatus = null;
      startWebAlarmWatcher();
    }
    alarms.sort((a, b) => a.hour - b.hour || a.minute - b.minute);
    render();
  }

  async function persistCreate(config) {
    const validated = validateAlarmConfig(config);
    validated.snoozeUntil = 0;
    validated.snooze.usedCount = 0;
    validated.nextTriggerAt = validated.enabled ? computeNextTriggerAt(validated) : 0;
    const plugin = getNativePlugin();
    if (isNativeAndroid() && plugin) {
      const res = await plugin.createAlarm({ alarm: validated });
      if (res && res.alarm) alarms.push(res.alarm);
    } else {
      alarms.push(validated);
      saveLocalAlarms(alarms);
      startWebAlarmWatcher();
      lastScheduleMessage = validated.enabled
        ? "Scheduled for " + formatTriggerDateTime(validated.nextTriggerAt)
        : "Saved (disabled)";
      logInfo("Created alarm", validated.id, lastScheduleMessage);
    }
    alarms.sort((a, b) => a.hour - b.hour || a.minute - b.minute);
  }

  async function persistUpdate(config) {
    const validated = validateAlarmConfig(config);
    validated.snooze.usedCount = 0;
    validated.snoozeUntil = 0;
    validated.nextTriggerAt = validated.enabled ? computeNextTriggerAt(validated) : 0;
    const plugin = getNativePlugin();
    if (isNativeAndroid() && plugin) {
      const res = await plugin.updateAlarm({ alarm: validated });
      const idx = alarms.findIndex((a) => a.id === validated.id);
      if (idx >= 0 && res && res.alarm) alarms[idx] = res.alarm;
    } else {
      const idx = alarms.findIndex((a) => a.id === validated.id);
      if (idx >= 0) alarms[idx] = validated;
      else alarms.push(validated);
      saveLocalAlarms(alarms);
      webDupGuard.clear();
      startWebAlarmWatcher();
      lastScheduleMessage = validated.enabled
        ? "Rescheduled for " + formatTriggerDateTime(validated.nextTriggerAt)
        : "Updated (disabled)";
      logInfo("Updated alarm", validated.id, lastScheduleMessage);
    }
    alarms.sort((a, b) => a.hour - b.hour || a.minute - b.minute);
  }

  async function persistDelete(id) {
    if (webRing && webRing.alarm && webRing.alarm.id === id) {
      closeWebRingModal();
    }
    const plugin = getNativePlugin();
    if (isNativeAndroid() && plugin) {
      await plugin.deleteAlarm({ id });
    }
    alarms = alarms.filter((a) => a.id !== id);
    if (!isNativeAndroid() || !plugin) {
      saveLocalAlarms(alarms);
    }
  }

  async function persistToggle(id, enabled) {
    const plugin = getNativePlugin();
    if (isNativeAndroid() && plugin) {
      const res = enabled ? await plugin.enableAlarm({ id }) : await plugin.disableAlarm({ id });
      const idx = alarms.findIndex((a) => a.id === id);
      if (idx >= 0 && res && res.alarm) alarms[idx] = res.alarm;
    } else {
      const alarm = alarms.find((a) => a.id === id);
      if (alarm) {
        alarm.enabled = enabled;
        alarm.snoozeUntil = 0;
        alarm.snooze.usedCount = 0;
        alarm.nextTriggerAt = enabled ? computeNextTriggerAt(alarm) : 0;
        saveLocalAlarms(alarms);
      }
    }
  }

  async function stopPreview() {
    const plugin = getNativePlugin();
    if (isNativeAndroid() && plugin && typeof plugin.stopPreview === "function") {
      try { await plugin.stopPreview(); } catch {}
    }
    if (previewAudioEl) {
      try { previewAudioEl.pause(); previewAudioEl.currentTime = 0; } catch {}
      previewAudioEl = null;
    }
    previewToneId = "";
  }

  async function togglePreview(audioSource, audioUri, volume = 85) {
    const key = audioSource + ":" + audioUri;
    if (previewToneId === key) {
      await stopPreview();
      return false;
    }
    await stopPreview();
    const plugin = getNativePlugin();
    if (isNativeAndroid() && plugin && typeof plugin.previewAudio === "function") {
      try {
        await plugin.previewAudio({ audioSource, audioUri, volume });
        previewToneId = key;
        return true;
      } catch (err) {
        showNotice(err && err.message ? err.message : "Could not preview selected audio.");
        return false;
      }
    }
    if (audioSource === "builtin") {
      const tone = TONE_MAP.get(audioUri) || BUILTIN_ALARM_TONES[0];
      try {
        unlockBrowserAudio();
        const audio = new Audio(tone.src);
        audio.volume = Math.max(0.1, Math.min(1, volume / 100));
        audio.onended = () => { previewToneId = ""; previewAudioEl = null; render(); };
        await audio.play();
        previewAudioEl = audio;
        previewToneId = key;
        return true;
      } catch (err) {
        logError("Audio preview failed for", tone.src, err);
        showNotice("Audio preview blocked or unavailable: " + (err && err.message ? err.message : "check browser audio settings."));
        return false;
      }
    }
    showNotice("System and custom audio playback work inside the Android app.");
    return false;
  }

  function startEditor(existing = null) {
    stopPreview();
    if (existing) {
      editingDraft = JSON.parse(JSON.stringify(existing));
      editingDraft._isNew = false;
    } else {
      const d = new Date(Date.now() + 5 * 60000);
      editingDraft = {
        id: generateAlarmId(),
        label: "",
        hour: d.getHours(),
        minute: d.getMinutes(),
        repeatDays: [],
        enabled: true,
        audioSource: "builtin",
        audioUri: "morning_bell",
        audioLabel: "Morning Bell",
        volume: 85,
        vibrate: true,
        difficulty: "easy",
        questionCount: 3,
        snooze: { enabled: false, minutes: 5, maxAttempts: 2, usedCount: 0 },
        _isNew: true
      };
    }
    mode = "editor";
    render();
  }

  function renderPermissionBanner() {
    if (!isNativeAndroid() || !getNativePlugin()) {
      const enabledCount = alarms.filter((a) => a.enabled).length;
      const nextInfo = findNextUpcomingAlarm(alarms, Date.now());
      const watcherActive = Boolean(webCheckTimer);
      const nextText = nextInfo
        ? formatTriggerDateTime(nextInfo.triggerAt) + " (" + formatCountdown(nextInfo.triggerAt) + ")"
        : "No enabled alarm scheduled";
      return '<div class="ma-notice-card">' +
        '<div class="ma-status-row">' +
          '<strong>Browser Preview Mode</strong>' +
          '<span class="ma-status-pill' + (watcherActive ? " is-ready" : "") + '">' +
            (watcherActive ? "Scheduler Active (1s check)" : "Scheduler Stopped") +
          '</span>' +
          '<span id="maAudioStatus" class="ma-status-pill' + (audioUnlocked ? " is-ready" : "") + '">' +
            (audioUnlocked ? "Audio ready" : "Click page to enable sound") +
          '</span>' +
        '</div>' +
        '<p>Active alarms: <strong>' + enabledCount + '</strong> • Next trigger: <strong>' + escHtml(nextText) + '</strong>' +
        (lastScheduleMessage ? ' • ' + escHtml(lastScheduleMessage) : "") + '</p>' +
        '<p>Browser alarms ring while this tab stays open. Install the Daily Diary Android app for native exact alarms, lock-screen math challenges, reboot recovery, system tones, and custom audio files.</p>' +
        '</div>';
    }
    if (!permissionStatus) return "";
    const summary = getPermissionSummary(permissionStatus);
    if (summary.allReady && !summary.needsBatteryAdvice) return "";

    const actions = [];
    if (permissionStatus.notifications === false) {
      actions.push('<button type="button" class="ma-btn-ghost" data-perm="notifications">Allow Notifications</button>');
    }
    if (permissionStatus.exactAlarm === false) {
      actions.push('<button type="button" class="ma-btn-ghost" data-perm="exactAlarm">Enable Exact Alarms</button>');
    }
    if (permissionStatus.fullScreenIntent === false) {
      actions.push('<button type="button" class="ma-btn-ghost" data-perm="fullScreenIntent">Enable Full-Screen Alert</button>');
    }
    if (permissionStatus.batteryUnrestricted === false) {
      actions.push('<button type="button" class="ma-btn-ghost" data-perm="battery">Battery Settings</button>');
    }

    return '<div class="ma-perm-card">' +
      '<div><strong>Android alarm permissions recommended</strong>' +
      '<p>Grant exact-alarm, notification, and full-screen permissions in Android Settings so alarms ring reliably when the screen is locked. Note: Android cannot trigger alarms if the app is force-stopped or the phone is turned off.</p></div>' +
      '<div class="ma-perm-actions">' + actions.join("") + '</div>' +
      '</div>';
  }

  function renderDashboard() {
    const now = new Date();
    const nowTimeText = formatAlarmTime(now.getHours(), now.getMinutes(), is24Hour);
    const nowDateText = now.toLocaleDateString("en-GB", { weekday: "long", day: "2-digit", month: "short" });
    const nextInfo = findNextUpcomingAlarm(alarms, now.getTime());

    const nextHtml = nextInfo
      ? '<strong>' + escHtml(formatAlarmTime(nextInfo.alarm.hour, nextInfo.alarm.minute, is24Hour)) + '</strong>' +
        '<span>' + escHtml(formatCountdown(nextInfo.triggerAt, now.getTime())) + ' • ' +
        escHtml(nextInfo.alarm.label || formatRepeatSummary(nextInfo.alarm.repeatDays)) + '</span>'
      : '<strong>No upcoming alarm</strong><span>Tap + Add Alarm to create one.</span>';

    const listHtml = alarms.length === 0
      ? '<div class="ma-empty-card">' +
          '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="13" r="8"></circle><path d="M12 9v4l2.5 2.5"></path><path d="M5 3 2 6M22 6l-3-3M6.38 18.7 4 21M17.64 18.67 20 21"></path></svg>' +
          '<h3>No Math Alarms yet</h3>' +
          '<p>Create an offline alarm that requires solving math questions before it stops ringing.</p>' +
          '<button type="button" class="p" id="maEmptyAddBtn">+ Add Your First Alarm</button>' +
        '</div>'
      : '<div class="ma-alarm-list">' + alarms.map((a) => {
          const timeStr = formatAlarmTime(a.hour, a.minute, is24Hour);
          const repeatStr = formatRepeatSummary(a.repeatDays);
          const diffLabel = a.difficulty.charAt(0).toUpperCase() + a.difficulty.slice(1);
          const snoozeLabel = a.snooze && a.snooze.enabled
            ? "Snooze: " + a.snooze.maxAttempts + "×" + a.snooze.minutes + "m"
            : "No snooze";
          const nextMs = a.enabled ? (a.nextTriggerAt > now.getTime() ? a.nextTriggerAt : computeNextTriggerAt(a, now.getTime())) : 0;
          return '<article class="ma-alarm-card' + (a.enabled ? "" : " is-off") + '" data-alarm-id="' + escHtml(a.id) + '">' +
            '<div class="ma-alarm-top">' +
              '<div class="ma-alarm-time-wrap">' +
                '<div class="ma-alarm-time">' + escHtml(timeStr) + '</div>' +
                '<div class="ma-alarm-sub">' + escHtml(a.label || repeatStr) + (a.label ? " • " + escHtml(repeatStr) : "") + '</div>' +
                (nextMs ? '<div class="ma-alarm-next">Next: ' + escHtml(formatTriggerDateTime(nextMs)) + ' • ' + escHtml(formatCountdown(nextMs, now.getTime())) + '</div>' : '<div class="ma-alarm-next">Disabled</div>') +
              '</div>' +
              '<label class="ma-switch" aria-label="Toggle alarm ' + escHtml(timeStr) + '">' +
                '<input type="checkbox" class="ma-toggle-input" data-id="' + escHtml(a.id) + '"' + (a.enabled ? " checked" : "") + '>' +
                '<span class="ma-switch-track"></span>' +
              '</label>' +
            '</div>' +
            '<div class="ma-alarm-chips">' +
              '<span class="ma-chip">' + escHtml(diffLabel + " • " + a.questionCount + " Q") + '</span>' +
              '<span class="ma-chip">' + escHtml(a.audioLabel || "Morning Bell") + '</span>' +
              '<span class="ma-chip">' + escHtml(snoozeLabel) + '</span>' +
              '<span class="ma-chip">' + escHtml(a.vibrate ? "Vibrate On" : "Vibrate Off") + '</span>' +
            '</div>' +
            '<div class="ma-alarm-actions">' +
              '<button type="button" class="ma-btn-ghost" data-action="test" data-id="' + escHtml(a.id) + '">Test Ring</button>' +
              '<button type="button" class="ma-btn-ghost" data-action="edit" data-id="' + escHtml(a.id) + '">Edit</button>' +
              '<button type="button" class="ma-btn-danger" data-action="delete" data-id="' + escHtml(a.id) + '">Delete</button>' +
            '</div>' +
          '</article>';
        }).join("") + '</div>';

    rootEl.innerHTML =
      '<div class="dashboard-shell ma-shell">' +
        '<header class="dashboard-header ma-header">' +
          '<h2 class="dashboard-title">Math Alarm <small>Offline wake-up alarms powered by math challenges</small></h2>' +
          '<div class="ma-header-actions">' +
            '<button type="button" class="g ma-test-now-btn" id="maTestNowBtn">Test Alarm Now</button>' +
            '<button type="button" class="g ma-format-btn" id="maFormatToggle">' + (is24Hour ? "24h" : "12h") + '</button>' +
            '<button type="button" class="p ma-add-btn" id="maAddBtn">+ Add Alarm</button>' +
          '</div>' +
        '</header>' +
        '<div class="ma-hero-grid">' +
          '<div class="ma-clock-card">' +
            '<small>Current Time</small>' +
            '<strong id="maLiveClock">' + escHtml(nowTimeText) + '</strong>' +
            '<span>' + escHtml(nowDateText) + '</span>' +
          '</div>' +
          '<div class="ma-next-card">' +
            '<small>Next Upcoming Alarm</small>' +
            nextHtml +
          '</div>' +
        '</div>' +
        renderPermissionBanner() +
        listHtml +
      '</div>';

    bindDashboardEvents();
  }

  function renderEditor() {
    const d = editingDraft;
    const is12 = !is24Hour;
    const displayHour = is12 ? (d.hour % 12 || 12) : d.hour;
    const period = d.hour >= 12 ? "PM" : "AM";
    const days = normalizeRepeatDays(d.repeatDays);
    const repeatPreset =
      days.length === 0 ? "once" :
      days.length === 7 ? "daily" :
      days.length === 5 && [1, 2, 3, 4, 5].every((x) => days.includes(x)) ? "weekdays" :
      days.length === 2 && days.includes(6) && days.includes(7) ? "weekends" : "custom";

    const audioKey = d.audioSource + ":" + d.audioUri;
    const toneListHtml = BUILTIN_ALARM_TONES.map((t) => {
      const selected = d.audioSource === "builtin" && d.audioUri === t.id;
      const isPlaying = previewToneId === "builtin:" + t.id;
      return '<div class="ma-tone-row' + (selected ? " selected" : "") + '">' +
        '<button type="button" class="ma-tone-select" data-tone-id="' + escHtml(t.id) + '">' +
          '<span class="ma-radio" aria-hidden="true"></span>' +
          '<span>' + escHtml(t.label) + '</span>' +
        '</button>' +
        '<button type="button" class="ma-btn-ghost ma-preview-btn" data-preview-src="builtin" data-preview-uri="' + escHtml(t.id) + '">' +
          (isPlaying ? "Stop" : "Preview") +
        '</button>' +
      '</div>';
    }).join("");

    let audioPanelHtml = "";
    if (d.audioSource === "builtin") {
      audioPanelHtml = '<div class="ma-tone-list">' + toneListHtml + '</div>';
    } else if (d.audioSource === "system") {
      audioPanelHtml =
        '<div class="ma-picker-box">' +
          '<div><strong>' + escHtml(d.audioLabel || "No system tone selected yet") + '</strong>' +
          '<small>' + (isNativeAndroid() ? "Uses Android's built-in alarm ringtone picker." : "Available in the Android app. Select a Daily Diary Tone to preview in browser.") + '</small></div>' +
          '<div class="ma-picker-actions">' +
            '<button type="button" class="ma-btn-ghost" id="maPickSystemTone">Choose System Tone</button>' +
            (d.audioUri && isSafeAudioUri(d.audioUri)
              ? '<button type="button" class="ma-btn-ghost" data-preview-src="system" data-preview-uri="' + escHtml(d.audioUri) + '">' + (previewToneId === audioKey ? "Stop" : "Preview") + '</button>'
              : "") +
          '</div>' +
        '</div>';
    } else {
      audioPanelHtml =
        '<div class="ma-picker-box">' +
          '<div><strong>' + escHtml(d.audioLabel || "No custom audio selected yet") + '</strong>' +
          '<small>' + (isNativeAndroid() ? "Supports MP3, M4A, and WAV via Android Storage Access Framework. Falls back to Morning Bell if moved or unavailable." : "Available in the Android app via native file picker.") + '</small></div>' +
          '<div class="ma-picker-actions">' +
            '<button type="button" class="ma-btn-ghost" id="maPickCustomAudio">Choose Audio File</button>' +
            (d.audioUri && isSafeAudioUri(d.audioUri)
              ? '<button type="button" class="ma-btn-ghost" data-preview-src="custom" data-preview-uri="' + escHtml(d.audioUri) + '">' + (previewToneId === audioKey ? "Stop" : "Preview") + '</button>'
              : "") +
          '</div>' +
        '</div>';
    }

    rootEl.innerHTML =
      '<div class="dashboard-shell ma-shell">' +
        '<header class="dashboard-header ma-header">' +
          '<h2 class="dashboard-title">' + (d._isNew ? "Add Alarm" : "Edit Alarm") + ' <small>Configure schedule, sound, and math challenge</small></h2>' +
          '<button type="button" class="g ma-back-btn" id="maCancelEditor">Back</button>' +
        '</header>' +
        '<div class="dashboard-panel ma-editor-panel">' +
          '<div class="ma-field-group">' +
            '<label class="f">Alarm Time</label>' +
            '<div class="ma-time-picker">' +
              '<input type="number" id="maHourInput" min="' + (is12 ? "1" : "0") + '" max="' + (is12 ? "12" : "23") + '" value="' + displayHour + '" aria-label="Hour">' +
              '<span class="ma-time-colon">:</span>' +
              '<input type="number" id="maMinuteInput" min="0" max="59" value="' + String(d.minute).padStart(2, "0") + '" aria-label="Minute">' +
              (is12
                ? '<div class="ma-ampm-toggle">' +
                    '<button type="button" data-ampm="AM" class="' + (period === "AM" ? "active" : "") + '">AM</button>' +
                    '<button type="button" data-ampm="PM" class="' + (period === "PM" ? "active" : "") + '">PM</button>' +
                  '</div>'
                : '<span class="ma-24h-tag">24h</span>') +
            '</div>' +
          '</div>' +

          '<div class="ma-field-group">' +
            '<label class="f" for="maLabelInput">Label (optional)</label>' +
            '<input id="maLabelInput" maxlength="60" placeholder="e.g. Fajr Wake Up" value="' + escHtml(d.label || "") + '">' +
          '</div>' +

          '<div class="ma-field-group">' +
            '<label class="f">Repeat</label>' +
            '<div class="ma-pill-row">' +
              [["once", "Once"], ["daily", "Every day"], ["weekdays", "Weekdays"], ["weekends", "Weekends"], ["custom", "Custom"]].map(([k, lbl]) =>
                '<button type="button" class="ma-pill' + (repeatPreset === k ? " active" : "") + '" data-repeat-preset="' + k + '">' + lbl + '</button>'
              ).join("") +
            '</div>' +
            '<div class="ma-days-row">' +
              [1, 2, 3, 4, 5, 6, 7].map((dayNum) =>
                '<button type="button" class="ma-day-btn' + (days.includes(dayNum) ? " active" : "") + '" data-day="' + dayNum + '" title="' + DAY_FULL[dayNum] + '">' + DAY_SHORT[dayNum].slice(0, 2) + '</button>'
              ).join("") +
            '</div>' +
          '</div>' +

          '<div class="ma-field-group">' +
            '<label class="f">Alarm Sound</label>' +
            '<div class="ma-pill-row">' +
              [["builtin", "Daily Diary Tones"], ["system", "Android Tones"], ["custom", "Custom Audio"]].map(([src, lbl]) =>
                '<button type="button" class="ma-pill' + (d.audioSource === src ? " active" : "") + '" data-audio-source="' + src + '">' + lbl + '</button>'
              ).join("") +
            '</div>' +
            audioPanelHtml +
          '</div>' +

          '<div class="ma-two-col">' +
            '<div class="ma-field-group">' +
              '<label class="f" for="maVolumeInput">Volume: <strong id="maVolumeLabel">' + d.volume + '%</strong></label>' +
              '<input type="range" id="maVolumeInput" min="10" max="100" step="5" value="' + d.volume + '">' +
            '</div>' +
            '<div class="ma-field-group ma-inline-switch">' +
              '<div><strong>Vibration</strong><small>Vibrate continuously while ringing</small></div>' +
              '<label class="ma-switch"><input type="checkbox" id="maVibrateInput"' + (d.vibrate ? " checked" : "") + '><span class="ma-switch-track"></span></label>' +
            '</div>' +
          '</div>' +

          '<div class="ma-field-group">' +
            '<label class="f">Math Difficulty</label>' +
            '<div class="ma-pill-row">' +
              [["easy", "Easy (+ / −)"], ["medium", "Medium (× / ÷)"], ["hard", "Hard (Mixed)"], ["expert", "Expert"]].map(([k, lbl]) =>
                '<button type="button" class="ma-pill' + (d.difficulty === k ? " active" : "") + '" data-difficulty="' + k + '">' + lbl + '</button>'
              ).join("") +
            '</div>' +
          '</div>' +

          '<div class="ma-field-group">' +
            '<label class="f">Number of Questions</label>' +
            '<div class="ma-pill-row">' +
              [1, 3, 5, 10].map((cnt) =>
                '<button type="button" class="ma-pill' + (d.questionCount === cnt ? " active" : "") + '" data-qcount="' + cnt + '">' + cnt + (cnt === 1 ? " Question" : " Questions") + '</button>'
              ).join("") +
            '</div>' +
          '</div>' +

          '<div class="ma-field-group">' +
            '<label class="f">Snooze</label>' +
            '<div class="ma-pill-row">' +
              '<button type="button" class="ma-pill' + (!d.snooze.enabled ? " active" : "") + '" data-snooze-mode="off">Disabled</button>' +
              '<button type="button" class="ma-pill' + (d.snooze.enabled ? " active" : "") + '" data-snooze-mode="on">Limited Snooze</button>' +
            '</div>' +
            (d.snooze.enabled
              ? '<div class="ma-two-col" style="margin-top:10px">' +
                  '<div><label class="f" for="maSnoozeMin">Minutes</label><select id="maSnoozeMin">' +
                    [1, 3, 5, 10, 15].map((m) => '<option value="' + m + '"' + (d.snooze.minutes === m ? " selected" : "") + '>' + m + ' min</option>').join("") +
                  '</select></div>' +
                  '<div><label class="f" for="maSnoozeMax">Max Attempts</label><select id="maSnoozeMax">' +
                    [1, 2, 3, 5].map((n) => '<option value="' + n + '"' + (d.snooze.maxAttempts === n ? " selected" : "") + '>' + n + (n === 1 ? " attempt" : " attempts") + '</option>').join("") +
                  '</select></div>' +
                '</div>'
              : "") +
          '</div>' +

          '<div class="ma-editor-footer">' +
            '<button type="button" class="g" id="maCancelEditorBottom">Cancel</button>' +
            '<button type="button" class="p" id="maSaveBtn">Save Alarm</button>' +
          '</div>' +
        '</div>' +
      '</div>';

    bindEditorEvents();
  }

  function bindDashboardEvents() {
    const addBtn = rootEl.querySelector("#maAddBtn");
    if (addBtn) addBtn.onclick = () => startEditor(null);
    const emptyAdd = rootEl.querySelector("#maEmptyAddBtn");
    if (emptyAdd) emptyAdd.onclick = () => startEditor(null);
    const testNowBtn = rootEl.querySelector("#maTestNowBtn");
    if (testNowBtn) {
      testNowBtn.onclick = async () => {
        unlockBrowserAudio();
        await stopPreview();
        const sample = alarms.find((a) => a.enabled) || alarms[0] || {
          id: "MA-PREVIEW",
          label: "Test Alarm Preview",
          hour: new Date().getHours(),
          minute: new Date().getMinutes(),
          repeatDays: [],
          enabled: true,
          audioSource: "builtin",
          audioUri: "morning_bell",
          audioLabel: "Morning Bell",
          volume: 85,
          vibrate: true,
          difficulty: "easy",
          questionCount: 1,
          snooze: { enabled: false, minutes: 5, maxAttempts: 1, usedCount: 0 }
        };
        const plugin = getNativePlugin();
        if (isNativeAndroid() && plugin && typeof plugin.testRingAlarm === "function" && alarms.length > 0 && alarms.some((a) => a.id === sample.id)) {
          try {
            await plugin.testRingAlarm({ id: sample.id });
          } catch (err) {
            logError("Native test ring failed:", err);
            showNotice(err && err.message ? err.message : "Could not start test alarm.");
          }
        } else {
          openWebRingingChallenge(sample, { isTest: true });
        }
      };
    }
    const fmtBtn = rootEl.querySelector("#maFormatToggle");
    if (fmtBtn) {
      fmtBtn.onclick = () => {
        is24Hour = !is24Hour;
        save24HourPref(is24Hour);
        render();
      };
    }

    rootEl.querySelectorAll("[data-perm]").forEach((btn) => {
      btn.onclick = async () => {
        const plugin = getNativePlugin();
        if (!plugin) return;
        try {
          permissionStatus = await plugin.requestAlarmPermissions({ type: btn.getAttribute("data-perm") });
          render();
        } catch (err) {
          showNotice(err && err.message ? err.message : "Could not open permission settings.");
        }
      };
    });

    rootEl.querySelectorAll(".ma-toggle-input").forEach((input) => {
      input.onchange = async () => {
        const id = input.getAttribute("data-id");
        try {
          await persistToggle(id, input.checked);
          showNotice(input.checked ? "Alarm enabled." : "Alarm disabled.");
          render();
        } catch (err) {
          showNotice(err && err.message ? err.message : "Could not update alarm.");
          render();
        }
      };
    });

    rootEl.querySelectorAll("[data-action]").forEach((btn) => {
      btn.onclick = async () => {
        const action = btn.getAttribute("data-action");
        const id = btn.getAttribute("data-id");
        const target = alarms.find((a) => a.id === id);
        if (!target) return;
        if (action === "edit") {
          startEditor(target);
        } else if (action === "delete") {
          if (global.confirm && !global.confirm("Delete this alarm?")) return;
          try {
            await persistDelete(id);
            showNotice("Alarm deleted.");
            render();
          } catch (err) {
            showNotice(err && err.message ? err.message : "Could not delete alarm.");
          }
        } else if (action === "test") {
          unlockBrowserAudio();
          await stopPreview();
          const plugin = getNativePlugin();
          if (isNativeAndroid() && plugin && typeof plugin.testRingAlarm === "function") {
            try {
              await plugin.testRingAlarm({ id: target.id });
            } catch (err) {
              logError("Native test ring failed:", err);
              showNotice(err && err.message ? err.message : "Could not start test alarm.");
            }
          } else {
            openWebRingingChallenge(target, { isTest: true });
          }
        }
      };
    });
  }

  function syncDraftTimeFromInputs() {
    if (!editingDraft || !rootEl) return;
    const hInput = rootEl.querySelector("#maHourInput");
    const mInput = rootEl.querySelector("#maMinuteInput");
    if (hInput) {
      let h = Number(hInput.value);
      if (Number.isFinite(h)) {
        if (!is24Hour) {
          h = Math.max(1, Math.min(12, Math.round(h)));
          const isPm = editingDraft.hour >= 12;
          editingDraft.hour = (h % 12) + (isPm ? 12 : 0);
        } else {
          editingDraft.hour = Math.max(0, Math.min(23, Math.round(h)));
        }
      }
    }
    if (mInput) {
      const m = Number(mInput.value);
      if (Number.isFinite(m)) {
        editingDraft.minute = Math.max(0, Math.min(59, Math.round(m)));
      }
    }
    const labelInput = rootEl.querySelector("#maLabelInput");
    if (labelInput) editingDraft.label = labelInput.value;
  }

  function bindEditorEvents() {
    const cancel = () => { stopPreview(); mode = "list"; editingDraft = null; render(); };
    const backBtn = rootEl.querySelector("#maCancelEditor");
    const backBottom = rootEl.querySelector("#maCancelEditorBottom");
    if (backBtn) backBtn.onclick = cancel;
    if (backBottom) backBottom.onclick = cancel;

    const hInput = rootEl.querySelector("#maHourInput");
    const mInput = rootEl.querySelector("#maMinuteInput");
    if (hInput) hInput.onchange = syncDraftTimeFromInputs;
    if (mInput) mInput.onchange = syncDraftTimeFromInputs;
    const labelInput = rootEl.querySelector("#maLabelInput");
    if (labelInput) labelInput.oninput = () => { editingDraft.label = labelInput.value; };

    rootEl.querySelectorAll("[data-ampm]").forEach((btn) => {
      btn.onclick = () => {
        syncDraftTimeFromInputs();
        const wantPm = btn.getAttribute("data-ampm") === "PM";
        const h12 = editingDraft.hour % 12;
        editingDraft.hour = wantPm ? h12 + 12 : h12;
        render();
      };
    });

    rootEl.querySelectorAll("[data-repeat-preset]").forEach((btn) => {
      btn.onclick = () => {
        syncDraftTimeFromInputs();
        const p = btn.getAttribute("data-repeat-preset");
        if (p === "once") editingDraft.repeatDays = [];
        else if (p === "daily") editingDraft.repeatDays = [1, 2, 3, 4, 5, 6, 7];
        else if (p === "weekdays") editingDraft.repeatDays = [1, 2, 3, 4, 5];
        else if (p === "weekends") editingDraft.repeatDays = [6, 7];
        render();
      };
    });

    rootEl.querySelectorAll("[data-day]").forEach((btn) => {
      btn.onclick = () => {
        syncDraftTimeFromInputs();
        const d = Number(btn.getAttribute("data-day"));
        const set = new Set(normalizeRepeatDays(editingDraft.repeatDays));
        if (set.has(d)) set.delete(d); else set.add(d);
        editingDraft.repeatDays = Array.from(set).sort((a, b) => a - b);
        render();
      };
    });

    rootEl.querySelectorAll("[data-audio-source]").forEach((btn) => {
      btn.onclick = async () => {
        syncDraftTimeFromInputs();
        await stopPreview();
        const src = btn.getAttribute("data-audio-source");
        editingDraft.audioSource = src;
        if (src === "builtin" && !TONE_MAP.has(editingDraft.audioUri)) {
          editingDraft.audioUri = "morning_bell";
          editingDraft.audioLabel = "Morning Bell";
        } else if (src !== "builtin" && !isSafeAudioUri(editingDraft.audioUri)) {
          editingDraft.audioUri = "";
          editingDraft.audioLabel = "";
        }
        render();
      };
    });

    rootEl.querySelectorAll("[data-tone-id]").forEach((btn) => {
      btn.onclick = () => {
        syncDraftTimeFromInputs();
        const id = btn.getAttribute("data-tone-id");
        const tone = TONE_MAP.get(id);
        if (!tone) return;
        editingDraft.audioSource = "builtin";
        editingDraft.audioUri = tone.id;
        editingDraft.audioLabel = tone.label;
        render();
      };
    });

    rootEl.querySelectorAll("[data-preview-src]").forEach((btn) => {
      btn.onclick = async () => {
        const src = btn.getAttribute("data-preview-src");
        const uri = btn.getAttribute("data-preview-uri");
        await togglePreview(src, uri, editingDraft.volume);
        render();
      };
    });

    const pickSys = rootEl.querySelector("#maPickSystemTone");
    if (pickSys) {
      pickSys.onclick = async () => {
        syncDraftTimeFromInputs();
        const plugin = getNativePlugin();
        if (!isNativeAndroid() || !plugin) {
          showNotice("Android system tone picker is available in the Android app.");
          return;
        }
        try {
          const res = await plugin.selectSystemTone({ currentUri: editingDraft.audioUri });
          if (res && !res.cancelled && res.audioUri) {
            editingDraft.audioSource = "system";
            editingDraft.audioUri = res.audioUri;
            editingDraft.audioLabel = res.audioLabel || "System Alarm Tone";
            render();
          }
        } catch (err) {
          showNotice(err && err.message ? err.message : "Could not select system tone.");
        }
      };
    }

    const pickCustom = rootEl.querySelector("#maPickCustomAudio");
    if (pickCustom) {
      pickCustom.onclick = async () => {
        syncDraftTimeFromInputs();
        const plugin = getNativePlugin();
        if (!isNativeAndroid() || !plugin) {
          showNotice("Custom audio file picker is available in the Android app.");
          return;
        }
        try {
          const res = await plugin.selectCustomAudio();
          if (res && !res.cancelled && res.audioUri) {
            editingDraft.audioSource = "custom";
            editingDraft.audioUri = res.audioUri;
            editingDraft.audioLabel = res.audioLabel || "Custom Audio";
            if (res.persisted === false) {
              showNotice("Audio selected, though Android could not persist long-term file access.");
            }
            render();
          }
        } catch (err) {
          showNotice(err && err.message ? err.message : "Could not select audio file.");
        }
      };
    }

    const volInput = rootEl.querySelector("#maVolumeInput");
    const volLabel = rootEl.querySelector("#maVolumeLabel");
    if (volInput) {
      volInput.oninput = () => {
        editingDraft.volume = Number(volInput.value);
        if (volLabel) volLabel.textContent = editingDraft.volume + "%";
        if (previewAudioEl) previewAudioEl.volume = Math.max(0.1, Math.min(1, editingDraft.volume / 100));
      };
    }

    const vibInput = rootEl.querySelector("#maVibrateInput");
    if (vibInput) vibInput.onchange = () => { editingDraft.vibrate = vibInput.checked; };

    rootEl.querySelectorAll("[data-difficulty]").forEach((btn) => {
      btn.onclick = () => {
        syncDraftTimeFromInputs();
        editingDraft.difficulty = btn.getAttribute("data-difficulty");
        render();
      };
    });

    rootEl.querySelectorAll("[data-qcount]").forEach((btn) => {
      btn.onclick = () => {
        syncDraftTimeFromInputs();
        editingDraft.questionCount = Number(btn.getAttribute("data-qcount"));
        render();
      };
    });

    rootEl.querySelectorAll("[data-snooze-mode]").forEach((btn) => {
      btn.onclick = () => {
        syncDraftTimeFromInputs();
        editingDraft.snooze.enabled = btn.getAttribute("data-snooze-mode") === "on";
        render();
      };
    });

    const snzMin = rootEl.querySelector("#maSnoozeMin");
    if (snzMin) snzMin.onchange = () => { editingDraft.snooze.minutes = Number(snzMin.value); };
    const snzMax = rootEl.querySelector("#maSnoozeMax");
    if (snzMax) snzMax.onchange = () => { editingDraft.snooze.maxAttempts = Number(snzMax.value); };

    const saveBtn = rootEl.querySelector("#maSaveBtn");
    if (saveBtn) {
      saveBtn.onclick = async () => {
        syncDraftTimeFromInputs();
        try {
          await stopPreview();
          if (editingDraft._isNew) {
            await persistCreate(editingDraft);
            showNotice("Math Alarm saved.");
          } else {
            await persistUpdate(editingDraft);
            showNotice("Math Alarm updated.");
          }
          mode = "list";
          editingDraft = null;
          render();
        } catch (err) {
          showNotice(err && err.message ? err.message : "Could not save alarm.");
        }
      };
    }
  }

  // --- Browser Ringing Challenge Modal (used when testing in browser) ---
  function stopFallbackBeep() {
    if (webRing && webRing.beepTimer) {
      clearInterval(webRing.beepTimer);
      webRing.beepTimer = 0;
    }
  }

  function startFallbackBeep(volume = 85) {
    if (!webRing) return;
    stopFallbackBeep();
    const ctx = getOrCreateAudioContext();
    if (!ctx) {
      logError("No AudioContext available for fallback alarm beep.");
      webRing.audioState = "blocked";
      webRing.audioMessage = "Audio playback unavailable — tap button or check device volume.";
      return;
    }
    if (ctx.state === "suspended") {
      webRing.audioState = "blocked";
      webRing.audioMessage = "Browser paused sound — tap below to play alarm sound.";
    }
    const playPulse = () => {
      try {
        if (ctx.state === "suspended") return;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(880, ctx.currentTime);
        gain.gain.setValueAtTime(Math.max(0.05, Math.min(0.45, (volume / 100) * 0.35)), ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.45);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.46);
      } catch (err) {
        logError("Fallback beep playback error:", err);
      }
    };
    playPulse();
    webRing.beepTimer = setInterval(playPulse, 950);
  }

  function stopWebRingAudio() {
    stopFallbackBeep();
    if (webRing && webRing.audio) {
      try { webRing.audio.pause(); webRing.audio.currentTime = 0; } catch {}
      webRing.audio = null;
    }
  }

  function attemptWebRingAudioPlay() {
    if (!webRing) return;
    const isNonBuiltin = webRing.alarm.audioSource && webRing.alarm.audioSource !== "builtin";
    const tone = TONE_MAP.get(webRing.alarm.audioUri) || BUILTIN_ALARM_TONES[0];
    if (isNonBuiltin) {
      logWarn("Non-bundled audio source", webRing.alarm.audioSource, "is Android-only; falling back to Morning Bell in browser.");
      webRing.audioMessage = "Custom/system audio plays on Android — using Morning Bell in browser.";
    }
    const volume = Math.max(0.1, Math.min(1, (webRing.alarm.volume || 85) / 100));
    stopWebRingAudio();

    if (typeof global.Audio !== "function") {
      logError("HTMLAudio is unavailable in this environment.");
      webRing.audioState = "error";
      webRing.audioMessage = "Audio playback is unavailable in this environment.";
      return;
    }

    try {
      const audio = new Audio(tone.src);
      audio.loop = true;
      audio.volume = volume;
      audio.onerror = () => {
        logError("Failed loading alarm audio file:", tone.src);
        if (!webRing) return;
        webRing.audioState = "error";
        webRing.audioMessage = "Tone file failed to load — using fallback beep.";
        startFallbackBeep(webRing.alarm.volume || 85);
        renderWebRingModal();
      };
      webRing.audio = audio;
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.then === "function") {
        playPromise.then(() => {
          audioUnlocked = true;
          if (!webRing) return;
          webRing.audioState = "playing";
          webRing.audioMessage = "";
          renderWebRingModal();
        }).catch((err) => {
          const isAutoplayBlock = err && (err.name === "NotAllowedError" || /autoplay|interact|gesture/i.test(String(err.message || "")));
          if (isAutoplayBlock) {
            logWarn("Browser blocked alarm autoplay until user interaction:", err.message || err);
            if (!webRing) return;
            webRing.audioState = "blocked";
            webRing.audioMessage = "Browser blocked autoplay — tap the button below to play alarm sound.";
          } else {
            logError("Alarm audio playback failed:", err);
            if (!webRing) return;
            webRing.audioState = "error";
            webRing.audioMessage = "Tone playback failed — using fallback beep.";
            startFallbackBeep(webRing.alarm.volume || 85);
          }
          renderWebRingModal();
        });
      }
    } catch (err) {
      logError("Exception creating alarm audio:", err);
      webRing.audioState = "error";
      webRing.audioMessage = "Could not start audio — using fallback beep.";
      startFallbackBeep(webRing.alarm.volume || 85);
    }
  }

  function closeWebRingModal() {
    stopWebRingAudio();
    webRing = null;
    if (modalEl) {
      modalEl.hidden = true;
      modalEl.innerHTML = "";
    }
  }

  function openWebRingingChallenge(alarm, options = {}) {
    if (!modalEl) {
      modalEl = document.createElement("div");
      modalEl.id = "maWebRingOverlay";
      modalEl.className = "ma-ring-overlay";
      modalEl.setAttribute("role", "dialog");
      modalEl.setAttribute("aria-modal", "true");
      document.body.appendChild(modalEl);
    }

    stopWebRingAudio();
    const isTest = Boolean(options.isTest);
    logInfo("Ringing alarm", alarm.id, isTest ? "(TEST)" : "(SCHEDULED)");

    webRing = {
      alarm,
      isTest,
      audio: null,
      beepTimer: 0,
      audioState: "starting",
      audioMessage: "",
      solved: 0,
      total: Math.max(1, Number(alarm.questionCount) || 3),
      question: generateMathQuestion(alarm.difficulty),
      feedback: ""
    };
    renderWebRingModal();
    attemptWebRingAudioPlay();
  }

  function renderWebRingModal() {
    if (!modalEl || !webRing) return;
    const { alarm, isTest, solved, total, question, feedback, audioState, audioMessage } = webRing;
    const remainingSnooze = !isTest && alarm.snooze && alarm.snooze.enabled
      ? Math.max(0, alarm.snooze.maxAttempts - (alarm.snooze.usedCount || 0))
      : 0;
    const diffLabel = alarm.difficulty.charAt(0).toUpperCase() + alarm.difficulty.slice(1);
    const needsSoundButton = audioState === "blocked" || audioState === "error";

    modalEl.hidden = false;
    modalEl.innerHTML =
      '<div class="ma-ring-card">' +
        '<span class="ma-ring-badge">' + (isTest ? "MATH ALARM TEST" : "MATH ALARM") + '</span>' +
        '<div class="ma-ring-time">' + escHtml(formatAlarmTime(alarm.hour, alarm.minute, is24Hour)) + '</div>' +
        '<div class="ma-ring-label">' + escHtml(alarm.label || "Time to wake up") + '</div>' +
        (audioMessage
          ? '<div class="ma-ring-audio-alert">' + escHtml(audioMessage) + '</div>'
          : "") +
        (needsSoundButton
          ? '<button type="button" class="g ma-ring-sound-btn" id="maRingPlaySoundBtn">Tap to Play Alarm Sound</button>'
          : "") +
        '<div class="ma-ring-progress">Question ' + (solved + 1) + ' of ' + total + ' • ' + escHtml(diffLabel) + '</div>' +
        '<div class="ma-ring-question">' + escHtml(question.prompt) + '</div>' +
        '<input type="text" inputmode="numeric" id="maRingAnswerInput" class="ma-ring-input" placeholder="Enter answer" autocomplete="off">' +
        '<div class="ma-ring-feedback" id="maRingFeedback">' + escHtml(feedback) + '</div>' +
        '<button type="button" class="p ma-ring-submit" id="maRingSubmitBtn">Submit Answer</button>' +
        (remainingSnooze > 0
          ? '<button type="button" class="g ma-ring-snooze" id="maRingSnoozeBtn">Snooze ' + alarm.snooze.minutes + ' min (' + remainingSnooze + ' left)</button>'
          : "") +
      '</div>';

    const input = modalEl.querySelector("#maRingAnswerInput");
    const submit = modalEl.querySelector("#maRingSubmitBtn");
    const snoozeBtn = modalEl.querySelector("#maRingSnoozeBtn");
    const playSoundBtn = modalEl.querySelector("#maRingPlaySoundBtn");
    if (playSoundBtn) {
      playSoundBtn.onclick = () => {
        unlockBrowserAudio();
        attemptWebRingAudioPlay();
      };
    }
    if (input) input.focus();

    const handleSubmit = async () => {
      unlockBrowserAudio();
      const val = input ? input.value : "";
      if (!checkMathAnswer(webRing.question, val)) {
        webRing.feedback = "Incorrect answer — alarm keeps ringing.";
        renderWebRingModal();
        return;
      }
      webRing.solved++;
      if (webRing.solved >= webRing.total) {
        const alarmId = webRing.alarm.id;
        const wasTest = webRing.isTest;
        const isOneTime = !webRing.alarm.repeatDays || webRing.alarm.repeatDays.length === 0;
        closeWebRingModal();
        if (!wasTest) {
          if (isOneTime) {
            await persistToggle(alarmId, false);
          } else {
            const target = alarms.find((item) => item.id === alarmId);
            if (target) {
              target.snoozeUntil = 0;
              target.snooze.usedCount = 0;
              target.nextTriggerAt = computeNextTriggerAt(target, Date.now() + 1000);
              saveLocalAlarms(alarms);
            }
          }
        }
        showNotice(wasTest ? "Test alarm dismissed." : "Alarm dismissed.");
        render();
        return;
      }
      webRing.question = generateMathQuestion(webRing.alarm.difficulty);
      webRing.feedback = "Correct! Next question.";
      renderWebRingModal();
    };

    if (submit) submit.onclick = handleSubmit;
    if (input) {
      input.onkeydown = (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          handleSubmit();
        }
      };
    }
    if (snoozeBtn) {
      snoozeBtn.onclick = () => {
        const a = webRing.alarm;
        a.snooze.usedCount = (a.snooze.usedCount || 0) + 1;
        a.snoozeUntil = Date.now() + a.snooze.minutes * 60000;
        a.nextTriggerAt = a.snoozeUntil;
        saveLocalAlarms(alarms);
        closeWebRingModal();
        lastScheduleMessage = "Snoozed until " + formatTriggerDateTime(a.snoozeUntil);
        logInfo("Snoozed alarm", a.id, lastScheduleMessage);
        showNotice("Snoozed for " + a.snooze.minutes + " min.");
        render();
      };
    }
  }

  function checkDueWebAlarms(nowMs = Date.now(), graceMs = 120000) {
    if (isNativeAndroid() || webRing) return null;
    for (const a of alarms) {
      if (!a || !a.enabled) continue;
      if (!a.nextTriggerAt || !Number.isFinite(a.nextTriggerAt)) {
        a.nextTriggerAt = computeNextTriggerAt(a, nowMs);
        saveLocalAlarms(alarms);
        continue;
      }
      const dueAt = a.nextTriggerAt;
      if (dueAt <= nowMs && (nowMs - dueAt) <= graceMs) {
        const isSnooze = Boolean(a.snoozeUntil && Math.abs(a.snoozeUntil - dueAt) < 2000);
        if (!webDupGuard.shouldTrigger(a.id, dueAt, isSnooze)) {
          continue;
        }
        a.snoozeUntil = 0;
        if (!isSnooze && a.repeatDays && a.repeatDays.length > 0) {
          a.nextTriggerAt = computeNextTriggerAt(a, dueAt + 61000);
        } else if (!isSnooze) {
          a.snooze.usedCount = 0;
          a.nextTriggerAt = dueAt;
        }
        saveLocalAlarms(alarms);
        openWebRingingChallenge(a, { isTest: false });
        return a;
      }
      if (nowMs - dueAt > graceMs) {
        reconcileWebSchedules(nowMs, graceMs);
      }
    }
    return null;
  }

  function stopWebAlarmWatcher() {
    if (webCheckTimer) {
      clearInterval(webCheckTimer);
      webCheckTimer = 0;
    }
  }

  function startWebAlarmWatcher() {
    if (isNativeAndroid()) {
      stopWebAlarmWatcher();
      return;
    }
    if (webCheckTimer) return;
    bindAudioUnlockListeners();
    webCheckTimer = setInterval(() => {
      checkDueWebAlarms(Date.now());
    }, 1000);
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden) {
          checkDueWebAlarms(Date.now());
          if (rootEl && mode === "list") {
            const el = rootEl.querySelector("#maLiveClock");
            if (el) {
              const now = new Date();
              el.textContent = formatAlarmTime(now.getHours(), now.getMinutes(), is24Hour);
            }
          }
        }
      });
    }
    logInfo("Browser alarm scheduler active (1s polling). Enabled alarms:", alarms.filter((a) => a.enabled).length);
  }

  function bootstrapWebAlarms() {
    if (webBootstrapDone || isNativeAndroid()) return;
    webBootstrapDone = true;
    is24Hour = load24HourPref();
    alarms = loadLocalAlarms();
    reconcileWebSchedules(Date.now());
    startWebAlarmWatcher();
    if (alarms.length > 0) {
      const next = findNextUpcomingAlarm(alarms, Date.now());
      if (next) {
        logInfo("Restored", alarms.length, "alarm(s) from localStorage. Next:", formatTriggerDateTime(next.triggerAt));
      }
    }
  }

  function startClockLoop() {
    if (clockTimer) return;
    clockTimer = setInterval(() => {
      if (!rootEl || mode !== "list") return;
      const el = rootEl.querySelector("#maLiveClock");
      if (el) {
        const now = new Date();
        el.textContent = formatAlarmTime(now.getHours(), now.getMinutes(), is24Hour);
      }
    }, 15000);
  }

  function render() {
    if (!rootEl) return;
    if (mode === "editor" && editingDraft) {
      renderEditor();
    } else {
      renderDashboard();
    }
  }

  async function mount(containerId = "mathAlarmView") {
    rootEl = typeof document !== "undefined" ? document.getElementById(containerId) : null;
    if (!rootEl) return;
    is24Hour = load24HourPref();

    if (!initialized) {
      initialized = true;
      const plugin = getNativePlugin();
      if (isNativeAndroid() && plugin && typeof plugin.addListener === "function") {
        stopWebAlarmWatcher();
        plugin.addListener("alarmDismissed", () => refreshFromStore());
        plugin.addListener("alarmSnoozed", () => refreshFromStore());
      } else {
        startWebAlarmWatcher();
      }
      startClockLoop();
    }
    mode = "list";
    editingDraft = null;
    await refreshFromStore();
  }

  function onHide() {
    stopPreview();
  }

  const api = {
    BUILTIN_ALARM_TONES,
    validateAlarmConfig,
    normalizeRepeatDays,
    computeNextTriggerAt,
    findNextUpcomingAlarm,
    formatAlarmTime,
    formatRepeatSummary,
    formatCountdown,
    generateMathQuestion,
    checkMathAnswer,
    createDuplicateGuard,
    getPermissionSummary,
    isSafeAudioUri,
    isValidAlarmId,
    checkDueWebAlarms,
    reconcileWebSchedules,
    mount,
    onHide,
    refresh: refreshFromStore
  };

  global.DailyDiaryMathAlarm = api;
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", bootstrapWebAlarms, { once: true });
    } else {
      bootstrapWebAlarms();
    }
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
