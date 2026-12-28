import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

test("www/config.js routes production web, native Android, and local dev to Cloudflare Worker", () => {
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
    assert.equal(localWin.DAILY_DIARY_API_URL, workerUrl);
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

test("index.html wires pending-draft preservation, profile-photo leaderboard, opt-in toggle, and admin-only tab", () => {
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
  assert.match(html, /item\.Full_Name/);
  assert.match(html, /item\.Photo_URL/);
  assert.doesNotMatch(html, /item\.alias/);
});

test("renderLeaderboard renders circular profile photo, Full_Name, initials fallback, and error handler safely", () => {
  const html = read("www/index.html");
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

  const sliceStart = script.indexOf("function getPodiumCrestSvg(");
  const sliceEnd = script.indexOf("// --- Gamification:");
  assert.ok(sliceStart >= 0 && sliceEnd > sliceStart, "leaderboard helpers must exist");

  const elements = {
    statsState: { hidden: false, className: "", textContent: "" },
    rankingArea: {
      innerHTML: "",
      _imgs: [],
      querySelectorAll(sel) { return sel === ".lb-avatar-img" ? this._imgs : []; }
    }
  };

  const ctx = {
    URL,
    esc: (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])),
    $: (id) => elements[id],
    leaderboardRows: [
      {
        rank: 1,
        Full_Name: "Ayesha Khan",
        Photo_URL: "https://lh3.googleusercontent.com/ayesha.png",
        completedTasks: 5,
        completionPercent: 100,
        consistencyPercent: 90,
        productivityPoints: 98,
        rating: "Excellent"
      },
      {
        rank: 2,
        Full_Name: "Bilal Ahmed",
        Photo_URL: "",
        completedTasks: 4,
        completionPercent: 80,
        consistencyPercent: 80,
        productivityPoints: 80,
        rating: "Strong"
      },
      {
        rank: 3,
        Full_Name: "private@example.com",
        Photo_URL: "javascript:alert(1)",
        completedTasks: 3,
        completionPercent: 60,
        consistencyPercent: 60,
        productivityPoints: 60,
        rating: "Developing",
        uid: "fb-should-never-render",
        email: "private@example.com",
        phoneNumber: "+919999999999"
      }
    ]
  };

  vm.runInNewContext(script.slice(sliceStart, sliceEnd) + "\nrenderLeaderboard();", ctx);

  const output = elements.rankingArea.innerHTML;
  assert.equal(elements.statsState.hidden, true);
  assert.match(output, /src="https:\/\/lh3\.googleusercontent\.com\/ayesha\.png"/);
  assert.match(output, /referrerpolicy="no-referrer"/);
  assert.doesNotMatch(output, /\bonerror=/i, "must not use inline onerror handlers");
  assert.match(output, />Ayesha Khan</);
  assert.match(output, />AK</);
  assert.match(output, />Bilal Ahmed</);
  assert.match(output, />BA</);
  assert.doesNotMatch(output, /javascript:/i);
  assert.doesNotMatch(output, /private@example\.com/);
  assert.doesNotMatch(output, /fb-should-never-render/);
  assert.doesNotMatch(output, /\+919999999999/);

  // Verify safe error fallback hides broken image and reveals initials
  const fakeFallback = { hidden: true };
  const listeners = {};
  const fakeImg = {
    hidden: false,
    removed: false,
    complete: false,
    naturalWidth: 0,
    parentElement: { querySelector: (s) => (s === ".lb-avatar-fallback" ? fakeFallback : null) },
    removeAttribute(attr) { if (attr === "src") this.removed = true; },
    addEventListener(type, fn) { listeners[type] = fn; }
  };
  elements.rankingArea._imgs = [fakeImg];
  ctx.bindLeaderboardAvatarFallbacks(elements.rankingArea);
  assert.equal(typeof listeners.error, "function");
  listeners.error();
  assert.equal(fakeImg.hidden, true);
  assert.equal(fakeImg.removed, true);
  assert.equal(fakeFallback.hidden, false);

  // Verify safe URL helper blocks unsafe protocols/credentials
  assert.equal(ctx.getSafeLeaderboardPhotoUrl("http://example.com/a.png"), "");
  assert.equal(ctx.getSafeLeaderboardPhotoUrl("data:image/svg+xml,<svg/>"), "");
  assert.equal(ctx.getSafeLeaderboardPhotoUrl("https://user:pass@example.com/a.png"), "");
  assert.equal(ctx.getSafeLeaderboardPhotoUrl('https://example.com/a.png" onclick="x'), "");
  assert.equal(ctx.getSafeLeaderboardPhotoUrl("https://lh3.googleusercontent.com/ok.jpg"), "https://lh3.googleusercontent.com/ok.jpg");

  // Verify phone numbers are masked as Member
  assert.equal(ctx.getSafeLeaderboardDisplayName({ Full_Name: "+91 98765 43210" }), "Member");
  assert.equal(ctx.getSafeLeaderboardDisplayName({ Full_Name: "" }), "Member");
  assert.equal(ctx.getLeaderboardInitials("Muhammad Ali"), "MA");
  assert.equal(ctx.getLeaderboardInitials("Ayesha"), "A");
  assert.equal(ctx.getLeaderboardInitials(""), "M");
});

test("capacitor.config.json enables FirebaseAuthentication with skipNativeAuth and google.com provider", () => {
  const capConfig = JSON.parse(read("capacitor.config.json"));
  const fbAuth = capConfig.plugins && capConfig.plugins.FirebaseAuthentication;
  assert.ok(fbAuth, "plugins.FirebaseAuthentication must be configured");
  assert.equal(fbAuth.skipNativeAuth, true);
  assert.deepEqual(fbAuth.providers, ["google.com"]);
});

function createFirebaseAuthHarness({ nativeAndroid = false, nativePlugin = null, signInWithPopupImpl = null } = {}) {
  const authCode = read("www/firebase-auth.js").replace(/\bimport\(/g, "__mockImport(");
  const calls = {
    nativeSignIn: [],
    nativeSignOut: 0,
    jsSignOut: 0,
    credentialArgs: [],
    signInWithCredential: 0,
    popupCalls: 0,
    notices: []
  };
  const fakeAuth = { currentUser: null };
  let stateListener = null;

  class MockGoogleAuthProvider {
    setCustomParameters() {}
    static credential(idToken) {
      calls.credentialArgs.push(idToken);
      return { providerId: "google.com", idToken };
    }
  }

  const appMod = {
    getApps: () => [],
    getApp: () => ({}),
    initializeApp: () => ({ name: "default" })
  };
  const authMod = {
    getAuth: () => fakeAuth,
    setPersistence: async () => {},
    browserLocalPersistence: "LOCAL",
    onAuthStateChanged: (_auth, cb) => {
      stateListener = cb;
      cb(fakeAuth.currentUser);
    },
    getRedirectResult: async () => null,
    GoogleAuthProvider: MockGoogleAuthProvider,
    signInWithCredential: async (_auth, cred) => {
      calls.signInWithCredential++;
      fakeAuth.currentUser = {
        uid: "firebase-uid-123",
        displayName: "Test User",
        email: "test@example.com",
        emailVerified: true,
        photoURL: "",
        getIdToken: async () => "id-token-abc"
      };
      if (stateListener) stateListener(fakeAuth.currentUser);
      return { user: fakeAuth.currentUser, credential: cred };
    },
    signInWithPopup: async (_auth, provider) => {
      calls.popupCalls++;
      if (signInWithPopupImpl) return signInWithPopupImpl(provider);
      fakeAuth.currentUser = {
        uid: "web-uid-456",
        displayName: "Web User",
        email: "web@example.com",
        emailVerified: true,
        photoURL: "",
        getIdToken: async () => "web-id-token"
      };
      if (stateListener) stateListener(fakeAuth.currentUser);
      return { user: fakeAuth.currentUser };
    },
    signInWithRedirect: async () => {},
    signOut: async () => {
      calls.jsSignOut++;
      fakeAuth.currentUser = null;
      if (stateListener) stateListener(null);
    }
  };

  const win = {
    DAILY_DIARY_FIREBASE_CONFIG: {
      apiKey: "placeholder-not-a-real-key",
      authDomain: "daily-diary-f5ca8.firebaseapp.com",
      projectId: "daily-diary-f5ca8",
      appId: "1:000:web:test"
    },
    DailyDiaryAuthUI: {
      showNotice: (m) => calls.notices.push(m),
      setBusy: () => {},
      setUser: () => {},
      closeMenu: () => {}
    },
    Capacitor: nativeAndroid
      ? {
          isNativePlatform: () => true,
          getPlatform: () => "android",
          Plugins: nativePlugin ? { FirebaseAuthentication: nativePlugin } : {}
        }
      : undefined
  };

  const wrappedNative = nativePlugin
    ? {
        ...nativePlugin,
        signInWithGoogle: async (opts) => {
          calls.nativeSignIn.push(opts);
          return nativePlugin.signInWithGoogle(opts);
        },
        signOut: async () => {
          calls.nativeSignOut++;
          if (nativePlugin.signOut) return nativePlugin.signOut();
        }
      }
    : null;
  if (nativeAndroid && wrappedNative) {
    win.Capacitor.Plugins = { FirebaseAuthentication: wrappedNative };
  }

  vm.runInNewContext(authCode, {
    window: win,
    console: { warn() {}, error() {} },
    __mockImport: async (url) => (url.includes("firebase-app.js") ? appMod : authMod)
  });

  return { win, calls };
}

test("Native Android Google Sign-In passes skipNativeAuth: true, exchanges credential, and performs dual sign-out", async () => {
  const { win, calls } = createFirebaseAuthHarness({
    nativeAndroid: true,
    nativePlugin: {
      signInWithGoogle: async () => ({ credential: { idToken: "google-id-token-xyz" } }),
      signOut: async () => {}
    }
  });

  const profile = await win.DailyDiaryAuth.signInWithGoogle();
  assert.deepEqual(JSON.parse(JSON.stringify(calls.nativeSignIn)), [{ skipNativeAuth: true }]);
  assert.deepEqual(calls.credentialArgs, ["google-id-token-xyz"]);
  assert.equal(calls.signInWithCredential, 1);
  assert.equal(calls.popupCalls, 0);
  assert.equal(profile.uid, "firebase-uid-123");
  assert.equal(await win.DailyDiaryAuth.getIdToken(), "id-token-abc");

  await win.DailyDiaryAuth.signOut();
  assert.equal(calls.nativeSignOut, 1);
  assert.equal(calls.jsSignOut, 1);
  assert.equal(win.DailyDiaryAuth.getCurrentUser(), null);
});

test("Native Android handles cancellation, NoCredentialException, DEVELOPER_ERROR code 10, and missing plugin", async () => {
  const cases = [
    { err: { code: "12501", message: "User canceled" }, expected: /cancelled/i },
    { err: { message: "androidx.credentials.exceptions.GetCredentialCancellationException: aborted" }, expected: /cancelled/i },
    { err: { message: "NoCredentialException: No credentials available" }, expected: /No Google account was found/i },
    { err: { code: "10", message: "ApiException: 10" }, expected: /SHA-1 and google-services\.json/i },
    { err: { message: "DEVELOPER_ERROR" }, expected: /SHA-1 and google-services\.json/i }
  ];
  for (const c of cases) {
    const { win, calls } = createFirebaseAuthHarness({
      nativeAndroid: true,
      nativePlugin: {
        signInWithGoogle: async () => { throw c.err; },
        signOut: async () => {}
      }
    });
    const res = await win.DailyDiaryAuth.signInWithGoogle();
    assert.equal(res, null);
    assert.match(calls.notices.at(-1) || "", c.expected);
  }

  // Missing plugin fallback
  const missing = createFirebaseAuthHarness({ nativeAndroid: true, nativePlugin: null });
  const res = await missing.win.DailyDiaryAuth.signInWithGoogle();
  assert.equal(res, null);
  assert.match(missing.calls.notices.at(-1) || "", /Native Google Sign-In plugin is required/i);
});

test("Web Google Sign-In remains unchanged and uses signInWithPopup without native plugin", async () => {
  const { win, calls } = createFirebaseAuthHarness({ nativeAndroid: false });
  const profile = await win.DailyDiaryAuth.signInWithGoogle();
  assert.equal(calls.popupCalls, 1);
  assert.equal(calls.nativeSignIn.length, 0);
  assert.equal(calls.signInWithCredential, 0);
  assert.equal(profile.uid, "web-uid-456");
});

test("Google profile extraction reads providerData/native fallback and enforces HTTPS photoURL", async () => {
  const { win } = createFirebaseAuthHarness({
    nativeAndroid: true,
    nativePlugin: {
      signInWithGoogle: async () => ({
        credential: { idToken: "google-id-token-xyz" },
        user: { displayName: "Native Fallback Name", photoUrl: "https://lh3.googleusercontent.com/a/native=s96-c" }
      }),
      signOut: async () => {}
    }
  });

  // Override firebaseUser returned by signInWithCredential via direct profile check on providerData
  const profile = await win.DailyDiaryAuth.signInWithGoogle();
  assert.equal(profile.uid, "firebase-uid-123");
  assert.equal(profile.displayName, "Test User");
  assert.equal(profile.photoURL, "https://lh3.googleusercontent.com/a/native=s96-c");

  // Reject non-HTTPS photoURL and email-like displayName
  const authCode = read("www/firebase-auth.js").replace(/\bimport\(/g, "__mockImport(");
  const badAuthMod = {
    getAuth: () => ({ currentUser: null }),
    setPersistence: async () => {},
    browserLocalPersistence: "LOCAL",
    onAuthStateChanged: (_a, cb) => cb(null),
    getRedirectResult: async () => null,
    GoogleAuthProvider: class { setCustomParameters() {} },
    signInWithPopup: async () => ({
      user: {
        uid: "u-bad",
        displayName: "",
        email: "user@example.com",
        emailVerified: true,
        photoURL: "http://insecure.example.com/p.jpg",
        providerData: [{
          providerId: "google.com",
          displayName: "Provider Real Name",
          photoURL: "https://lh3.googleusercontent.com/a/provider=s96-c"
        }]
      }
    }),
    signInWithRedirect: async () => {},
    signInWithCredential: async () => ({}),
    signOut: async () => {}
  };
  const ctxWin = {
    DAILY_DIARY_FIREBASE_CONFIG: { apiKey: "k", authDomain: "d", projectId: "daily-diary-f5ca8", appId: "a" },
    DailyDiaryAuthUI: { showNotice() {}, setBusy() {}, setUser() {}, closeMenu() {} }
  };
  vm.runInNewContext(authCode, {
    window: ctxWin,
    console: { warn() {}, error() {} },
    __mockImport: async (url) => (url.includes("firebase-app.js")
      ? { getApps: () => [], getApp: () => ({}), initializeApp: () => ({}) }
      : badAuthMod)
  });
  const p2 = await ctxWin.DailyDiaryAuth.signInWithGoogle();
  assert.equal(p2.displayName, "Provider Real Name");
  assert.equal(p2.photoURL, "https://lh3.googleusercontent.com/a/provider=s96-c");
});

test("unified Google Sign-In UI matches across all auth gates and favicon assets exist with valid headers", () => {
  const html = read("www/index.html");

  // Favicon links use relative paths compatible with Netlify and Android WebView
  assert.match(html, /<link rel="icon" type="image\/x-icon" href="\.\/favicon\.ico">/);
  assert.match(html, /<link rel="icon" type="image\/png" sizes="32x32" href="\.\/favicon-32x32\.png">/);
  assert.match(html, /<link rel="icon" type="image\/png" sizes="16x16" href="\.\/favicon-16x16\.png">/);
  assert.match(html, /<link rel="apple-touch-icon" sizes="180x180" href="\.\/apple-touch-icon\.png">/);

  // Verify ICO magic bytes (00 00 01 00) and PNG magic bytes (89 50 4E 47)
  const icoBuf = fs.readFileSync(path.join(root, "www/favicon.ico"));
  assert.equal(icoBuf.readUInt16LE(0), 0);
  assert.equal(icoBuf.readUInt16LE(2), 1);
  assert.ok(icoBuf.readUInt16LE(4) >= 3, "favicon.ico must contain multiple icon sizes");

  for (const pngFile of ["www/favicon-16x16.png", "www/favicon-32x32.png", "www/apple-touch-icon.png", "www/assets/icon-512.png"]) {
    const buf = fs.readFileSync(path.join(root, pngFile));
    assert.deepEqual([...buf.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], `${pngFile} must be a valid PNG`);
  }

  // Verify Netlify MIME headers for favicons
  const headers = read("www/_headers");
  assert.match(headers, /\/favicon\.ico[\s\S]*image\/x-icon/);
  assert.match(headers, /\/favicon-32x32\.png[\s\S]*image\/png/);

  // Verify all 5 auth gate cards share identical unified design & wording
  const gateIds = [
    ["historyAuthGate", "historySignInBtn"],
    ["analyticsAuthGate", "analyticsSignInBtn"],
    ["streaksAuthGate", "streaksSignInBtn"],
    ["achievementsAuthGate", "achievementsSignInBtn"],
    ["profileAuthGate", "profileSignInBtn"]
  ];
  for (const [gateId, btnId] of gateIds) {
    const match = html.match(new RegExp(`<div id="${gateId}" class="dashboard-panel auth-gate-card">([\\s\\S]*?)<\\/div>`));
    assert.ok(match, `Missing ${gateId}`);
    const body = match[1];
    assert.match(body, /<h3>Sign in to view your diary history<\/h3>/);
    assert.match(body, /<p>Your entries are private and protected<br>by Google Sign-In\.<\/p>/);
    assert.match(body, new RegExp(`<button type="button" class="auth-gate-google-btn" id="${btnId}">`));
    assert.match(body, /class="auth-gate-g-icon"/);
    assert.match(body, /<span>Sign in with Google<\/span>/);
    assert.match(body, /class="auth-gate-arrow-icon"/);
  }

  // Confirm dark & light theme overrides and mobile breakpoint exist
  assert.match(html, /body\.cream-theme \.auth-gate-card\{background:#ffffff/);
  assert.match(html, /body:not\(\.cream-theme\) \.auth-gate-card\{background:#303134/);
  assert.match(html, /@media\(max-width:480px\)\{\.auth-gate-card/);
});

test("diary action bar has exactly 3 buttons (Save, Reset, Share) with icons, responsive layout, confirmation, and theme support", () => {
  const html = read("www/index.html");
  const barMatch = html.match(/<div class="diary-actions"[^>]*>([\s\S]*?)<\/div>/);
  assert.ok(barMatch, "Missing .diary-actions bar");
  const bar = barMatch[1];

  const buttons = bar.match(/<button\b[\s\S]*?<\/button>/g) || [];
  assert.equal(buttons.length, 3, "Action bar must contain exactly 3 buttons");

  // Save (primary navy), Reset (neutral outlined), Share (outlined, label strictly "Share")
  assert.match(buttons[0], /id="sv"/);
  assert.match(buttons[0], /class="diary-action-btn diary-action-save"/);
  assert.match(buttons[0], /<path d="M19 21H5/);
  assert.match(buttons[0], /<span class="action-btn-label">Save<\/span>/);

  assert.match(buttons[1], /id="rs"/);
  assert.match(buttons[1], /class="diary-action-btn diary-action-reset"/);
  assert.match(buttons[1], /<path d="M3 12a9 9 0 1 0 3-6\.7L3 8"/);
  assert.match(buttons[1], /<span class="action-btn-label">Reset<\/span>/);

  assert.match(buttons[2], /id="mk"/);
  assert.match(buttons[2], /class="diary-action-btn diary-action-share"/);
  assert.match(buttons[2], /<circle cx="18" cy="5" r="3"/);
  assert.match(buttons[2], /<span class="action-btn-label">Share<\/span>/);
  assert.doesNotMatch(bar, /Create Image|Create and Share/i);

  // Layout and theme styling
  assert.match(html, /\.diary-actions\{display:grid;grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
  assert.match(html, /@media\(max-width:560px\)\{\.diary-actions\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\);[^}]*\}\.diary-action-share\{grid-column:1 \/ -1\}\}/);
  assert.match(html, /\.diary-action-save\{background:linear-gradient\(135deg,#efd475,#d8a83e\);color:#17352e;border-color:#c49a38/);
  assert.match(html, /\.diary-action-reset\{background:#ffffff;color:#5c4b22;border-color:#d8cbb0/);
  assert.match(html, /\.diary-action-share\{background:#ffffff;color:#805d12;border-color:#c49a38/);
  assert.match(html, /body:not\(\.cream-theme\) \.diary-action-save\{background:linear-gradient\(135deg,#f1d36c,#d89e31\);color:#10251e;border-color:#ffe69a/);
  assert.match(html, /body:not\(\.cream-theme\) \.diary-action-reset\{background:#292a2d;color:#e8dfc5;border-color:#6b5f41/);
  assert.match(html, /body:not\(\.cream-theme\) \.diary-action-share\{background:#292a2d;color:#f3d777;border-color:#d8b64d/);

  // Save handler preserves icon by updating .action-btn-label only
  assert.match(html, /const svLabel=\$\("sv"\)\.querySelector\("\.action-btn-label"\)\|\|\$\("sv"\)/);
  // Reset handler confirms before clearing form
  const rsHandler = html.match(/\$\("rs"\)\.onclick=\(\)=>\{[\s\S]*?\};/);
  assert.ok(rsHandler, "Missing #rs onclick handler");
  let resetCalls = 0;
  let confirmResult = false;
  let confirmPrompt = "";
  const rsEl = {};
  const ctx = vm.createContext({
    $: (id) => (id === "rs" ? rsEl : null),
    window: { confirm: (msg) => { confirmPrompt = msg; return confirmResult; } },
    resetDiaryForm: () => { resetCalls += 1; }
  });
  new vm.Script(rsHandler[0]).runInContext(ctx);
  rsEl.onclick();
  assert.match(confirmPrompt, /Reset|unsaved/i);
  assert.equal(resetCalls, 0, "Cancelling confirmation must not reset the form");
  confirmResult = true;
  rsEl.onclick();
  assert.equal(resetCalls, 1, "Confirming must reset the form");
  // Share handler generates image via draw() before invoking navigator.share
  assert.match(html, /\$\("mk"\)\.onclick=async\(\)=>\{[\s\S]*?await draw\(\);[\s\S]*?navigator\.share\(/);
});
