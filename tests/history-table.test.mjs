import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const root = path.resolve(import.meta.dirname, "..");
const html = fs.readFileSync(path.join(root, "www/index.html"), "utf8");

function extractInlineScript(source) {
  const matches = [...source.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi)];
  const inline = matches.find((m) => !/\bsrc=/.test(m[0].split(">")[0]) && m[1].includes("function renderMyHistory"));
  assert.ok(inline, "Inline app script with renderMyHistory must exist");
  return inline[1];
}

function makeFakeElement(id = "") {
  const el = {
    id,
    hidden: false,
    textContent: "",
    innerHTML: "",
    value: "",
    className: "",
    dataset: {},
    style: {},
    attributes: {},
    classList: {
      toggle() {},
      add() {},
      remove() {},
      contains() { return false; }
    },
    setAttribute(k, v) { this.attributes[k] = String(v); },
    removeAttribute(k) { delete this.attributes[k]; },
    addEventListener() {},
    querySelectorAll() { return []; },
    querySelector() { return null; },
    showModal() { this.open = true; },
    close() { this.open = false; },
    focus() {}
  };
  return el;
}

function loadHistoryHelpers() {
  const script = extractInlineScript(html);
  const startFn = (name) => {
    const idx = script.indexOf(`function ${name}(`);
    assert.ok(idx >= 0, `Function ${name} not found`);
    let depth = 0;
    let began = false;
    for (let i = idx; i < script.length; i++) {
      if (script[i] === "{") { depth++; began = true; }
      else if (script[i] === "}") {
        depth--;
        if (began && depth === 0) return script.slice(idx, i + 1);
      }
    }
    throw new Error(`Unclosed function ${name}`);
  };

  const els = new Map();
  const getEl = (id) => {
    if (!els.has(id)) els.set(id, makeFakeElement(id));
    return els.get(id);
  };

  const ctx = vm.createContext({
    PR: ["Fajr", "Zuhr", "Asr", "Maghrib", "Isha"],
    LBL: { j: "With Jamaat", a: "Alone", q: "Qaza", n: "Not prayed" },
    authUser: { uid: "u1" },
    myEntries: [],
    $: getEl,
    console
  });

  const code = [
    startFn("esc"),
    startFn("ymd"),
    startFn("compactDuration"),
    startFn("normalizeStatusKey"),
    startFn("extractTime24"),
    startFn("time12"),
    startFn("formatHistoryDate"),
    startFn("renderTaskCell"),
    startFn("renderPrayerCell"),
    startFn("renderTextPreviewCell"),
    startFn("openHistoryTextDialog"),
    startFn("renderMyHistory"),
    startFn("buildPdfHistoryHtml")
  ].join("\n");

  vm.runInContext(code, ctx);
  return { ctx, getEl };
}

test("My Diary History uses a spreadsheet HTML table with all 15 required columns in order", () => {
  const { ctx, getEl } = loadHistoryHelpers();
  ctx.myEntries = [
    {
      entryId: "DE-1",
      date: "2026-12-24",
      day: 12,
      tasks: [
        { id: "quran", title: "Read Quran", completed: true },
        { id: "lecture", title: "Listen to a lecture", completed: false }
      ],
      screenTimeMinutes: 135,
      wakeTime: "Sat Dec 30 1899 06:53:00 GMT+0530 (India Standard Time)",
      sleepTime: "1899-12-30T23:15:00.000Z",
      prayers: [
        { status: "Jamaat", reason: "" },
        { status: "Alone", reason: "Office meeting ran late beyond congregation time and I could not leave." },
        { status: "Qaza", reason: "Travel" },
        { status: "Not prayed", reason: "Unwell" },
        { status: "", reason: "" }
      ],
      activities: "Line one of a very long daily activities description that should trigger the full view option.",
      notes: "Short note"
    }
  ];

  ctx.renderMyHistory();
  const out = getEl("historyContent").innerHTML;

  assert.ok(out.includes('<table class="history-sheet-table">'), "Must render spreadsheet HTML table");
  assert.ok(!out.includes("daily-record-card"), "Must NOT render separate diary cards");

  const headers = [...out.matchAll(/<th[^>]*>([^<]+)<\/th>/g)]
    .map((m) => m[1])
    .slice(0, 15);
  assert.deepEqual(headers, [
    "Date",
    "Day",
    "Quran",
    "Lecture",
    "Screen Time",
    "Wake-up",
    "Bedtime",
    "Fajr",
    "Zuhr",
    "Asr",
    "Maghrib",
    "Isha",
    "Activities",
    "Note",
    "Actions"
  ]);

  assert.ok(out.includes("06:53 AM"), "Legacy Dec 30 1899 wake time must format as 06:53 AM");
  assert.ok(out.includes("11:15 PM"), "ISO 1899 sleep time must format as 11:15 PM");
  assert.ok(!out.includes("1899"), "Rendered table must never show 1899");
  assert.ok(out.includes('data-edit-entry="DE-1"'), "Edit button must preserve entryId");
  assert.ok(out.includes('data-delete-entry="DE-1"'), "Delete button must preserve entryId");
  assert.ok(out.includes("View full"), "Long Activities text must include View full button");
  assert.ok(out.includes('data-view-field="prayer-1"'), "Long prayer reason must include View button");
});

test("time12 and extractTime24 strip Dec 30 1899 and handle empty values gracefully", () => {
  const { ctx } = loadHistoryHelpers();
  assert.equal(ctx.time12("Sat Dec 30 1899 06:53:00 GMT+0530 (India Standard Time)"), "06:53 AM");
  assert.equal(ctx.time12("1899-12-30T00:05:00.000Z"), "12:05 AM");
  assert.equal(ctx.time12("18:30"), "06:30 PM");
  assert.equal(ctx.time12("6:05 pm"), "06:05 PM");
  assert.equal(ctx.time12("Dec 30 1899"), "");
  assert.equal(ctx.time12(""), "");
  assert.equal(ctx.extractTime24("Sat Dec 30 1899 06:53:00 GMT+0530"), "06:53");
  assert.equal(ctx.formatHistoryDate("2026-12-24T00:00:00.000Z"), "2026-12-24");
  assert.equal(ctx.formatHistoryDate("Sat Dec 30 1899"), "");
});

test("renderMyHistory handles empty fields without undefined, null, or NaN", () => {
  const { ctx, getEl } = loadHistoryHelpers();
  ctx.myEntries = [
    {
      entryId: "DE-EMPTY",
      date: "",
      day: "",
      tasks: [],
      screenTimeMinutes: "",
      wakeTime: "",
      sleepTime: "",
      prayers: [],
      activities: "",
      notes: ""
    }
  ];
  ctx.renderMyHistory();
  const out = getEl("historyContent").innerHTML;
  assert.ok(!/undefined|null|NaN|1899/.test(out), "Output must not leak undefined/null/NaN/1899");
  assert.ok(out.includes('class="sheet-empty"'), "Blank cells must render graceful empty dash");
  assert.ok(out.includes('data-edit-entry="DE-EMPTY"'));
  assert.ok(out.includes('data-delete-entry="DE-EMPTY"'));
});

test("History table CSS defines sticky header, scrolling viewport, and visible grid borders in both themes", () => {
  assert.match(html, /\.history-sheet-wrap\{[^}]*max-height:min\(65vh,560px\)[^}]*overflow-x:auto[^}]*overflow-y:auto/);
  assert.match(html, /\.history-sheet-wrap\{[^}]*-webkit-overflow-scrolling:touch[^}]*touch-action:pan-x pan-y/);
  assert.match(html, /body:not\(\.cream-theme\) \.history-sheet-wrap,body:not\(\.cream-theme\) \.summary-grid-wrap\{[^}]*border:1\.5px solid #55565a/);
  assert.match(html, /\.history-sheet-table\{[^}]*border-collapse:separate;border-spacing:0/);
  assert.match(html, /\.history-sheet-table thead th\{[^}]*position:sticky;top:0/);
  assert.match(html, /body:not\(\.cream-theme\) \.history-sheet-table thead th[^{]*\{[^}]*border-right:1px solid #55565a;border-bottom:2px solid #55565a/);
  assert.match(html, /body:not\(\.cream-theme\) \.history-sheet-table tbody td[^{]*\{[^}]*border-right:1px solid #55565a;border-bottom:1px solid #55565a/);
  assert.match(html, /body\.cream-theme \.history-sheet-table thead th\{[^}]*border-bottom:2px solid #8a9b92/);
  assert.match(html, /body\.cream-theme \.history-sheet-table tbody td\{[^}]*border-right-color:#d4dcd7;border-bottom-color:#d4dcd7/);
  assert.ok(html.includes('id="historyTextDialog"'), "Full text viewer dialog must exist");
});

test("Dark theme uses Soft Dark + White + Grey palette and preserves original cream theme", () => {
  assert.match(html, /body:not\(\.cream-theme\)\{[^}]*background:#202124;color:#ffffff/);
  assert.match(html, /body:not\(\.cream-theme\) \.card,body:not\(\.cream-theme\) \.dashboard-shell\{[^}]*background:#303134;color:#ffffff;border-color:#55565a/);
  assert.match(html, /body:not\(\.cream-theme\) \.dashboard-panel[^{]*\{[^}]*background:#292a2d;color:#ffffff;border-color:#55565a/);
  assert.match(html, /body:not\(\.cream-theme\) button\.p,body:not\(\.cream-theme\) button\.s[^{]*\{background:#ffffff;color:#202124/);
  assert.match(html, /body:not\(\.cream-theme\) button\.g[^{]*\{background:#292a2d;color:#ffffff;border:1px solid #ffffff/);
  assert.match(html, /body:not\(\.cream-theme\) \.nav-item\.tab-active[^{]*\{background:#ffffff!important;color:#202124!important/);
  assert.doesNotMatch(html, /body:not\(\.cream-theme\) \.google-signin-button \.google-icon path\{fill:#ffffff\}/);
  assert.match(html, /body\.cream-theme\{color-scheme:light;background:#f5f7f5;color:#18362c\}/);
});

test("White theme overrides dashboard-panel, action buttons, and summary table with no unwanted green background", () => {
  assert.match(html, /body\.cream-theme \.rank-panel,body\.cream-theme \.dashboard-panel,body\.cream-theme \.chart-card[^{]*\{[^}]*background:#fff/);
  assert.match(html, /body\.cream-theme \.dashboard-panel h3,body\.cream-theme \.chart-card h3,body\.cream-theme \.history-sheet-head h3\{color:#12443a\}/);
  assert.match(html, /body\.cream-theme \.dashboard-shell \.dash-actions \.g\{background:#f5f7f5/);
  assert.match(html, /body\.cream-theme \.sheet-row-actions button\.g\{background:#fff/);
  assert.match(html, /body\.cream-theme \.summary-grid-table tbody td\{background:#fff/);
});

test("PDF export builds a 14-column Saved Diary Records table respecting selected period filters", () => {
  const { ctx } = loadHistoryHelpers();
  const sample = [
    {
      entryId: "DE-NEW",
      date: "2026-12-24",
      day: 10,
      tasks: [
        { id: "quran", title: "Read Quran", completed: true },
        { id: "lecture", title: "Listen to a lecture", completed: true }
      ],
      screenTimeMinutes: 90,
      wakeTime: "Sat Dec 30 1899 05:45:00 GMT+0530",
      sleepTime: "1899-12-30T22:30:00.000Z",
      prayers: [
        { status: "Jamaat", reason: "" },
        { status: "Jamaat", reason: "" },
        { status: "Alone", reason: "Travel" },
        { status: "Jamaat", reason: "" },
        { status: "Qaza", reason: "Slept late" }
      ],
      activities: "Included activity",
      notes: "Included note"
    },
    {
      entryId: "DE-OLD",
      date: "2026-11-01",
      day: 1,
      tasks: [],
      screenTimeMinutes: 120,
      wakeTime: "07:00",
      sleepTime: "23:00",
      prayers: [],
      activities: "SHOULD_BE_EXCLUDED_BY_7_DAY_FILTER",
      notes: ""
    }
  ];

  const pdf7 = ctx.buildPdfHistoryHtml(sample, 7, "Test User", "2026-12-24");
  const headers = [...pdf7.matchAll(/<th>([^<]+)<\/th>/g)].map((m) => m[1]);
  assert.deepEqual(headers, [
    "Date", "Day", "Quran", "Lecture", "Screen Time", "Wake-up", "Bedtime",
    "Fajr", "Zuhr", "Asr", "Maghrib", "Isha", "Activities", "Note"
  ]);
  assert.ok(pdf7.includes("2026-12-24"));
  assert.ok(pdf7.includes("05:45 AM"));
  assert.ok(pdf7.includes("10:30 PM"));
  assert.ok(!pdf7.includes("1899"));
  assert.ok(pdf7.includes("Included activity"));
  assert.ok(!pdf7.includes("SHOULD_BE_EXCLUDED_BY_7_DAY_FILTER"));
  assert.ok(!pdf7.includes("No diary entry saved"), "Should include only matching saved records");
  assert.ok(pdf7.includes("Records: <strong>1</strong>"));

  const pdfEmpty = ctx.buildPdfHistoryHtml([sample[1]], 7, "Test User", "2026-12-24");
  assert.ok(pdfEmpty.includes("No saved diary records match the selected period"));
  assert.match(html, /@page\{size:A4 landscape;margin:7mm\}/);
  assert.match(html, /\.pdf-history-table th,\.pdf-history-table td\{[^}]*border:0\.75pt solid #666/);
  assert.match(html, /\.pdf-history-table\{[^}]*border:1\.5px solid #222/);
  assert.match(html, /\.pdf-history-table thead\{display:table-header-group\}/);
});
