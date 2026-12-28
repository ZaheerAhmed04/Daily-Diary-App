import assert from "node:assert/strict";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { handler, resetJwksCache, verifyFirebaseIdToken } from "../netlify/functions/api.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PROJECT_ID = "daily-diary-f5ca8";
const TEST_ISS = `https://securetoken.google.com/${PROJECT_ID}`;
const TEST_NOW_MS = 1_798_100_000_000; // Fixed deterministic clock for tests
const TEST_NOW_SEC = Math.floor(TEST_NOW_MS / 1000);
const TEST_ENV = {
  DAILY_DIARY_PROXY_SECRET: "unit-test-proxy-secret-placeholder-32chars",
  DAILY_DIARY_APPS_SCRIPT_URL: "https://script.google.com/macros/s/TESTDEPLOYMENTID123456/exec",
  FIREBASE_PROJECT_ID: PROJECT_ID
};

function makeRsaKey(kid) {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid, use: "sig", alg: "RS256" };
  return { kid, publicKey, privateKey, jwk };
}

const key1 = makeRsaKey("test-key-1");
const key2 = makeRsaKey("test-key-2");

function b64url(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function signJwt(payload, { key = key1, header = {} } = {}) {
  const jwtHeader = { alg: "RS256", typ: "JWT", kid: key.kid, ...header };
  const headB64 = b64url(jwtHeader);
  const bodyB64 = b64url(payload);
  const sig = cryptoSign("RSA-SHA256", Buffer.from(`${headB64}.${bodyB64}`, "ascii"), key.privateKey)
    .toString("base64url");
  return `${headB64}.${bodyB64}.${sig}`;
}

function validClaims(overrides = {}) {
  return {
    iss: TEST_ISS,
    aud: PROJECT_ID,
    auth_time: TEST_NOW_SEC - 30,
    iat: TEST_NOW_SEC - 10,
    exp: TEST_NOW_SEC + 3600,
    sub: "firebase-uid-user-1",
    email: "Member@Example.com",
    email_verified: true,
    name: "  Verified   Member  ",
    picture: "https://lh3.googleusercontent.com/avatar.jpg",
    ...overrides
  };
}

function createMockFetch({ keys = [key1.jwk], upstreamHandler } = {}) {
  let jwksCalls = 0;
  let upstreamCalls = [];
  const fetchFn = async (url, init = {}) => {
    const urlStr = String(url);
    if (urlStr.includes("googleapis.com/service_accounts/v1/jwk/")) {
      jwksCalls++;
      return new Response(JSON.stringify({ keys }), {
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
    return new Response(JSON.stringify({ ok: true, data: { received: true } }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  };
  return {
    fetchFn,
    getJwksCalls: () => jwksCalls,
    getUpstreamCalls: () => upstreamCalls,
    setKeys: (nextKeys) => { keys = nextKeys; }
  };
}

function postRequest(body, { token, origin = "https://dailydairyapp.netlify.app", method = "POST" } = {}) {
  const headers = { "content-type": "application/json" };
  if (origin) headers.origin = origin;
  if (token !== undefined) headers.authorization = token;
  return new Request("https://dailydairyapp.netlify.app/api", {
    method,
    headers,
    ...(method === "POST" ? { body: JSON.stringify(body) } : {})
  });
}

test("netlify.toml configures functions directory and /api redirects while keeping www publish", () => {
  const toml = fs.readFileSync(path.join(root, "netlify.toml"), "utf8");
  assert.match(toml, /publish\s*=\s*"www"/);
  assert.match(toml, /functions\s*=\s*"netlify\/functions"/);
  assert.match(toml, /from\s*=\s*"\/api"/);
  assert.match(toml, /to\s*=\s*"\/\.netlify\/functions\/api"/);
});

test("rejects missing, malformed, expired, wrong-aud, wrong-iss, wrong-alg, and tampered tokens with 401", async () => {
  resetJwksCache();
  const mock = createMockFetch();

  // Missing Authorization header on every protected action
  for (const action of ["getProfile", "getEntries", "saveEntry", "deleteEntry", "setLeaderboardOptIn", "getAdminAnalytics"]) {
    const res = await handler(postRequest({ action }), TEST_ENV, { fetchFn: mock.fetchFn, nowMs: TEST_NOW_MS });
    assert.equal(res.status, 401, `${action} must require auth`);
  }

  const badTokens = [
    ["non-bearer header", "Token abc.def.ghi"],
    ["malformed jwt", "Bearer not-a-jwt"],
    ["expired", "Bearer " + signJwt(validClaims({ exp: TEST_NOW_SEC - 1 }))],
    ["future iat", "Bearer " + signJwt(validClaims({ iat: TEST_NOW_SEC + 300 }))],
    ["future auth_time", "Bearer " + signJwt(validClaims({ auth_time: TEST_NOW_SEC + 300 }))],
    ["wrong aud", "Bearer " + signJwt(validClaims({ aud: "other-project" }))],
    ["wrong iss", "Bearer " + signJwt(validClaims({ iss: "https://securetoken.google.com/other-project" }))],
    ["empty sub", "Bearer " + signJwt(validClaims({ sub: "   " }))],
    ["wrong alg", "Bearer " + signJwt(validClaims(), { header: { alg: "HS256" } })]
  ];

  for (const [label, authHeader] of badTokens) {
    const res = await handler(postRequest({ action: "getEntries" }, { token: authHeader }), TEST_ENV, {
      fetchFn: mock.fetchFn,
      nowMs: TEST_NOW_MS
    });
    assert.equal(res.status, 401, `${label} must return 401`);
  }

  // Tampered payload with original signature
  const good = signJwt(validClaims());
  const [h, , s] = good.split(".");
  const forged = `${h}.${b64url(validClaims({ sub: "admin-victim" }))}.${s}`;
  const tamperedRes = await handler(postRequest({ action: "getEntries" }, { token: `Bearer ${forged}` }), TEST_ENV, {
    fetchFn: mock.fetchFn,
    nowMs: TEST_NOW_MS
  });
  assert.equal(tamperedRes.status, 401);
  assert.equal(mock.getUpstreamCalls().length, 0);
});

test("caches Google JWKS and handles key rotation", async () => {
  resetJwksCache();
  const mock = createMockFetch({ keys: [key1.jwk] });
  const token1 = signJwt(validClaims(), { key: key1 });

  await verifyFirebaseIdToken(token1, { projectId: PROJECT_ID, fetchFn: mock.fetchFn, nowMs: TEST_NOW_MS });
  await verifyFirebaseIdToken(token1, { projectId: PROJECT_ID, fetchFn: mock.fetchFn, nowMs: TEST_NOW_MS + 5_000 });
  assert.equal(mock.getJwksCalls(), 1, "should reuse cached JWKS within TTL");

  // Rotate to key2 (outside cooldown)
  mock.setKeys([key2.jwk]);
  const token2 = signJwt(validClaims({ sub: "rotated-uid" }), { key: key2 });
  const claims = await verifyFirebaseIdToken(token2, {
    projectId: PROJECT_ID,
    fetchFn: mock.fetchFn,
    nowMs: TEST_NOW_MS + 20_000
  });
  assert.equal(mock.getJwksCalls(), 2, "should refresh JWKS when unknown kid appears");
  assert.equal(claims.uid, "rotated-uid");
});

test("strips forged client uid/userId/role/email/name/proxySecret and forwards only verifiedAuth", async () => {
  resetJwksCache();
  const mock = createMockFetch();
  const token = signJwt(validClaims());

  const res = await handler(
    postRequest(
      {
        action: "saveEntry",
        uid: "forged-uid",
        userId: "forged-user-id",
        role: "admin",
        isAdmin: true,
        email: "attacker@example.com",
        name: "Fake Name",
        proxySecret: "attacker-secret",
        verifiedAuth: { uid: "forged-verified-uid" },
        entry: {
          date: "2026-12-24",
          day: 1,
          uid: "entry-forged-uid",
          userId: "entry-forged-user-id",
          role: "admin",
          activities: "Legit entry"
        }
      },
      { token: `Bearer ${token}` }
    ),
    TEST_ENV,
    { fetchFn: mock.fetchFn, nowMs: TEST_NOW_MS }
  );

  assert.equal(res.status, 200);
  const calls = mock.getUpstreamCalls();
  assert.equal(calls.length, 1);
  const forwarded = calls[0].body;
  assert.equal(forwarded.action, "saveEntry");
  assert.equal(forwarded.proxySecret, TEST_ENV.DAILY_DIARY_PROXY_SECRET);
  assert.deepEqual(forwarded.verifiedAuth, {
    uid: "firebase-uid-user-1",
    email: "member@example.com",
    emailVerified: true,
    name: "Verified Member",
    picture: "https://lh3.googleusercontent.com/avatar.jpg"
  });
  assert.equal("uid" in forwarded, false);
  assert.equal("userId" in forwarded, false);
  assert.equal("role" in forwarded, false);
  assert.equal("isAdmin" in forwarded, false);
  assert.equal("uid" in forwarded.entry, false);
  assert.equal("userId" in forwarded.entry, false);
  assert.equal("role" in forwarded.entry, false);
  assert.equal(forwarded.entry.activities, "Legit entry");
});

test("rejects guest and legacy email/password actions and public GET requests", async () => {
  resetJwksCache();
  const mock = createMockFetch();
  const token = signJwt(validClaims());

  const blockedActions = [
    "startGuestSession",
    "getGuestEntries",
    "saveGuestEntry",
    "register",
    "registerUser",
    "login",
    "getAuthRecord",
    "createSession",
    "requestPasswordReset",
    "resetPassword",
    "logout",
    "stats"
  ];

  for (const action of blockedActions) {
    const res = await handler(postRequest({ action }, { token: `Bearer ${token}` }), TEST_ENV, {
      fetchFn: mock.fetchFn,
      nowMs: TEST_NOW_MS
    });
    assert.equal(res.status, 400, `${action} must be rejected`);
  }

  const getRes = await handler(postRequest(null, { method: "GET" }), TEST_ENV, {
    fetchFn: mock.fetchFn,
    nowMs: TEST_NOW_MS
  });
  assert.equal(getRes.status, 405);
  assert.equal(mock.getUpstreamCalls().length, 0);
});

test("allows public anonymized getLeaderboard without token and rejects invalid token if supplied", async () => {
  resetJwksCache();
  const mock = createMockFetch();

  const res = await handler(
    postRequest({ action: "getLeaderboard", period: "week", uid: "spoof", userId: "spoof" }),
    TEST_ENV,
    { fetchFn: mock.fetchFn, nowMs: TEST_NOW_MS }
  );
  assert.equal(res.status, 200);
  const forwarded = mock.getUpstreamCalls()[0].body;
  assert.deepEqual(forwarded, {
    action: "getLeaderboard",
    period: "week",
    proxySecret: TEST_ENV.DAILY_DIARY_PROXY_SECRET
  });

  const badRes = await handler(
    postRequest({ action: "getLeaderboard", period: "today" }, { token: "Bearer invalid.jwt.token" }),
    TEST_ENV,
    { fetchFn: mock.fetchFn, nowMs: TEST_NOW_MS }
  );
  assert.equal(badRes.status, 401);
});

test("CORS preflight allows Authorization header for approved origins and rejects disallowed origins", async () => {
  const mock = createMockFetch();

  for (const origin of [
    "https://dailydairyapp.netlify.app",
    "https://localhost",
    "capacitor://localhost",
    "http://localhost:8000",
    "http://127.0.0.1:8000"
  ]) {
    const res = await handler(postRequest(null, { method: "OPTIONS", origin }), TEST_ENV, { fetchFn: mock.fetchFn });
    assert.equal(res.status, 204);
    assert.equal(res.headers.get("access-control-allow-origin"), origin);
    assert.match(res.headers.get("access-control-allow-headers") || "", /authorization/i);
  }

  const denied = await handler(
    postRequest({ action: "getLeaderboard" }, { origin: "https://evil.example.com" }),
    TEST_ENV,
    { fetchFn: mock.fetchFn }
  );
  assert.equal(denied.status, 403);
});

test("handles missing proxy secret, invalid upstream JSON, and upstream 403 errors safely", async () => {
  resetJwksCache();
  const mock = createMockFetch();
  const token = signJwt(validClaims());

  const missingSecret = await handler(
    postRequest({ action: "getEntries" }, { token: `Bearer ${token}` }),
    { DAILY_DIARY_APPS_SCRIPT_URL: TEST_ENV.DAILY_DIARY_APPS_SCRIPT_URL },
    { fetchFn: mock.fetchFn, nowMs: TEST_NOW_MS }
  );
  assert.equal(missingSecret.status, 503);

  const htmlUpstream = createMockFetch({
    upstreamHandler: () => new Response("<html>Google Error</html>", { status: 200 })
  });
  const badJsonRes = await handler(
    postRequest({ action: "getEntries" }, { token: `Bearer ${token}` }),
    TEST_ENV,
    { fetchFn: htmlUpstream.fetchFn, nowMs: TEST_NOW_MS }
  );
  assert.equal(badJsonRes.status, 502);

  const forbiddenUpstream = createMockFetch({
    upstreamHandler: () => new Response(JSON.stringify({ ok: false, error: "Admin access required." }), { status: 200 })
  });
  const adminRes = await handler(
    postRequest({ action: "getAdminAnalytics" }, { token: `Bearer ${token}` }),
    TEST_ENV,
    { fetchFn: forbiddenUpstream.fetchFn, nowMs: TEST_NOW_MS }
  );
  assert.equal(adminRes.status, 403);
});

test("Netlify proxy sanitizes getLeaderboard response to allow-listed public fields only", async () => {
  resetJwksCache();
  const mock = createMockFetch({
    upstreamHandler: () => new Response(JSON.stringify({
      ok: true,
      data: {
        leaderboard: [
          {
            Full_Name: "Sara Ali",
            Photo_URL: "https://lh3.googleusercontent.com/sara.png",
            completedTasks: 6,
            completionPercent: 90,
            consistencyPercent: 80,
            productivityPoints: 88,
            rating: "Excellent",
            rank: 1,
            email: "sara@example.com",
            uid: "fb-sara",
            phone: "9876543210",
            notes: "Secret"
          },
          {
            Full_Name: "Private Member",
            Photo_URL: "https://lh3.googleusercontent.com/priv.png",
            leaderboardOptIn: false,
            productivityPoints: 99,
            rank: 2
          }
        ]
      }
    }), { status: 200 })
  });

  const res = await handler(
    postRequest({ action: "getLeaderboard", period: "today" }),
    TEST_ENV,
    { fetchFn: mock.fetchFn, nowMs: TEST_NOW_MS }
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.data.leaderboard, [{
    Full_Name: "Sara Ali",
    Photo_URL: "https://lh3.googleusercontent.com/sara.png",
    completedTasks: 6,
    completionPercent: 90,
    consistencyPercent: 80,
    productivityPoints: 88,
    rating: "Excellent",
    currentStreak: 0,
    longestStreak: 0,
    prayerBadgeCount: 0,
    totalBadges: 0,
    isSelf: false,
    rank: 1
  }]);
});

test("Netlify proxy getProfile prefers verified token claims and safely fills missing Google profile fields", async () => {
  resetJwksCache();
  const mock = createMockFetch();
  const sparseToken = signJwt(validClaims({ name: undefined, picture: undefined }));

  const res = await handler(
    postRequest(
      {
        action: "getProfile",
        displayName: "Zainab Malik",
        photoURL: "https://lh3.googleusercontent.com/a/zainab=s96-c",
        uid: "spoof-uid",
        email: "spoof@example.com"
      },
      { token: `Bearer ${sparseToken}` }
    ),
    TEST_ENV,
    { fetchFn: mock.fetchFn, nowMs: TEST_NOW_MS }
  );
  assert.equal(res.status, 200);
  assert.deepEqual(mock.getUpstreamCalls()[0].body.verifiedAuth, {
    uid: "firebase-uid-user-1",
    email: "member@example.com",
    emailVerified: true,
    name: "Zainab Malik",
    picture: "https://lh3.googleusercontent.com/a/zainab=s96-c"
  });
});
