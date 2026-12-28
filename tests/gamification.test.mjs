import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const root = path.resolve(import.meta.dirname, "..");
const html = fs.readFileSync(path.join(root, "www/index.html"), "utf8");

function extractInlineScript(source) {
  const matches = [...source.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi)];
  const inline = matches.find((m) => !/\bsrc=/.test(m[0].split(">")[0]) && m[1].includes("function computeGamificationState"));
  assert.ok(inline, "Inline app script with computeGamificationState must exist");
  return inline[1];
}

function loadGamification() {
  const script = extractInlineScript(html);
  const extractConst = (name) => {
    const start = script.indexOf(`const ${name}=`);
    assert.ok(start >= 0, `const ${name} not found`);
    const open = script.indexOf("[", start);
    let depth = 0;
    for (let i = open; i < script.length; i++) {
      if (script[i] === "[") depth++;
      else if (script[i] === "]") {
        depth--;
        if (depth === 0) return script.slice(start, i + 1) + ";";
      }
    }
    throw new Error(`Unclosed const ${name}`);
  };
  const extractFn = (name) => {
    const start = script.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `function ${name} not found`);
    let depth = 0;
    let began = false;
    for (let i = start; i < script.length; i++) {
      if (script[i] === "{") { depth++; began = true; }
      else if (script[i] === "}") {
        depth--;
        if (began && depth === 0) return script.slice(idxOr(start), i + 1);
      }
    }
    throw new Error(`Unclosed function ${name}`);
  };
  const idxOr = (v) => v;

  const ctx = vm.createContext({
    PR: ["Fajr", "Zuhr", "Asr", "Maghrib", "Isha"],
    STATUS_TO_CODE: { j: "Jamaat", a: "Alone", q: "Qaza", n: "Not prayed" },
    console
  });

  const bundle = [
    extractConst("STREAK_MILESTONES"),
    extractConst("SPECIAL_BADGES"),
    extractConst("BADGE_CATALOG"),
    extractFn("ymd"),
    extractFn("normalizeStatusKey"),
    extractFn("safeParseJsonArray"),
    extractFn("parseTimeMinutes"),
    extractFn("formatHistoryDate"),
    extractFn("extractEntryMetrics"),
    extractFn("isValidYmd"),
    extractFn("addDaysYmd"),
    extractFn("diffDaysYmd"),
    extractFn("daysInMonth"),
    extractFn("computeGamificationState"),
    extractFn("getBadgeSvg")
  ].join("\n");

  vm.runInContext(bundle, ctx);
  return ctx;
}

function makeEntry(date, { quran = true, lecture = true, fajr = "Jamaat", updatedAt = "" } = {}) {
  return {
    entryId: `DE-${date}`,
    date,
    tasks: [
      { id: "quran", title: "Read Quran", completed: quran },
      { id: "lecture", title: "Listen to a lecture", completed: lecture }
    ],
    prayers: [
      { status: fajr, reason: "" },
      { status: "Jamaat", reason: "" },
      { status: "Jamaat", reason: "" },
      { status: "Jamaat", reason: "" },
      { status: "Jamaat", reason: "" }
    ],
    updatedAt
  };
}

function makeDateRange(endYmd, count) {
  const [y, m, d] = endYmd.split("-").map(Number);
  const out = [];
  for (let i = count - 1; i >= 0; i--) {
    const dt = new Date(Date.UTC(y, m - 1, d - i));
    out.push(
      `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`
    );
  }
  return out;
}

test("Leaderboard keeps all 3 sub-tabs inside existing #statsView without adding a drawer menu item", () => {
  const navItems = [...html.matchAll(/<button[^>]*id="([^"]+)"[^>]*class="nav-item[^"]*"/g)].map((m) => m[1]);
  assert.deepEqual(navItems, ["diaryTab", "historyTab", "analyticsTab", "statsTab", "profileTab", "adminTab"]);
  for (const id of ["lbTabRankings", "lbTabStreaks", "lbTabAchievements", "lbPanelRankings", "lbPanelStreaks", "lbPanelAchievements", "badgeDetailDialog", "badgeCelebrateToast"]) {
    assert.ok(html.includes(`id="${id}"`), `Missing required gamification element #${id}`);
  }
  assert.ok(html.includes('id="streaksAuthGate"'), "Streaks auth gate must remain present");
});

test("All 19 achievement badges exist with unique SVG artwork and silhouettes", () => {
  const ctx = loadGamification();
  const catalog = vm.runInContext("BADGE_CATALOG", ctx);
  assert.equal(catalog.length, 19);

  const svgs = catalog.map((b) => ctx.getBadgeSvg(b.id, 68).replace(/bdg-[a-z0-9-]+/gi, "ID"));
  const uniqueSvgs = new Set(svgs);
  assert.equal(uniqueSvgs.size, 19, "Every badge must have a unique SVG design");
  assert.ok(catalog.some((b) => b.id === "streak-3" && b.title === "Getting Started"));
  assert.ok(catalog.some((b) => b.id === "streak-22" && b.title === "Habit Builder"));
  assert.ok(catalog.some((b) => b.id === "streak-365" && b.title === "Year Master"));
  assert.ok(catalog.some((b) => b.id === "special-comeback" && b.title === "Comeback Hero"));
  assert.ok(catalog.some((b) => b.id === "special-personal-best" && b.title === "Personal Best"));
});

test("Streak system deduplicates same-day entries, ignores future/invalid dates, and keeps earned badges after break", () => {
  const ctx = loadGamification();
  const entries = [
    // Old 7-day run (Dec 1-7) — all 5 prayers Jamaat -> unlocks 3d, 7d, Perfect Day, Perfect Week
    ...makeDateRange("2026-12-07", 7).map((d) => makeEntry(d)),
    // Duplicate entries on 2026-12-07 must NOT count as 2 days
    makeEntry("2026-12-07", { quran: true, lecture: true, updatedAt: "2026-12-07T22:00:00Z" }),
    // Future date and invalid calendar date MUST be ignored
    makeEntry("2026-12-30"),
    makeEntry("2026-02-31"),
    // Incomplete prayer day on Dec 24 (Fajr Qaza) breaks/doesn't qualify
    makeEntry("2026-12-24", { fajr: "Qaza" })
  ];

  const state = ctx.computeGamificationState(entries, "2026-12-24");
  assert.equal(state.currentStreak, 0, "Old run ended >1 day ago and Dec 24 had Qaza so current streak is 0");
  assert.equal(state.longestStreak, 7);
  assert.equal(state.totalQualifyingDays, 7, "Duplicates, future, invalid, and Qaza dates must not inflate count");
  assert.equal(state.qazaPrayersCount, 1, "Qaza must be tracked separately");
  assert.equal(state.qazaDaysCount, 1);

  const byId = Object.fromEntries(state.badges.map((b) => [b.id, b]));
  assert.equal(byId["streak-3"].earned, true, "Earned badge stays unlocked after break");
  assert.equal(byId["streak-7"].earned, true, "Earned badge stays unlocked after break");
  assert.equal(byId["special-perfect-week"].earned, true);
  assert.equal(byId["special-personal-best"].earned, false, "First run cannot unlock Personal Best");
  assert.equal(state.nextMilestone.days, 3);
});

test("Comeback Hero and Personal Best unlock when rebuilding a longer streak after a break", () => {
  const ctx = loadGamification();
  const entries = [
    // Run 1: 4 days (Nov 1-4)
    ...makeDateRange("2026-11-04", 4).map((d) => makeEntry(d)),
    // Break on Nov 5-9
    // Run 2: 8 days ending yesterday (Dec 16-23) -> stays alive on Dec 24!
    ...makeDateRange("2026-12-23", 8).map((d) => makeEntry(d))
  ];
  const state = ctx.computeGamificationState(entries, "2026-12-24");
  assert.equal(state.currentStreak, 8, "Streak ending yesterday remains active until today ends");
  assert.equal(state.longestStreak, 8);
  assert.equal(state.nextMilestone.days, 12);

  const byId = Object.fromEntries(state.badges.map((b) => [b.id, b]));
  assert.equal(byId["special-comeback"].earned, true);
  assert.equal(byId["special-comeback"].earnedDate, "2026-12-22");
  assert.equal(byId["special-personal-best"].earned, true);
  assert.equal(byId["special-personal-best"].earnedDate, "2026-12-20");
});

test("Duplicate entry with latest incomplete prayer update disqualifies that date (anti-farming)", () => {
  const ctx = loadGamification();
  const entries = [
    makeEntry("2026-12-23", { fajr: "Jamaat", updatedAt: "2026-12-23T10:00:00Z" }),
    makeEntry("2026-12-23", { fajr: "Not prayed", updatedAt: "2026-12-23T20:00:00Z" })
  ];
  const state = ctx.computeGamificationState(entries, "2026-12-24");
  assert.equal(state.totalQualifyingDays, 0);
  assert.equal(state.currentStreak, 0);
  assert.equal(state.missedPrayersCount, 1);
});

test("Special mastery badges unlock at 30 Quran, 30 Lecture, 14 Fajr, and >=90% monthly prayer consistency", () => {
  const ctx = loadGamification();
  const novDays = makeDateRange("2026-11-30", 30);
  // 28 on-time days (Alone counts as on-time!) + 2 Qaza days = 28/30 = 93.3% >= 90%
  const entries = novDays.map((d, idx) =>
    makeEntry(d, { quran: true, lecture: true, fajr: idx < 28 ? "Alone" : "Qaza" })
  );
  const state = ctx.computeGamificationState(entries, "2026-12-24");
  const byId = Object.fromEntries(state.badges.map((b) => [b.id, b]));
  assert.equal(byId["special-quran-30"].earned, true);
  assert.equal(byId["special-learning-30"].earned, true);
  assert.equal(byId["special-early-riser"].earned, true);
  assert.equal(byId["special-consistency-king"].earned, true);
  assert.equal(state.qazaPrayersCount, 2);
  assert.equal(state.qazaDaysCount, 2);
  assert.equal(state.longestStreak, 28);
  assert.equal(byId["streak-22"].earned, true);
  assert.equal(byId["streak-30"].earned, false);
});

test("All 11 prayer streak milestones (3..365) unlock accurately across month, year, and leap-year boundaries", () => {
  const ctx = loadGamification();
  const days365 = makeDateRange("2024-12-31", 365); // Includes Feb 29, 2024 leap day!
  const entries = days365.map((d, i) => makeEntry(d, {
    quran: false,
    lecture: false,
    fajr: i % 2 === 0 ? "Jamaat" : "Alone"
  }));
  const state = ctx.computeGamificationState(entries, "2024-12-31");
  assert.equal(state.currentStreak, 365, "Task flags must not block prayer streak when all 5 prayers are on time");
  assert.equal(state.longestStreak, 365);
  assert.equal(state.earnedPrayerCount, 11);
  assert.equal(state.nextMilestone, null);
  assert.equal(state.nextProgressPct, 100);

  const byId = Object.fromEntries(state.badges.map((b) => [b.id, b]));
  for (const m of [3, 7, 12, 22, 30, 40, 60, 90, 100, 180, 365]) {
    assert.equal(byId[`streak-${m}`].earned, true, `Milestone ${m} must be unlocked`);
    assert.equal(byId[`streak-${m}`].earnedDate, days365[m - 1], `Milestone ${m} earnedDate must be exact`);
  }
});

test("Streaks and Achievements tabs include public leaderboards with isSelf row highlight", () => {
  assert.ok(html.includes('id="streakLeaderboardArea"'), "Streaks tab must include public streak leaderboard");
  assert.ok(html.includes('id="achievementLeaderboardArea"'), "Achievements tab must include top badge earners leaderboard");
  assert.ok(html.includes("function renderStreakLeaderboard("));
  assert.ok(html.includes("function renderAchievementLeaderboard("));
  assert.ok(html.includes("lb-row-self"));
  assert.ok(html.includes("lb-self-pill"));
  assert.ok(html.includes("sendAuthIfAvailable:true"));
});

test("Prayer qualification rules: 5 Jamaat, 3 Jamaat + 2 Alone, 5 Alone qualify; any Qaza, missed, or blank does not", () => {
  const ctx = loadGamification();
  const makeDay = (date, statuses) => ({
    entryId: `DE-${date}`,
    date,
    tasks: [],
    prayers: statuses.map((status) => ({ status, reason: status === "Jamaat" ? "" : "note" }))
  });

  // 3 qualifying days in a row (5 Jamaat, 3 Jamaat + 2 Alone, 5 Alone)
  const qualifyingRun = [
    makeDay("2026-12-20", ["Jamaat", "Jamaat", "Jamaat", "Jamaat", "Jamaat"]),
    makeDay("2026-12-21", ["Jamaat", "Alone", "Jamaat", "Alone", "Jamaat"]),
    makeDay("2026-12-22", ["Alone", "Alone", "Alone", "Alone", "Alone"])
  ];
  const qState = ctx.computeGamificationState(qualifyingRun, "2026-12-22");
  assert.equal(qState.currentStreak, 3);
  assert.equal(qState.longestStreak, 3);
  assert.equal(qState.totalQualifyingDays, 3);
  assert.equal(qState.jamaatCount, 8);
  assert.equal(qState.aloneCount, 7);
  assert.equal(qState.qazaPrayersCount, 0);
  assert.equal(qState.badges.find((b) => b.id === "streak-3").earned, true);

  // Each non-qualifying prayer case individually fails to extend the streak
  const nonQualifyingCases = [
    ["4 Jamaat + 1 Qaza", ["Jamaat", "Jamaat", "Qaza", "Jamaat", "Jamaat"], { qaza: 1, missed: 0 }],
    ["5 Qaza", ["Qaza", "Qaza", "Qaza", "Qaza", "Qaza"], { qaza: 5, missed: 0 }],
    ["4 Alone + 1 Not prayed", ["Alone", "Alone", "Alone", "Alone", "Not prayed"], { qaza: 0, missed: 1 }],
    ["4 Jamaat + 1 blank", ["Jamaat", "Jamaat", "Jamaat", "", "Jamaat"], { qaza: 0, missed: 1 }]
  ];
  for (const [label, statuses, expected] of nonQualifyingCases) {
    const st = ctx.computeGamificationState([
      ...qualifyingRun,
      makeDay("2026-12-23", statuses)
    ], "2026-12-23");
    assert.equal(st.currentStreak, 3, `${label} must NOT extend the streak beyond 3`);
    assert.equal(st.totalQualifyingDays, 3, `${label} must NOT count as a qualifying day`);
    assert.equal(st.qazaPrayersCount, expected.qaza, `${label} qaza count mismatch`);
    assert.equal(st.missedPrayersCount, expected.missed, `${label} missed count mismatch`);
  }

  // A Qaza day between two qualifying runs breaks consecutive count
  const broken = ctx.computeGamificationState([
    ...qualifyingRun,
    makeDay("2026-12-23", ["Jamaat", "Jamaat", "Qaza", "Jamaat", "Jamaat"]),
    makeDay("2026-12-24", ["Jamaat", "Jamaat", "Jamaat", "Jamaat", "Jamaat"])
  ], "2026-12-24");
  assert.equal(broken.currentStreak, 1, "Qaza day must break consecutive streak");
  assert.equal(broken.longestStreak, 3);
  assert.equal(broken.qazaPrayersCount, 1);
  assert.equal(broken.qazaDaysCount, 1);
  assert.equal(broken.badges.find((b) => b.id === "streak-3").earned, true, "Previously earned 3-day badge stays unlocked");
});

test("renderStreakLeaderboard and renderAchievementLeaderboard render avatars, stats, self-highlight, and safe themes", () => {
  const script = extractInlineScript(html);
  const extractFn = (name) => {
    const start = script.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `function ${name} not found`);
    let depth = 0;
    let began = false;
    for (let i = start; i < script.length; i++) {
      if (script[i] === "{") { depth++; began = true; }
      else if (script[i] === "}") {
        depth--;
        if (began && depth === 0) return script.slice(start, i + 1);
      }
    }
    throw new Error(`Unclosed function ${name}`);
  };
  const extractConst = (name) => {
    const start = script.indexOf(`const ${name}=`);
    assert.ok(start >= 0, `const ${name} not found`);
    const open = script.indexOf("[", start);
    let depth = 0;
    for (let i = open; i < script.length; i++) {
      if (script[i] === "[") depth++;
      else if (script[i] === "]") {
        depth--;
        if (depth === 0) return script.slice(start, i + 1) + ";";
      }
    }
    throw new Error(`Unclosed const ${name}`);
  };

  const els = new Map([
    ["streakLeaderboardArea", { innerHTML: "", querySelectorAll: () => [] }],
    ["achievementLeaderboardArea", { innerHTML: "", querySelectorAll: () => [] }]
  ]);
  const ctx = vm.createContext({
    $: (id) => els.get(id) || null,
    URL,
    streakLeaderboardRows: [
      { rank: 1, Full_Name: "Umar Farooq", Photo_URL: "https://lh3.googleusercontent.com/u.png", currentStreak: 30, longestStreak: 45, prayerBadgeCount: 5, isSelf: false },
      { rank: 2, Full_Name: "Zaid Ahmed", Photo_URL: "", currentStreak: 12, longestStreak: 22, prayerBadgeCount: 3, isSelf: true }
    ],
    achievementLeaderboardRows: [
      { rank: 1, Full_Name: "Umar Farooq", Photo_URL: "https://lh3.googleusercontent.com/u.png", currentStreak: 30, longestStreak: 45, prayerBadgeCount: 5, totalBadges: 7, earnedBadgeIds: ["streak-3", "streak-7", "streak-30"], isSelf: false },
      { rank: 2, Full_Name: "Zaid Ahmed", Photo_URL: "javascript:alert(1)", currentStreak: 12, longestStreak: 22, prayerBadgeCount: 3, totalBadges: 4, earnedBadgeIds: ["streak-3"], isSelf: true }
    ]
  });
  vm.runInContext([
    extractConst("STREAK_MILESTONES"),
    extractConst("SPECIAL_BADGES"),
    extractConst("BADGE_CATALOG"),
    extractFn("esc"),
    extractFn("getSafeLeaderboardPhotoUrl"),
    extractFn("getSafeLeaderboardDisplayName"),
    extractFn("getLeaderboardInitials"),
    extractFn("renderLeaderboardAvatarHtml"),
    extractFn("bindLeaderboardAvatarFallbacks"),
    extractFn("getBadgeSvg"),
    extractFn("renderStreakLeaderboard"),
    extractFn("renderAchievementLeaderboard")
  ].join("\n"), ctx);

  ctx.renderStreakLeaderboard();
  const sHtml = els.get("streakLeaderboardArea").innerHTML;
  assert.match(sHtml, /https:\/\/lh3\.googleusercontent\.com\/u\.png/);
  assert.match(sHtml, /Zaid Ahmed/);
  assert.match(sHtml, />ZA</, "Missing photo must show initials fallback");
  assert.match(sHtml, /30 days/);
  assert.match(sHtml, /45 days/);
  assert.equal((sHtml.match(/lb-row-self/g) || []).length, 1, "Exactly one row highlighted as self");
  assert.equal((sHtml.match(/lb-self-pill/g) || []).length, 1, "Exactly one You pill rendered");
  assert.doesNotMatch(sHtml, /undefined|NaN|null|javascript:/i);

  ctx.renderAchievementLeaderboard();
  const aHtml = els.get("achievementLeaderboardArea").innerHTML;
  assert.match(aHtml, /5 \/ 11/);
  assert.match(aHtml, /7 \/ 19/);
  assert.match(aHtml, /lb-badge-chip-mini/);
  assert.equal((aHtml.match(/lb-row-self/g) || []).length, 1);
  assert.equal((aHtml.match(/lb-self-pill/g) || []).length, 1);
  assert.doesNotMatch(aHtml, /undefined|NaN|null|javascript:/i);

  // Theme & responsive CSS checks for new elements
  assert.match(html, /\.lb-row-self td\{background:rgba\(216,168,62,\.14\)!important\}/);
  assert.match(html, /body:not\(\.cream-theme\) \.lb-row-self td\{background:#3c4043!important\}/);
  assert.match(html, /body:not\(\.cream-theme\) \.lb-self-pill\{background:#ffffff;color:#202124;border-color:#ffffff\}/);
  assert.match(html, /body:not\(\.cream-theme\) \.qaza-pill-note\{background:#292a2d;border-color:#55565a;color:#d1d5db\}/);
  assert.match(html, /@media\(max-width:720px\)\{\.streak-hero\{grid-template-columns:1fr\}\.streak-stats-grid\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)\}\}/);
  assert.match(html, /class="table-wrap"><table class="stats-table leaderboard-table"><thead><tr><th>Rank<\/th><th class="lb-col-participant">Participant<\/th><th>Current Streak<\/th>/);
  assert.match(html, /class="table-wrap"><table class="stats-table leaderboard-table"><thead><tr><th>Rank<\/th><th class="lb-col-participant">Participant<\/th><th>Prayer Badges<\/th>/);
});

test("Empty records produce clean zero state without NaN or errors", () => {
  const ctx = loadGamification();
  const state = ctx.computeGamificationState([], "2026-12-24");
  assert.equal(state.currentStreak, 0);
  assert.equal(state.longestStreak, 0);
  assert.equal(state.totalQualifyingDays, 0);
  assert.equal(state.monthConsistency, 0);
  assert.equal(state.earnedCount, 0);
  assert.equal(state.nextMilestone.days, 3);
  assert.equal(state.nextProgressPct, 0);
});

test("Gamification dark theme respects #202124/#303134/#292A2D/#FFFFFF/#D1D5DB/#55565A rules", () => {
  const darkGamificationRules = html.split(/\r?\n/).filter((l) =>
    l.includes("body:not(.cream-theme)") && /lb-|streak-|badge-|ach-/.test(l)
  );
  assert.ok(darkGamificationRules.length >= 10);
  for (const line of darkGamificationRules) {
    assert.ok(!/(?:background|border(?:-color)?)\s*:[^;}]*#d1d5db/i.test(line), `Must not use #d1d5db as bg/border: ${line}`);
    assert.ok(!/(?:^|[;{]\s*)color\s*:[^;}]*#55565a/i.test(line), `Must not use #55565a as text: ${line}`);
  }
});

test("Rankings podium, earned date display, motivation, and responsive breakpoints exist", () => {
  assert.ok(html.includes('class="lb-podium"'), "Rankings must render a Top 3 podium");
  assert.ok(html.includes("function getPodiumCrestSvg("), "Top 3 podium must use custom SVG crests");
  assert.ok(html.includes("badge-earned-date"), "Earned badge cards must show unlock date");
  assert.ok(html.includes("getStreakMotivation("), "Streaks view must show motivational messages");
  assert.ok(html.includes('renderNextMilestoneBox(g,"ach-progress-card")'), "Achievements tab must show next milestone progress");
  assert.match(html, /@media\(min-width:1024px\)\{\.badge-grid\{grid-template-columns:repeat\(auto-fill,minmax\(168px,1fr\)\)\}\}/);
  assert.match(html, /@media\(min-width:460px\) and \(max-width:1023px\)\{\.badge-grid\{grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
  assert.match(html, /@media\(max-width:459px\)\{[\s\S]{0,300}\.badge-grid\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
});
