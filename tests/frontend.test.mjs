import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

test("www/config.js routes production web and Android to Cloudflare Worker and keeps /api for local dev", () => {
  const code = read("www/config.js");
  const workerUrl = "https://daily-diary-api.zaheerkhanzaheer015.workers.dev/";
  assert.doesNotMatch(code, /script\.google\.com|AKfycb|PROXY_SECRET/i);

  const prodWebWin = { location: { origin: "https://dailydairyapp.netlify.app" } };
  vm.runInNewContext(code, { window: prodWebWin });
  assert.equal(prodWebWin.DAILY_DIARY_API_URL, workerUrl);

  const bareWebWin = {};
  vm.runInNewContext(code, { window: bareWebWin });
  assert.equal(bareWebWin.DAILY_DIARY_API_URL, workerUrl);

  const androidWin = {
    location: { origin: "https://localhost" },
    Capacitor: { isNativePlatform: () => true }
  };
  vm.runInNewContext(code, { window: androidWin });
  assert.equal(androidWin.DAILY_DIARY_API_URL, workerUrl);

  for (const localOrigin of ["http://127.0.0.1:8000", "http://localhost:8000"]) {
    const localWin = { location: { origin: localOrigin } };
    vm.runInNewContext(code, { window: localWin });
    assert.equal(localWin.DAILY_DIARY_API_URL, "/api");
  }
});

test("www/firebase-auth.js exposes getIdToken(forceRefresh), rejects when signed out, and prevents duplicate init", async () => {
  const authCode = read("www/firebase-auth.js").replace(/\bimport\(/g, "__mockImport(");
  let initCalls = 0;
  let apps = [];
  let tokenArgs = [];
  let currentUser = null;

  const mockAppMod = {
    getApps: () => apps,
    getApp: () => apps[0],
    initializeApp: (c) => { initCalls++; const app = { options: c }; apps.push(app); return app; }
  };
  const mockAuthMod = {
    getAuth: () => ({ get currentUser() { return currentUser; } }),
    setPersistence: async () => {},
    browserLocalPersistence: {},
    onAuthStateChanged: (_auth, cb) => { setImmediate(() => cb(currentUser)); return () => {}; },
    getRedirectResult: async () => null,
    GoogleAuthProvider: class { setCustomParameters() {} },
    signInWithPopup: async () => { throw Object.assign(new Error("closed"), { code: "auth/popup-closed-by-user" }); },
    signInWithRedirect: async () => {},
    signInWithCredential: async () => ({}),
    signOut: async () => { currentUser = null; }
  };

  const ctx = {
    window: {
      DAILY_DIARY_FIREBASE_CONFIG: { apiKey: "k", authDomain: "d", projectId: "daily-diary-f5ca8", appId: "a" },
      DailyDiaryAuthUI: { showNotice() {}, setBusy() {}, setUser() {}, closeMenu() {} }
    },
    console: { error() {}, warn() {}, log() {} },
    setImmediate,
    __mockImport: async (url) => url.includes("firebase-app") ? mockAppMod : mockAuthMod
  };

  vm.runInNewContext(authCode, ctx);
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  assert.equal(initCalls, 1);
  assert.equal(typeof ctx.window.DailyDiaryAuth.getIdToken, "function");

  await assert.rejects(() => ctx.window.DailyDiaryAuth.getIdToken(), /sign in/i);

  currentUser = {
    uid: "uid-1",
    getIdToken: async (force) => { tokenArgs.push(force); return force ? "fresh-token" : "cached-token"; }
  };
  assert.equal(await ctx.window.DailyDiaryAuth.getIdToken(false), "cached-token");
  assert.equal(await ctx.window.DailyDiaryAuth.getIdToken(true), "fresh-token");
  assert.deepEqual(tokenArgs, [false, true]);
  assert.equal(initCalls, 1);
});

test("www/index.html removes direct Apps Script, no-cors, and JSONP calls and keeps valid DOM IDs", () => {
  const html = read("www/index.html");
  assert.doesNotMatch(html, /script\.google\.com|SCRIPT_URL|no-cors|fetchStatsJsonp|confirmSavedRecord/i);
  assert.doesNotMatch(html, /[\u0600-\u06ff]/u);

  // Preserved UI features
  assert.match(html, /id="themeToggle"/);
  assert.match(html, /@media\(max-width:768px\)/);
  assert.match(html, /@media\(max-width:560px\)/);
  assert.match(html, /@media\(max-width:380px\)/);
  assert.match(html, /id="mk"/);
  assert.match(html, /id="cv"/);
  assert.match(html, /id="appDownloadQr"/);
  assert.match(html, /src="\.\/config\.js"/);
  assert.match(html, /src="\.\/firebase-config\.js"/);
  assert.match(html, /src="\.\/firebase-auth\.js"/);

  // Inline JS parses and references only existing IDs
  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch, "inline script must exist");
  new vm.Script(scriptMatch[1], { filename: "www/index.html" });

  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const refs = [...new Set([...scriptMatch[1].matchAll(/\$\("([^"]+)"\)/g)].map((m) => m[1]))];
  const missing = refs.filter((id) => !ids.has(id));
  assert.deepEqual(missing, []);
});

test("www/index.html API client retries once on 401 with refreshed token and handles 403/404/409/502/network errors", async () => {
  const html = read("www/index.html");
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

  const fnSlice = script.slice(
    script.indexOf("function getApiUrl()"),
    script.indexOf("function render(){")
  );

  const tokenCalls = [];
  const fetchCalls = [];
  let responder = null;

  const ctx = {
    window: {
      DAILY_DIARY_API_URL: "/api",
      DailyDiaryAuth: {
        getIdToken: async (force) => { tokenCalls.push(force); return force ? "token-v2" : "token-v1"; }
      }
    },
    fetch: async (url, init) => {
      fetchCalls.push({ url, init });
      return responder(fetchCalls.length, url, init);
    }
  };
  vm.runInNewContext(fnSlice, ctx);

  // Retry once on 401
  responder = (n) => n === 1
    ? new Response(JSON.stringify({ ok: false, error: "Expired" }), { status: 401 })
    : new Response(JSON.stringify({ ok: true, data: { entries: [] } }), { status: 200 });

  const ok = await ctx.apiRequest("getEntries", {});
  assert.deepEqual(ok, { entries: [] });
  assert.deepEqual(tokenCalls, [false, true]);
  assert.equal(fetchCalls[0].init.headers.authorization, "Bearer token-v1");
  assert.equal(fetchCalls[1].init.headers.authorization, "Bearer token-v2");
  assert.equal(fetchCalls[0].init.mode, undefined, "must never set mode:no-cors");

  // Public leaderboard sends no Authorization header
  fetchCalls.length = 0;
  tokenCalls.length = 0;
  responder = () => new Response(JSON.stringify({ ok: true, data: { leaderboard: [] } }), { status: 200 });
  await ctx.apiRequest("getLeaderboard", { period: "today" }, { requireAuth: false });
  assert.equal(tokenCalls.length, 0);
  assert.equal(fetchCalls[0].init.headers.authorization, undefined);

  // Error status handling
  for (const [status, expected] of [
    [403, /permission/i],
    [404, /not found/i],
    [409, /already exists/i],
    [502, /unavailable/i]
  ]) {
    responder = () => new Response(JSON.stringify({ ok: false }), { status });
    await assert.rejects(() => ctx.apiRequest("saveEntry", { entry: {} }), expected);
  }

  // Network error
  ctx.fetch = async () => { throw new TypeError("Failed to fetch"); };
  await assert.rejects(() => ctx.apiRequest("getProfile", {}), /network error/i);
});

test("index.html wires pending-draft preservation, anonymized leaderboard, opt-in toggle, and admin-only tab", () => {
  const html = read("www/index.html");
  assert.match(html, /savePendingDraft\(\)/);
  assert.match(html, /consumePendingDraft\(\)/);
  assert.match(html, /dailyDiaryPendingDraft/);
  assert.match(html, /id="adminTab"[^>]*hidden/);
  assert.match(html, /serverProfile\.role==="admin"/);
  assert.match(html, /setLeaderboardOptIn/);
  assert.match(html, /deleteEntry/);
  assert.match(html, /getProfile/);
  assert.match(html, /getEntries/);
  assert.match(html, /getLeaderboard/);
  assert.match(html, /getAdminAnalytics/);
  assert.match(html, /item\.alias\|\|"Member"/);
});
