import bcrypt from "bcryptjs";

const MAX_BODY_BYTES = 64 * 1024;
const ALLOWED_ACTIONS = new Set([
  "register",
  "login",
  "requestPasswordReset",
  "resetPassword",
  "getProfile",
  "logout",
  "getEntries",
  "saveEntry",
  "deleteEntry",
  "setLeaderboardOptIn",
  "getLeaderboard"
]);
const ALLOWED_ORIGINS = new Set([
  "https://dailydairyapp.netlify.app",
  "https://localhost",
  "capacitor://localhost"
]);

export async function handler(request, env = process.env) {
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

  const scriptUrl = env.DAILY_DIARY_APPS_SCRIPT_URL;
  const proxySecret = env.DAILY_DIARY_PROXY_SECRET;
  if (!scriptUrl || !proxySecret) {
    return jsonResponse(503, { ok: false, error: "The diary service is not configured yet." }, origin);
  }

  let endpoint;
  try {
    endpoint = new URL(scriptUrl);
  } catch {
    return jsonResponse(503, { ok: false, error: "The diary service endpoint is invalid." }, origin);
  }
  if (endpoint.protocol !== "https:" || endpoint.hostname !== "script.google.com" ||
      !/^\/macros\/s\/[^/]+\/exec$/.test(endpoint.pathname)) {
    return jsonResponse(503, { ok: false, error: "The diary service endpoint is invalid." }, origin);
  }

  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (declaredLength > MAX_BODY_BYTES) {
    return jsonResponse(413, { ok: false, error: "The request is too large." }, origin);
  }

  let payload;
  try {
    const text = await request.text();
    if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) {
      return jsonResponse(413, { ok: false, error: "The request is too large." }, origin);
    }
    payload = JSON.parse(text);
  } catch {
    return jsonResponse(400, { ok: false, error: "The request must contain valid JSON." }, origin);
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      !ALLOWED_ACTIONS.has(payload.action)) {
    return jsonResponse(400, { ok: false, error: "The requested action is not supported." }, origin);
  }

  try {
    let result;
    if (payload.action === "register") {
      const fullName = String(payload.fullName || "").trim().replace(/\s+/g, " ");
      const email = normalizeEmail(payload.email);
      const password = validatePassword(payload.password);
      if (!fullName || fullName.length > 80) return jsonResponse(400, { ok: false, error: "Enter a name between 1 and 80 characters." }, origin);
      const passwordHash = await bcrypt.hash(password, 12);
      result = await callAppsScript(endpoint, proxySecret, { action: "registerUser", fullName, email, passwordHash });
    } else if (payload.action === "login") {
      const email = normalizeEmail(payload.email);
      const password = validatePassword(payload.password);
      const auth = await callAppsScript(endpoint, proxySecret, { action: "getAuthRecord", email });
      if (!auth.user || !(await bcrypt.compare(password, auth.user.passwordHash))) {
        return jsonResponse(401, { ok: false, error: "Email or password is incorrect." }, origin);
      }
      result = await callAppsScript(endpoint, proxySecret, { action: "createSession", email });
    } else if (payload.action === "requestPasswordReset") {
      result = await callAppsScript(endpoint, proxySecret, { action: "requestPasswordReset", email: normalizeEmail(payload.email) });
    } else if (payload.action === "resetPassword") {
      const email = normalizeEmail(payload.email);
      const code = String(payload.code || "").trim();
      if (!/^\d{6}$/.test(code)) return jsonResponse(400, { ok: false, error: "Enter the six-digit reset code." }, origin);
      const passwordHash = await bcrypt.hash(validatePassword(payload.password), 12);
      result = await callAppsScript(endpoint, proxySecret, { action: "resetPassword", email, code, passwordHash });
    } else {
      result = await callAppsScript(endpoint, proxySecret, payload);
    }
    return jsonResponse(200, { ok: true, data: result }, origin);
  } catch (error) {
    if (error instanceof ApiError) return jsonResponse(error.status, { ok: false, error: error.message }, origin);
    return jsonResponse(502, { ok: false, error: "Could not reach the diary service. Check your connection and try again." }, origin);
  }
}

function normalizeEmail(value) {
  const email = String(value || "").trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ApiError(400, "Enter a valid email address.");
  return email;
}

function validatePassword(value) {
  const password = String(value || "");
  if (password.length < 10 || password.length > 72) throw new ApiError(400, "Use a password between 10 and 72 characters.");
  return password;
}

class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function callAppsScript(endpoint, proxySecret, payload) {
  const upstream = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...payload, proxySecret }),
      redirect: "follow",
      signal: AbortSignal.timeout(20000)
    });
  const body = await upstream.text();
    let result;
    try {
      result = JSON.parse(body);
    } catch {
    throw new ApiError(502, "The diary service returned an invalid response.");
    }
  if (!upstream.ok) throw new ApiError(502, "The diary service is temporarily unavailable.");
  if (!result.ok) throw new ApiError(result.error === "Email or password is incorrect." ? 401 : 400, result.error || "The request could not be completed.");
  return result.data;
}

function corsHeaders(origin) {
  const headers = {
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "content-type",
    "access-control-max-age": "600",
    "vary": "Origin"
  };
  if (origin && ALLOWED_ORIGINS.has(origin)) headers["access-control-allow-origin"] = origin;
  return headers;
}

function jsonResponse(status, value, origin = "") {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...corsHeaders(origin)
    }
  });
}

export default handler;
