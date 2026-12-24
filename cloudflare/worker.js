/**
 * Daily Diary Secure API Proxy — Cloudflare Worker (`daily-diary-api`)
 *
 * Security model:
 * - Pure Web Standards / Web Crypto API (zero Node.js built-ins or external deps).
 * - Verifies Firebase ID tokens cryptographically (RS256) using Google's public
 *   JWKS endpoint with TTL caching and cooldown-gated key rotation refresh.
 * - Validates alg ("RS256"), kid, issuer, audience (daily-diary-f5ca8), exp,
 *   iat, optional auth_time, and non-empty subject (Firebase UID).
 * - Reads DAILY_DIARY_PROXY_SECRET strictly from the Cloudflare Worker secret
 *   binding (env.DAILY_DIARY_PROXY_SECRET). Never hardcodes or logs secrets.
 * - Forwards only explicitly allow-listed actions and verified identity:
 *     verifiedAuth: { uid, email, emailVerified, name, picture }
 *   to the confirmed production Google Apps Script deployment (Deployment B).
 * - Rejects guest actions, legacy email/password actions, and public GETs.
 * - Never trusts client-supplied uid, userId, role, email, name, or proxySecret.
 */

const MAX_BODY_BYTES = 64 * 1024;
const MAX_TOKEN_BYTES = 16 * 1024;
const MAX_CLOCK_SKEW_SECONDS = 60;
const MIN_JWKS_CACHE_SECONDS = 60;
const MAX_JWKS_CACHE_SECONDS = 86400;
const DEFAULT_JWKS_CACHE_SECONDS = 3600;
const FORCED_REFRESH_COOLDOWN_MS = 10_000;
const UPSTREAM_TIMEOUT_MS = 20_000;

const DEFAULT_FIREBASE_PROJECT_ID = "daily-diary-f5ca8";
const GOOGLE_JWKS_URL =
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

// Confirmed production Google Apps Script deployment (Deployment B).
const DEFAULT_APPS_SCRIPT_URL =
  "https://script.google.com/macros/s/AKfycbziPCvO-SvmS9qWD-mpsSg03feeLHtQakvikhmNJ10cAd0rJYxjJNgQ9O4-7QBl1T6KVg/exec";

const PROTECTED_ACTIONS = new Set([
  "getProfile",
  "getEntries",
  "saveEntry",
  "deleteEntry",
  "setLeaderboardOptIn",
  "getAdminAnalytics"
]);

const PUBLIC_ACTIONS = new Set([
  "getLeaderboard"
]);

const ALLOWED_ACTIONS = new Set([
  ...PROTECTED_ACTIONS,
  ...PUBLIC_ACTIONS
]);

const ALLOWED_LEADERBOARD_PERIODS = new Set([
  "today",
  "week",
  "month",
  "overall"
]);

const ALLOWED_ORIGINS = new Set([
  "https://dailydairyapp.netlify.app",
  "https://localhost",
  "capacitor://localhost",
  "http://localhost:8000",
  "http://127.0.0.1:8000"
]);

const FORBIDDEN_ENTRY_KEYS = new Set([
  "uid",
  "userid",
  "user_id",
  "firebaseuid",
  "firebase_uid",
  "ownerid",
  "role",
  "isadmin",
  "email",
  "emailverified",
  "verifiedauth",
  "proxysecret",
  "token",
  "idtoken",
  "guesttoken",
  "guestsessionhash"
]);

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

// Isolate-level JWKS cache (reused across warm requests within the Worker isolate).
let jwksCache = {
  keys: new Map(),
  expiresAt: 0,
  lastForcedRefreshAt: 0
};

export function resetJwksCache() {
  jwksCache = {
    keys: new Map(),
    expiresAt: 0,
    lastForcedRefreshAt: 0
  };
}

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function base64UrlToBytes(segment) {
  if (!segment || typeof segment !== "string" || !/^[A-Za-z0-9_-]+$/.test(segment)) {
    throw new ApiError(401, "Malformed authentication token.");
  }
  let base64 = segment.replace(/-/g, "+").replace(/_/g, "/");
  while (base64.length % 4 !== 0) {
    base64 += "=";
  }
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    throw new ApiError(401, "Malformed authentication token.");
  }
}

function decodeBase64UrlJson(segment) {
  const bytes = base64UrlToBytes(segment);
  try {
    const parsed = JSON.parse(textDecoder.decode(bytes));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Invalid JSON object");
    }
    return parsed;
  } catch {
    throw new ApiError(401, "Malformed authentication token.");
  }
}

function parseMaxAgeSeconds(cacheControlHeader) {
  if (!cacheControlHeader || typeof cacheControlHeader !== "string") {
    return DEFAULT_JWKS_CACHE_SECONDS;
  }
  const match = cacheControlHeader.match(/max-age=(\d+)/i);
  if (!match) return DEFAULT_JWKS_CACHE_SECONDS;
  const parsed = Number(match[1]);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_JWKS_CACHE_SECONDS;
  return Math.min(Math.max(parsed, MIN_JWKS_CACHE_SECONDS), MAX_JWKS_CACHE_SECONDS);
}

async function importRsaVerifyKey(jwk) {
  const cleanJwk = {
    kty: "RSA",
    n: jwk.n,
    e: jwk.e,
    alg: "RS256",
    ext: true
  };
  return crypto.subtle.importKey(
    "jwk",
    cleanJwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"]
  );
}

async function fetchGoogleJwks(fetchFn, jwksUrl, nowMs, isForced) {
  if (isForced && nowMs - jwksCache.lastForcedRefreshAt < FORCED_REFRESH_COOLDOWN_MS) {
    return jwksCache.keys;
  }
  if (isForced) {
    jwksCache.lastForcedRefreshAt = nowMs;
  }

  let response;
  try {
    response = await fetchFn(jwksUrl, {
      method: "GET",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(10_000)
    });
  } catch {
    throw new ApiError(503, "Authentication service is temporarily unavailable.");
  }

  if (!response.ok) {
    throw new ApiError(503, "Authentication service is temporarily unavailable.");
  }

  let body;
  try {
    body = await response.json();
  } catch {
    throw new ApiError(503, "Authentication service returned invalid signing keys.");
  }

  if (!body || !Array.isArray(body.keys)) {
    throw new ApiError(503, "Authentication service returned invalid signing keys.");
  }

  const nextKeys = new Map();
  for (const jwk of body.keys) {
    if (
      !jwk ||
      typeof jwk !== "object" ||
      typeof jwk.kid !== "string" ||
      jwk.kty !== "RSA" ||
      typeof jwk.n !== "string" ||
      typeof jwk.e !== "string"
    ) {
      continue;
    }
    try {
      const cryptoKey = await importRsaVerifyKey(jwk);
      nextKeys.set(jwk.kid, cryptoKey);
    } catch {
      // Skip malformed individual keys without failing the whole key set.
    }
  }

  if (nextKeys.size === 0) {
    throw new ApiError(503, "No valid signing keys are available.");
  }

  const cacheControl =
    response.headers && typeof response.headers.get === "function"
      ? response.headers.get("cache-control")
      : "";
  const ttlSeconds = parseMaxAgeSeconds(cacheControl);

  jwksCache = {
    keys: nextKeys,
    expiresAt: nowMs + ttlSeconds * 1000,
    lastForcedRefreshAt: jwksCache.lastForcedRefreshAt
  };

  return jwksCache.keys;
}

async function getSigningKey(kid, fetchFn, jwksUrl, nowMs) {
  if (jwksCache.keys.size > 0 && nowMs < jwksCache.expiresAt) {
    const cached = jwksCache.keys.get(kid);
    if (cached) return cached;
    // Unknown kid within TTL may indicate key rotation: force one cooldown-gated refresh.
    const refreshed = await fetchGoogleJwks(fetchFn, jwksUrl, nowMs, true);
    return refreshed.get(kid) || null;
  }

  const keys = await fetchGoogleJwks(fetchFn, jwksUrl, nowMs, false);
  return keys.get(kid) || null;
}

function extractBearerToken(request) {
  const header = request.headers.get("authorization") || "";
  if (!header) return "";
  const match = header.match(/^Bearer\s+(\S+)$/i);
  if (!match) {
    throw new ApiError(401, "Invalid authorization header.");
  }
  return match[1];
}

export async function verifyFirebaseIdToken(
  token,
  {
    projectId = DEFAULT_FIREBASE_PROJECT_ID,
    fetchFn = globalThis.fetch,
    jwksUrl = GOOGLE_JWKS_URL,
    nowMs = Date.now()
  } = {}
) {
  if (!token || typeof token !== "string") {
    throw new ApiError(401, "Authentication is required.");
  }
  if (token.length > MAX_TOKEN_BYTES) {
    throw new ApiError(401, "Invalid authentication token.");
  }

  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((part) => !part)) {
    throw new ApiError(401, "Malformed authentication token.");
  }

  const [headerB64, payloadB64, signatureB64] = parts;
  const header = decodeBase64UrlJson(headerB64);
  const payload = decodeBase64UrlJson(payloadB64);

  if (header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid.trim()) {
    throw new ApiError(401, "Unsupported authentication token.");
  }

  const expectedIssuer = `https://securetoken.google.com/${projectId}`;
  const nowSeconds = Math.floor(nowMs / 1000);

  if (payload.iss !== expectedIssuer) {
    throw new ApiError(401, "Invalid token issuer.");
  }
  if (payload.aud !== projectId) {
    throw new ApiError(401, "Invalid token audience.");
  }
  if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp) || payload.exp <= nowSeconds) {
    throw new ApiError(401, "Authentication token has expired.");
  }
  if (
    typeof payload.iat !== "number" ||
    !Number.isFinite(payload.iat) ||
    payload.iat > nowSeconds + MAX_CLOCK_SKEW_SECONDS
  ) {
    throw new ApiError(401, "Invalid token issued-at time.");
  }
  if (
    payload.auth_time !== undefined &&
    (typeof payload.auth_time !== "number" ||
      !Number.isFinite(payload.auth_time) ||
      payload.auth_time > nowSeconds + MAX_CLOCK_SKEW_SECONDS)
  ) {
    throw new ApiError(401, "Invalid token authentication time.");
  }
  if (typeof payload.sub !== "string" || !payload.sub.trim() || payload.sub.length > 128) {
    throw new ApiError(401, "Invalid token subject.");
  }

  const publicKey = await getSigningKey(header.kid, fetchFn, jwksUrl, nowMs);
  if (!publicKey) {
    throw new ApiError(401, "Unable to verify token signing key.");
  }

  const signingInput = textEncoder.encode(`${headerB64}.${payloadB64}`);
  const signatureBytes = base64UrlToBytes(signatureB64);

  let isValidSignature = false;
  try {
    isValidSignature = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      publicKey,
      signatureBytes,
      signingInput
    );
  } catch {
    isValidSignature = false;
  }

  if (!isValidSignature) {
    throw new ApiError(401, "Invalid authentication token signature.");
  }

  // Normalized verified identity contract forwarded to Apps Script.
  return {
    uid: payload.sub.trim(),
    email: typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "",
    emailVerified: payload.email_verified === true,
    name: typeof payload.name === "string" ? payload.name.trim().replace(/\s+/g, " ") : "",
    picture: typeof payload.picture === "string" ? payload.picture.trim() : ""
  };
}

function sanitizeDiaryEntry(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    throw new ApiError(400, "Diary entry payload is required.");
  }
  const clean = {};
  for (const [key, value] of Object.entries(entry)) {
    if (FORBIDDEN_ENTRY_KEYS.has(key.toLowerCase())) continue;
    clean[key] = value;
  }
  return clean;
}

function buildUpstreamPayload(action, clientPayload, verifiedAuth) {
  if (action === "getLeaderboard") {
    const period = String(clientPayload.period || "today").trim().toLowerCase();
    if (!ALLOWED_LEADERBOARD_PERIODS.has(period)) {
      throw new ApiError(400, "Choose a valid leaderboard period.");
    }
    return { action, period };
  }

  // Protected actions carry only cryptographically verified claims.
  // Any client-supplied uid, userId, role, email, name, or proxySecret is discarded.
  const base = { action, verifiedAuth };

  switch (action) {
    case "getProfile":
    case "getEntries":
    case "getAdminAnalytics":
      return base;
    case "saveEntry":
      return { ...base, entry: sanitizeDiaryEntry(clientPayload.entry) };
    case "deleteEntry": {
      const entryId = String(clientPayload.entryId || "").trim();
      if (!entryId || entryId.length > 80) {
        throw new ApiError(400, "Choose a valid diary entry to delete.");
      }
      return { ...base, entryId };
    }
    case "setLeaderboardOptIn":
      if (typeof clientPayload.enabled !== "boolean") {
        throw new ApiError(400, "Opt-in setting must be a boolean.");
      }
      return { ...base, enabled: clientPayload.enabled };
    default:
      throw new ApiError(400, "The requested action is not supported.");
  }
}

async function callAppsScript(endpoint, proxySecret, payload, fetchFn) {
  let upstream;
  try {
    upstream = await fetchFn(endpoint.toString(), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...payload, proxySecret }),
      redirect: "follow",
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)
    });
  } catch {
    throw new ApiError(502, "Could not reach the diary service. Check your connection and try again.");
  }

  const body = await upstream.text();
  let result;
  try {
    result = JSON.parse(body);
  } catch {
    throw new ApiError(502, "The diary service returned an invalid response.");
  }

  if (!upstream.ok) {
    throw new ApiError(502, "The diary service is temporarily unavailable.");
  }
  if (!result || typeof result !== "object" || result.ok !== true) {
    const message =
      result && typeof result.error === "string" && result.error.trim()
        ? result.error.trim()
        : "The request could not be completed.";
    const status =
      result && Number.isInteger(result.status) && result.status >= 400 && result.status < 500
        ? result.status
        : /unauthorized|forbidden|admin/i.test(message)
          ? 403
          : 400;
    throw new ApiError(status, message);
  }

  return result.data;
}

function corsHeaders(origin) {
  const headers = {
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "content-type, authorization",
    "access-control-max-age": "600",
    "vary": "Origin"
  };
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers["access-control-allow-origin"] = origin;
  }
  return headers;
}

function jsonResponse(status, value, origin = "") {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...corsHeaders(origin)
    }
  });
}

export async function handleRequest(request, env = {}, options = {}) {
  const fetchFn = options.fetchFn || globalThis.fetch;
  const origin = request.headers.get("origin") || "";

  if (origin && !ALLOWED_ORIGINS.has(origin)) {
    return jsonResponse(403, { ok: false, error: "This app origin is not allowed." });
  }
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: corsHeaders(origin)
    });
  }
  if (request.method !== "POST") {
    return jsonResponse(405, { ok: false, error: "Use POST for API requests." }, origin);
  }

  // Read secret strictly from Cloudflare Worker secret binding.
  const proxySecret = typeof env.DAILY_DIARY_PROXY_SECRET === "string"
    ? env.DAILY_DIARY_PROXY_SECRET.trim()
    : "";
  if (!proxySecret) {
    return jsonResponse(503, { ok: false, error: "The diary service is not configured yet." }, origin);
  }

  // Ordinary configuration values with documented defaults for this project.
  const scriptUrl = String(env.DAILY_DIARY_APPS_SCRIPT_URL || DEFAULT_APPS_SCRIPT_URL).trim();
  const projectId = String(env.FIREBASE_PROJECT_ID || DEFAULT_FIREBASE_PROJECT_ID).trim();

  let endpoint;
  try {
    endpoint = new URL(scriptUrl);
  } catch {
    return jsonResponse(503, { ok: false, error: "The diary service endpoint is invalid." }, origin);
  }
  if (
    endpoint.protocol !== "https:" ||
    endpoint.hostname !== "script.google.com" ||
    !/^\/macros\/s\/[^/]+\/exec$/.test(endpoint.pathname)
  ) {
    return jsonResponse(503, { ok: false, error: "The diary service endpoint is invalid." }, origin);
  }

  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (declaredLength > MAX_BODY_BYTES) {
    return jsonResponse(413, { ok: false, error: "The request is too large." }, origin);
  }

  let payload;
  try {
    const text = await request.text();
    if (textEncoder.encode(text).length > MAX_BODY_BYTES) {
      return jsonResponse(413, { ok: false, error: "The request is too large." }, origin);
    }
    payload = JSON.parse(text);
  } catch {
    return jsonResponse(400, { ok: false, error: "The request must contain valid JSON." }, origin);
  }

  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return jsonResponse(400, { ok: false, error: "Invalid request payload." }, origin);
  }

  const action = typeof payload.action === "string" ? payload.action.trim() : "";
  if (!ALLOWED_ACTIONS.has(action)) {
    return jsonResponse(400, { ok: false, error: "The requested action is not supported." }, origin);
  }

  try {
    const bearerToken = extractBearerToken(request);
    let verifiedAuth = null;
    if (PROTECTED_ACTIONS.has(action) || bearerToken) {
      verifiedAuth = await verifyFirebaseIdToken(bearerToken, {
        projectId,
        fetchFn,
        jwksUrl: options.jwksUrl || GOOGLE_JWKS_URL,
        nowMs: options.nowMs ?? Date.now()
      });
    }

    const upstreamPayload = buildUpstreamPayload(action, payload, verifiedAuth);
    const result = await callAppsScript(endpoint, proxySecret, upstreamPayload, fetchFn);
    return jsonResponse(200, { ok: true, data: result }, origin);
  } catch (error) {
    if (error instanceof ApiError) {
      return jsonResponse(error.status, { ok: false, error: error.message }, origin);
    }
    return jsonResponse(
      502,
      { ok: false, error: "Could not reach the diary service. Check your connection and try again." },
      origin
    );
  }
}

export default {
  async fetch(request, env, _ctx) {
    return handleRequest(request, env);
  }
};
