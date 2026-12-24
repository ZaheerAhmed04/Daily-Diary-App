import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { handler } from "../netlify/functions/api.mjs";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webRoot = path.join(projectRoot, "www");
loadLocalEnvironment(path.join(projectRoot, ".env.local"));
const port = Number(process.env.PORT || 8000);
const host = process.env.HOST || "127.0.0.1";
const MIME_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8"
};

createServer(async (request, response) => {
  const requestUrl = new URL(request.url || "/", `http://${request.headers.host || `${host}:${port}`}`);
  if (requestUrl.pathname === "/api" || requestUrl.pathname.startsWith("/api/")) {
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > 64 * 1024) {
        sendJson(response, 413, { ok: false, error: "The request is too large." });
        return;
      }
      chunks.push(chunk);
    }
    const body = Buffer.concat(chunks);
    const forwardedHeaders = {
      "content-type": request.headers["content-type"] || "application/json"
    };
    if (request.headers.authorization) {
      forwardedHeaders.authorization = request.headers.authorization;
    }
    if (request.headers.origin) {
      forwardedHeaders.origin = request.headers.origin;
    }
    const apiRequest = new Request(`http://${host}:${port}${requestUrl.pathname}${requestUrl.search}`, {
      method: request.method,
      headers: forwardedHeaders,
      ...(request.method === "GET" || request.method === "HEAD" ? {} : { body })
    });
    try {
      const result = await handler(apiRequest, process.env);
      response.writeHead(result.status, Object.fromEntries(result.headers.entries()));
      if (request.method === "HEAD") response.end();
      else response.end(Buffer.from(await result.arrayBuffer()));
    } catch {
      sendJson(response, 502, { ok: false, error: "The local API could not complete the request." });
    }
    return;
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    sendJson(response, 405, { ok: false, error: "Use GET to open app files." });
    return;
  }
  let pathname;
  try { pathname = decodeURIComponent(requestUrl.pathname); }
  catch { sendJson(response, 400, { ok: false, error: "Invalid URL path." }); return; }
  const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const filePath = path.resolve(webRoot, relative);
  if (filePath !== webRoot && !filePath.startsWith(webRoot + path.sep)) {
    sendJson(response, 403, { ok: false, error: "Path is not available." });
    return;
  }
  try {
    if (!statSync(filePath).isFile()) throw new Error("Not a file");
    response.writeHead(200, {
      "content-type": MIME_TYPES[path.extname(filePath).toLowerCase()] || "application/octet-stream",
      "cache-control": "no-cache",
      "x-content-type-options": "nosniff"
    });
    if (request.method === "HEAD") response.end();
    else createReadStream(filePath).pipe(response);
  } catch {
    sendJson(response, 404, { ok: false, error: "File not found." });
  }
}).listen(port, host, () => {
  console.log(`Daily Diary dev server: http://${host}:${port}`);
  if (!process.env.DAILY_DIARY_APPS_SCRIPT_URL || !process.env.DAILY_DIARY_PROXY_SECRET) {
    console.log("API not configured. Set DAILY_DIARY_APPS_SCRIPT_URL and DAILY_DIARY_PROXY_SECRET before using account features.");
  }
});

function sendJson(response, status, body) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  });
  response.end(JSON.stringify(body));
}

function loadLocalEnvironment(filePath) {
  if (!existsSync(filePath)) return;
  for (const rawLine of readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    if (separator < 1) continue;
    const name = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    if (name && !Object.hasOwn(process.env, name)) process.env[name] = value;
  }
}
