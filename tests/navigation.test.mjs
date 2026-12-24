import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = fs.readFileSync(path.join(root, "www/index.html"), "utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

function createDomSandbox() {
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const els = new Map();
  const docListeners = {};

  function makeClassList() {
    const set = new Set();
    return {
      add: (c) => set.add(c),
      remove: (c) => set.delete(c),
      toggle: (c, force) => {
        if (force === undefined) {
          if (set.has(c)) { set.delete(c); return false; }
          set.add(c); return true;
        }
        if (force) set.add(c); else set.delete(c);
        return Boolean(force);
      },
      contains: (c) => set.has(c)
    };
  }

  function makeEl(id) {
    const attrs = new Map();
    const listeners = {};
    const el = {
      id,
      hidden: id === "adminTab" || id === "navDrawerBackdrop" || id === "accountMenu",
      value: "",
      textContent: "",
      innerHTML: "",
      readOnly: false,
      disabled: false,
      checked: false,
      style: {},
      dataset: {},
      classList: makeClassList(),
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => attrs.get(k) ?? null,
      removeAttribute: (k) => attrs.delete(k),
      appendChild() {},
      addEventListener: (ev, fn) => { listeners[ev] = fn; },
      dispatchKey: (key) => { if (listeners.keydown) listeners.keydown({ key, preventDefault() {} }); },
      querySelector: () => null,
      querySelectorAll: () => [],
      contains: () => false,
      focus() { el._focused = true; },
      close() {},
      showModal() {}
    };
    return el;
  }

  const getEl = (id) => {
    if (!els.has(id)) els.set(id, makeEl(id));
    return els.get(id);
  };

  const bodyClassList = makeClassList();
  const ctx = vm.createContext({
    window: { DAILY_DIARY_API_URL: "/api", addEventListener() {}, confirm: () => true },
    document: {
      activeElement: null,
      getElementById: (id) => (ids.has(id) ? getEl(id) : null),
      createElement: (tag) => makeEl(tag),
      querySelectorAll: () => [],
      addEventListener: (ev, fn) => { docListeners[ev] = fn; },
      body: { classList: bodyClassList }
    },
    localStorage: { getItem: () => null, setItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    navigator: {},
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, data: {} }) }),
    setTimeout: (fn) => { fn(); return 1; },
    clearTimeout() {},
    Date, Math, Number, String, Array, Object, Boolean, JSON, Map, Set, RegExp, Error, Promise, parseInt, isFinite, isNaN,
    console
  });

  new vm.Script(script, { filename: "www/index.html" }).runInContext(ctx);
  return { ctx, getEl, bodyClassList, docListeners };
}

test("hamburger button and drawer markup include all 6 navigation items with Admin hidden by default", () => {
  assert.match(html, /id="navMenuButton"/);
  assert.match(html, /id="navCloseButton"/);
  assert.match(html, /id="navDrawer"/);
  assert.match(html, /id="navDrawerBackdrop"/);

  const navBlock = html.match(/<nav class="nav-list"[^>]*>([\s\S]*?)<\/nav>/);
  assert.ok(navBlock);
  for (const id of ["diaryTab", "historyTab", "analyticsTab", "statsTab", "profileTab", "adminTab"]) {
    assert.match(navBlock[1], new RegExp(`id="${id}"`), `drawer must contain #${id}`);
  }
  assert.match(navBlock[1], /id="adminTab"[^>]*hidden/);
  assert.doesNotMatch(navBlock[1], /id="analyticsTab"[^>]*hidden/);
});

test("drawer opens, closes via close button/backdrop/Escape, switches views, and updates active state", () => {
  const { getEl, bodyClassList, docListeners } = createDomSandbox();
  const menuBtn = getEl("navMenuButton");
  const drawer = getEl("navDrawer");
  const backdrop = getEl("navDrawerBackdrop");

  // Open via hamburger
  menuBtn.onclick();
  assert.equal(drawer.classList.contains("open"), true);
  assert.equal(backdrop.hidden, false);
  assert.equal(menuBtn.getAttribute("aria-expanded"), "true");
  assert.equal(drawer.getAttribute("aria-hidden"), "false");
  assert.equal(bodyClassList.contains("nav-open"), true);

  // Close via close button
  getEl("navCloseButton").onclick();
  assert.equal(drawer.classList.contains("open"), false);
  assert.equal(backdrop.hidden, true);
  assert.equal(menuBtn.getAttribute("aria-expanded"), "false");
  assert.equal(bodyClassList.contains("nav-open"), false);

  // Open again and close via backdrop click
  menuBtn.onclick();
  backdrop.onclick();
  assert.equal(drawer.classList.contains("open"), false);

  // Open again and close via Escape key
  menuBtn.onclick();
  docListeners.keydown({ key: "Escape" });
  assert.equal(drawer.classList.contains("open"), false);

  // Navigate to every non-admin view and verify drawer closes + view toggles + aria-current updates
  for (const [tabId, viewId] of [
    ["historyTab", "historyView"],
    ["analyticsTab", "analyticsView"],
    ["statsTab", "statsView"],
    ["profileTab", "profileView"],
    ["diaryTab", "diaryView"]
  ]) {
    menuBtn.onclick();
    getEl(tabId).onclick();
    assert.equal(drawer.classList.contains("open"), false, `drawer must close after clicking ${tabId}`);
    assert.equal(getEl(viewId).hidden, false, `${viewId} must be visible`);
    assert.equal(getEl(tabId).getAttribute("aria-current"), "page");
  }
});

test("sign-out and account switch close drawer and clear Admin visibility", () => {
  const { ctx, getEl } = createDomSandbox();
  ctx.window.DailyDiaryAuthUI.setUser({ uid: "u1", displayName: "Normal", email: "n@e.com", emailVerified: true });
  assert.equal(getEl("adminTab").hidden, true);

  getEl("navMenuButton").onclick();
  assert.equal(getEl("navDrawer").classList.contains("open"), true);

  // Sign out closes drawer and keeps Admin hidden
  ctx.window.DailyDiaryAuthUI.setUser(null);
  assert.equal(getEl("navDrawer").classList.contains("open"), false);
  assert.equal(getEl("adminTab").hidden, true);
});

test("responsive CSS covers 320px/375px, 768px, 1024px+, cream theme, reduced motion, and print hiding", () => {
  assert.match(html, /overflow-x:hidden/);
  assert.match(html, /@media\(max-width:768px\)/);
  assert.match(html, /@media\(max-width:560px\)/);
  assert.match(html, /@media\(max-width:380px\)/);
  assert.match(html, /@media\(min-width:1025px\)/);
  assert.match(html, /prefers-reduced-motion:reduce/);
  assert.match(html, /body\.cream-theme \.nav-drawer/);
  assert.match(html, /body\.cream-theme \.hamburger-button/);
  assert.match(html, /\.brand-header,\.nav-drawer,\.nav-drawer-backdrop/);
});

test("theme toggle moved out of main header into Appearance section of drawer and keeps drawer open", () => {
  const headerBlock = html.match(/<header class="brand-header">([\s\S]*?)<\/header>/);
  assert.ok(headerBlock);
  assert.doesNotMatch(headerBlock[1], /id="themeToggle"/);

  const drawerBlock = html.match(/<aside id="navDrawer"[^>]*>([\s\S]*?)<\/aside>/);
  assert.ok(drawerBlock);
  assert.match(drawerBlock[1], /Appearance/);
  assert.match(drawerBlock[1], /id="themeToggle"/);
  assert.match(drawerBlock[1], /id="themeToggleLabel"/);

  const { getEl, bodyClassList } = createDomSandbox();
  getEl("navMenuButton").onclick();
  assert.equal(getEl("navDrawer").classList.contains("open"), true);

  // Cream/light theme active by default -> offers Dark Mode
  assert.equal(bodyClassList.contains("cream-theme"), true);
  assert.equal(getEl("themeToggleLabel").textContent, "Dark Mode");
  assert.equal(getEl("themeToggle").getAttribute("aria-pressed"), "true");

  // Click switches to dark theme, updates label to Light Mode, drawer stays open
  getEl("themeToggle").onclick();
  assert.equal(bodyClassList.contains("cream-theme"), false);
  assert.equal(getEl("themeToggleLabel").textContent, "Light Mode");
  assert.equal(getEl("themeToggle").getAttribute("aria-pressed"), "false");
  assert.equal(getEl("navDrawer").classList.contains("open"), true);

  // Click again restores cream/light theme and Dark Mode label
  getEl("themeToggle").onclick();
  assert.equal(bodyClassList.contains("cream-theme"), true);
  assert.equal(getEl("themeToggleLabel").textContent, "Dark Mode");
  assert.equal(getEl("themeToggle").getAttribute("aria-pressed"), "true");
  assert.equal(getEl("navDrawer").classList.contains("open"), true);
});
