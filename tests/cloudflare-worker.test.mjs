import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import workerDefault, { handleRequest, resetJwksCache, verifyFirebaseIdToken } from "../cloudflare/worker.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PROJECT_ID = "daily-diary-f5ca8";
const TEST_ISS = `https://securetoken.google.com/${PROJECT_ID}`;
const DEPLOYMENT_B_PREFIX = "https://script.google.com/macros/s/AKfycbziPCvO-SvmS9qWD-mpsSg03feeLHtQakvikhmNJ10cAd0rJYxjJNgQ9O4-7QBl1T6KVg/exec";
const TEST_NOW_MS = 1_798_100_000_000;
const TEST_NOW_SEC = Math.floor(TEST_NOW_MS / 1000);
const TEST_ENV = {
  DAILY_DIARY_PROXY_SECRET: "synthetic-worker-test-value-not-a-real-secret"
};

function toBase64Url(bytes) {
  let binary = "";
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i++) binary += String.fromCharCode(arr[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function jsonToBase64Url(value) {
  return toBase64Url(new TextEncoder().encode(JSON.stringify(value)));
}

async function generateRsaTestKey(kid) {
  const keyPair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256"
    },
    true,
    ["sign", "verify"]
  );
  const publicJwk = await crypto.subtle.exportKey("jwk", keyPair.publicKey);
  return {
    kid,
    privateKey: keyPair.privateKey,
    jwk: { ...publicJwk, kid, use: "sig", alg: "RS256" }
  };
}

let key1;
let key2;

test.before(async () => {
  key1 = await generateRsaTestKey("cf-key-1");
  key2 = await generateRsaTestKey("cf-key-2");
});

async function signJwt(payload, { key = key1, header = {} } = {}) {
  const headB64 = jsonToBase64Url({ alg: "RS256", typ: "JWT", kid: key.kid, ...header });
  const bodyB64 = jsonToBase64Url(payload);
  const sig = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key.privateKey,
    new TextEncoder().encode(`${headB64}.${bodyB64}`)
  );
  return `${headB64}.${bodyB64}.${toBase64Url(sig)}`;
}

function validClaims(overrides = {}) {
  return {
    iss: TEST_ISS,
    aud: PROJECT_ID,
    auth_time: TEST_NOW_SEC - 30,
    iat: TEST_NOW_SEC - 10,
    exp: TEST_NOW_SEC + 3600,
    sub: "firebase-uid-cf-user",
    email: "WorkerUser@Example.com",
    email_verified: true,
    name: "  Cloudflare   User  ",
    picture: "https://lh3.googleusercontent.com/cf-avatar.jpg",
    ...overrides
  };
}

function createMockFetch({ keys, upstreamHandler } = {}) {
  let activeKeys = keys || [key1.jwk];
  let jwksCalls = 0;
  const upstreamCalls = [];
  const fetchFn = async (url, init = {}) => {
    const urlStr = String(url);
    if (urlStr.includes("googleapis.com/service_accounts/v1/jwk/")) {
      jwksCalls++;
      return new Response(JSON.stringify({ keys: activeKeys }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "cache-control": "public, max-age=3600"
        }
      });
    }
    const parsedBody = init.body ? JSON.parse(init.body) : null;
    upstreamCalls.push({ url: urlStr, body: parsedBody });
    if (upstreamHandler) return upstreamHandler(urlStr, parsedBody);
    return new Response(JSON.stringify({ ok: true, data: { forwarded: true } }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  };
  return {
    fetchFn,
    getJwksCalls: () => jwksCalls,
    getUpstreamCalls: () => upstreamCalls,
    setKeys: (next) => { activeKeys = next; }
  };
}

function makeRequest(body, { token, origin = "https://dailydairyapp.netlify.app", method = "POST" } = {}) {
  const headers = { "content-type": "application/json" };
  if (origin) headers.origin = origin;
  if (token !== undefined) headers.authorization = token;
  return new Request("https://daily-diary-api.example.workers.dev", {
    method,
    headers,
    ...(method === "POST" ? { body: JSON.stringify(body) } : {})
  });
}

test("worker uses pure Web Standards with default fetch handler and no Node-only APIs", () => {
  const source = fs.readFileSync(path.join(root, "cloudflare/worker.js"), "utf8");
  assert.doesNotMatch(source, /\bnode:crypto\b|\bBuffer\b|\bprocess\.env\b/);
  assert.equal(typeof workerDefault?.fetch, "function");
});

test("rejects missing, malformed, expired, future iat, wrong aud/iss/alg, empty sub, and tampered tokens with 401", async () => {
  resetJwksCache();
  const mock = createMockFetch();

  for (const action of ["getProfile", "getEntries", "saveEntry", "deleteEntry", "setLeaderboardOptIn", "getAdminAnalytics"]) {
    const res = await handleRequest(makeRequest({ action }), TEST_ENV, { fetchFn: mock.fetchFn, nowMs: TEST_NOW_MS });
    assert.equal(res.status, 401, `${action} must require auth`);
    assert.equal(res.headers.get("cache-control"), "no-store");
  }

  const badTokens = [
    ["non-bearer", "Token abc.def.ghi"],
    ["malformed", "Bearer not-a-jwt"],
    ["expired", "Bearer " + (await signJwt(validClaims({ exp: TEST_NOW_SEC - 1 })))],
    ["future iat", "Bearer " + (await signJwt(validClaims({ iat: TEST_NOW_SEC + 300 })))],
    ["future auth_time", "Bearer " + (await signJwt(validClaims({ auth_time: TEST_NOW_SEC + 300 })))],
    ["wrong aud", "Bearer " + (await signJwt(validClaims({ aud: "wrong-project" })))],
    ["wrong iss", "Bearer " + (await signJwt(validClaims({ iss: "https://securetoken.google.com/wrong-project" })))],
    ["empty sub", "Bearer " + (await signJwt(validClaims({ sub: "   " })))],
    ["wrong alg", "Bearer " + (await signJwt(validClaims(), { header: { alg: "HS256" } }))]
  ];

  for (const [label, authHeader] of badTokens) {
    const res = await handleRequest(
      makeRequest({ action: "getEntries" }, { token: authHeader }),
      TEST_ENV,
      { fetchFn: mock.fetchFn, nowMs: TEST_NOW_MS }
    );
    assert.equal(res.status, 401, `${label} must return 401`);
  }

  const good = await signJwt(validClaims());
  const [h, , s] = good.split(".");
  const tampered = `${h}.${jsonToBase64Url(validClaims({ sub: "victim-admin" }))}.${s}`;
  const tamperedRes = await handleRequest(
    makeRequest({ action: "getEntries" }, { token: `Bearer ${tampered}` }),
    TEST_ENV,
    { fetchFn: mock.fetchFn, nowMs: TEST_NOW_MS }
  );
  assert.equal(tamperedRes.status, 401);
  assert.equal(mock.getUpstreamCalls().length, 0);
});

test("caches JWKS and refreshes cleanly on key rotation", async () => {
  resetJwksCache();
  const mock = createMockFetch({ keys: [key1.jwk] });
  const t1 = await signJwt(validClaims(), { key: key1 });

  await verifyFirebaseIdToken(t1, { projectId: PROJECT_ID, fetchFn: mock.fetchFn, nowMs: TEST_NOW_MS });
  await verifyFirebaseIdToken(t1, { projectId: PROJECT_ID, fetchFn: mock.fetchFn, nowMs: TEST_NOW_MS + 5_000 });
  assert.equal(mock.getJwksCalls(), 1);

  mock.setKeys([key2.jwk]);
  const t2 = await signJwt(validClaims({ sub: "rotated-cf-uid" }), { key: key2 });
  const verified = await verifyFirebaseIdToken(t2, {
    projectId: PROJECT_ID,
    fetchFn: mock.fetchFn,
    nowMs: TEST_NOW_MS + 20_000
  });
  assert.equal(mock.getJwksCalls(), 2);
  assert.equal(verified.uid, "rotated-cf-uid");
});

test("forwards verified identity and secret to Deployment B and strips forged client claims", async () => {
  resetJwksCache();
  const mock = createMockFetch();
  const token = await signJwt(validClaims());

  const res = await handleRequest(
    makeRequest(
      {
        action: "saveEntry",
        uid: "forged",
        userId: "forged",
        role: "admin",
        isAdmin: true,
        email: "attacker@example.com",
        name: "Fake",
        proxySecret: "attacker-secret",
        verifiedAuth: { uid: "forged-verified" },
        entry: {
          date: "2026-12-24",
          uid: "forged-entry-uid",
          userId: "forged-entry-userid",
          role: "admin",
          activities: "Legit diary note"
        }
      },
      { token: `Bearer ${token}` }
    ),
    TEST_ENV,
    { fetchFn: mock.fetchFn, nowMs: TEST_NOW_MS }
  );

  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");

  const calls = mock.getUpstreamCalls();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, DEPLOYMENT_B_PREFIX);
  assert.equal(calls[0].body.action, "saveEntry");
  assert.equal(calls[0].body.proxySecret, TEST_ENV.DAILY_DIARY_PROXY_SECRET);
  assert.deepEqual(calls[0].body.verifiedAuth, {
    uid: "firebase-uid-cf-user",
    email: "workeruser@example.com",
    emailVerified: true,
    name: "Cloudflare User",
    picture: "https://lh3.googleusercontent.com/cf-avatar.jpg"
  });
  assert.equal("uid" in calls[0].body, false);
  assert.equal("userId" in calls[0].body, false);
  assert.equal("role" in calls[0].body, false);
  assert.equal("uid" in calls[0].body.entry, false);
  assert.equal("userId" in calls[0].body.entry, false);
  assert.equal("role" in calls[0].body.entry, false);
  assert.equal(calls[0].body.entry.activities, "Legit diary note");
});

test("rejects guest/password actions and public GET requests", async () => {
  resetJwksCache();
  const mock = createMockFetch();
  const token = await signJwt(validClaims());

  for (const action of [
    "startGuestSession", "getGuestEntries", "saveGuestEntry",
    "register", "registerUser", "login", "getAuthRecord",
    "createSession", "requestPasswordReset", "resetPassword", "logout"
  ]) {
    const res = await handleRequest(
      makeRequest({ action }, { token: `Bearer ${token}` }),
      TEST_ENV,
      { fetchFn: mock.fetchFn, nowMs: TEST_NOW_MS }
    );
    assert.equal(res.status, 400, `${action} must be rejected`);
  }

  const getRes = await handleRequest(
    makeRequest(null, { method: "GET" }),
    TEST_ENV,
    { fetchFn: mock.fetchFn, nowMs: TEST_NOW_MS }
  );
  assert.equal(getRes.status, 405);
  assert.equal(mock.getUpstreamCalls().length, 0);
});

test("allows public anonymized getLeaderboard, handles CORS, missing secret, and upstream errors", async () => {
  resetJwksCache();
  const mock = createMockFetch();

  // Public leaderboard without token
  const lb = await handleRequest(
    makeRequest({ action: "getLeaderboard", period: "month", uid: "spoof" }),
    TEST_ENV,
    { fetchFn: mock.fetchFn, nowMs: TEST_NOW_MS }
  );
  assert.equal(lb.status, 200);
  assert.deepEqual(mock.getUpstreamCalls()[0].body, {
    action: "getLeaderboard",
    period: "month",
    proxySecret: TEST_ENV.DAILY_DIARY_PROXY_SECRET
  });

  // Invalid token supplied to public action still returns 401
  const lbBad = await handleRequest(
    makeRequest({ action: "getLeaderboard", period: "today" }, { token: "Bearer bad.jwt.value" }),
    TEST_ENV,
    { fetchFn: mock.fetchFn, nowMs: TEST_NOW_MS }
  );
  assert.equal(lbBad.status, 401);

  // CORS preflight & disallowed origin
  for (const origin of [
    "https://dailydairyapp.netlify.app",
    "https://localhost",
    "capacitor://localhost",
    "http://localhost:8000",
    "http://127.0.0.1:8000"
  ]) {
    const pre = await handleRequest(makeRequest(null, { method: "OPTIONS", origin }), TEST_ENV, { fetchFn: mock.fetchFn });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get("access-control-allow-origin"), origin);
    assert.match(pre.headers.get("access-control-allow-headers") || "", /authorization/i);
  }
  const blocked = await handleRequest(
    makeRequest({ action: "getLeaderboard" }, { origin: "https://evil.example.com" }),
    TEST_ENV,
    { fetchFn: mock.fetchFn }
  );
  assert.equal(blocked.status, 403);

  // Missing Worker secret binding returns 503
  const missingSecret = await handleRequest(
    makeRequest({ action: "getLeaderboard" }),
    {},
    { fetchFn: mock.fetchFn }
  );
  assert.equal(missingSecret.status, 503);

  // Non-JSON upstream returns 502; upstream admin rejection returns 403
  const token = await signJwt(validClaims());
  const badJsonMock = createMockFetch({
    upstreamHandler: () => new Response("<html>Error</html>", { status: 200 })
  });
  const badJsonRes = await handleRequest(
    makeRequest({ action: "getEntries" }, { token: `Bearer ${token}` }),
    TEST_ENV,
    { fetchFn: badJsonMock.fetchFn, nowMs: TEST_NOW_MS }
  );
  assert.equal(badJsonRes.status, 502);

  const forbiddenMock = createMockFetch({
    upstreamHandler: () => new Response(JSON.stringify({ ok: false, status: 403, error: "Admin access required." }), { status: 200 })
  });
  const forbiddenRes = await handleRequest(
    makeRequest({ action: "getAdminAnalytics" }, { token: `Bearer ${token}` }),
    TEST_ENV,
    { fetchFn: forbiddenMock.fetchFn, nowMs: TEST_NOW_MS }
  );
  assert.equal(forbiddenRes.status, 403);
});
