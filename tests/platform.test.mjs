import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), "utf8");

test("active backend files parse as valid JavaScript", () => {
  assert.doesNotThrow(() => new vm.Script(read("AppsScript-multuser.gs"), { filename: "AppsScript-multuser.gs" }));
  assert.doesNotThrow(() => new vm.Script(read("AppsScript-doGet.gs"), { filename: "AppsScript-doGet.gs" }));
});

test("all active shipped interface files are English", () => {
  for (const file of [
    "www/index.html",
    "www/config.js",
    "www/firebase-config.js",
    "www/firebase-auth.js",
    "www/native-bridge.js"
  ]) {
    assert.doesNotMatch(read(file), /[\u0600-\u06ff]/u, `${file} contains non-English Urdu/Arabic interface text`);
  }
});

test("active frontend references only DOM IDs present in www/index.html", () => {
  const html = read("www/index.html");
  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch, "active inline script must exist in www/index.html");
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]));
  const refs = [...new Set([...scriptMatch[1].matchAll(/\$\("([A-Za-z][A-Za-z0-9_-]*)"\)/g)].map((match) => match[1]))];
  const missing = refs.filter((id) => !ids.has(id));
  assert.deepEqual(missing, []);
});

test("active frontend routes through Cloudflare Worker in production and /api locally with no direct Apps Script URLs", () => {
  const config = read("www/config.js");
  const html = read("www/index.html");
  const toml = read("netlify.toml");

  assert.doesNotMatch(config, /script\.google\.com|AKfycb|PROXY_SECRET/i);
  assert.doesNotMatch(html, /script\.google\.com|SCRIPT_URL|no-cors|fetchStatsJsonp|confirmSavedRecord/i);
  assert.match(config, /https:\/\/daily-diary-api\.zaheerkhanzaheer015\.workers\.dev\//);
  assert.match(config, /\/api/);
  assert.match(toml, /publish\s*=\s*"www"/);
  assert.match(toml, /functions\s*=\s*"netlify\/functions"/);
  assert.match(toml, /from\s*=\s*"\/api"/);
  assert.match(toml, /to\s*=\s*"\/\.netlify\/functions\/api"/);
});

test("frontend, Cloudflare Worker, Netlify proxy, and Apps Script action contracts stay aligned", () => {
  const html = read("www/index.html");
  const worker = read("cloudflare/worker.js");
  const proxy = read("netlify/functions/api.mjs");
  const appsScript = read("AppsScript-multuser.gs");

  const expectedActions = [
    "getProfile",
    "getEntries",
    "saveEntry",
    "deleteEntry",
    "setLeaderboardOptIn",
    "getLeaderboard",
    "getAdminAnalytics"
  ];

  for (const action of expectedActions) {
    assert.ok(html.includes(`"${action}"`), `www/index.html must reference action ${action}`);
    assert.ok(worker.includes(`"${action}"`), `cloudflare/worker.js must allow-list action ${action}`);
    assert.ok(proxy.includes(`"${action}"`), `netlify/functions/api.mjs must allow-list action ${action}`);
    assert.ok(appsScript.includes(`"${action}"`), `AppsScript-multuser.gs must handle action ${action}`);
  }
});

test("local dev-server forwards Authorization and Origin headers to Netlify function handler", () => {
  const devServer = read("scripts/dev-server.mjs");
  assert.match(devServer, /forwardedHeaders\.authorization\s*=\s*request\.headers\.authorization/);
  assert.match(devServer, /forwardedHeaders\.origin\s*=\s*request\.headers\.origin/);
  assert.match(devServer, /handler\(apiRequest,\s*process\.env\)/);
});

test("public AppsScript-doGet.gs exposes no spreadsheet records or JSONP", () => {
  const doGetCode = read("AppsScript-doGet.gs")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(doGetCode, /SpreadsheetApp|Sheet1|Sheet2|callback/i);
});

test("www/index.html does not load legacy unused www/app.js or www/app.css", () => {
  const html = read("www/index.html");
  assert.doesNotMatch(html, /src="\.\/app\.js"|href="\.\/app\.css"/i);
});
