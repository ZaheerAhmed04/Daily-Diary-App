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
  assert.ok(html.includes("even if you opt out of the public leaderboard"));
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
    // Old 7-day run (Dec 1-7) — unlocks 3d, 7d, Perfect Day, Perfect Week
    ...makeDateRange("2026-12-07", 7).map((d) => makeEntry(d)),
    // Duplicate entries on 2026-12-07 must NOT count as 2 days
    makeEntry("2026-12-07", { quran: true, lecture: true, updatedAt: "2026-12-07T22:00:00Z" }),
    // Future date and invalid calendar date MUST be ignored
    makeEntry("2026-12-30"),
    makeEntry("2026-02-31"),
    // Incomplete day on Dec 24 breaks/doesn't qualify
    makeEntry("2026-12-24", { quran: true, lecture: false })
  ];

  const state = ctx.computeGamificationState(entries, "2026-12-24");
  assert.equal(state.currentStreak, 0, "Old run ended >1 day ago so current streak is 0");
  assert.equal(state.longestStreak, 7);
  assert.equal(state.totalQualifyingDays, 7, "Duplicates, future, and invalid dates must not inflate count");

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

test("Duplicate entry with latest incomplete update disqualifies that date (anti-farming)", () => {
  const ctx = loadGamification();
  const entries = [
    makeEntry("2026-12-23", { quran: true, lecture: true, updatedAt: "2026-12-23T10:00:00Z" }),
    makeEntry("2026-12-23", { quran: true, lecture: false, updatedAt: "2026-12-23T20:00:00Z" })
  ];
  const state = ctx.computeGamificationState(entries, "2026-12-24");
  assert.equal(state.totalQualifyingDays, 0);
  assert.equal(state.currentStreak, 0);
});

test("Special mastery badges unlock at 30 Quran, 30 Lecture, 14 Fajr, and >=90% monthly consistency", () => {
  const ctx = loadGamification();
  const novDays = makeDateRange("2026-11-30", 30); // 30/30 = 100% in November
  const entries = novDays.map((d, idx) =>
    makeEntry(d, { quran: true, lecture: true, fajr: idx < 14 ? "Alone" : "Qaza" })
  );
  const state = ctx.computeGamificationState(entries, "2026-12-24");
  const byId = Object.fromEntries(state.badges.map((b) => [b.id, b]));
  assert.equal(byId["special-quran-30"].earned, true);
  assert.equal(byId["special-learning-30"].earned, true);
  assert.equal(byId["special-early-riser"].earned, true);
  assert.equal(byId["special-consistency-king"].earned, true);
  assert.equal(byId["streak-30"].earned, true);
  assert.equal(byId["streak-40"].earned, false);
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
