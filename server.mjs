#!/usr/bin/env node
// Shadow Browser control page.
// A tiny helper that serves the page and runs the buttons (start, stop,
// go to a link, switch tabs). It listens on this Mac only and needs nothing
// installed beyond Node.js and Docker.

//
//   node server.mjs             run the helper in this Terminal
//   node server.mjs install     run it and the menu bar panel in the background,
//                               starting at login (macOS)
//   node server.mjs uninstall   stop both and no longer start them at login
//   node server.mjs menubar     build the menu bar panel and open it (macOS)

import http from 'node:http';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBugs } from './bugs.mjs';
import { createAccounts, createChat } from './chat.mjs';
import { createGoogle } from './google.mjs';
import { createPrompts } from './prompts.mjs';
import { AsyncLocalStorage } from 'node:async_hooks';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.SHADOW_UI_PORT || 6090);
// The SHADOW_* names below only matter for running a second, separate copy.
const NAME = process.env.SHADOW_NAME || 'shadow-browser';
const VOLUME = process.env.SHADOW_VOLUME || 'shadow-profile'; // the first saved login
const CDP_PORT = Number(process.env.SHADOW_CDP_PORT || 9223);
const VIEW_PORT = Number(process.env.SHADOW_VIEW_PORT || 6080);
const CONFIG = process.env.SHADOW_CONFIG || path.join(DIR, 'config.local.json');
// The prompt box keeps its chat here, outside this (public) repository.
const DATA = process.env.SHADOW_DATA || path.join(os.homedir(), '.shadow-browser');
const PAGE = path.join(DIR, 'public', 'index.html');

// An image built from this folder wins. Otherwise the free public image is
// downloaded, and if that fails it is built here. SHADOW_IMAGE=none skips the download.
const LOCAL_IMAGE = 'shadow-browser';
const REMOTE_IMAGE = process.env.SHADOW_IMAGE === 'none' ? '' : process.env.SHADOW_IMAGE || 'ghcr.io/madhav1811/shadow-browser:latest';

// ---------- Several browsers ----------
// Up to MAX_OPEN hidden browsers run at once, one for each saved login. The
// first slot is the one Terminal, the website and the menu bar panel use; its
// login only changes when asked. The others are opened for a sandbox on the
// control page and removed again when they are closed.
const MAX_OPEN = 3;
const SLOTS = Array.from({ length: MAX_OPEN }, (_, i) => ({
  main: i === 0,
  name: i ? `${NAME}-${i + 1}` : NAME,
  cdpPort: CDP_PORT + i,
  viewPort: VIEW_PORT + i,
}));
const MAIN = SLOTS[0];

// One of these for each saved login: { volume, slot, chat, ... }. `slot` is
// null while its browser is not open. Everything below works on the one the
// current request is about, which `here()` returns.
const boxes = new Map();
const scope = new AsyncLocalStorage();
const here = () => scope.getStore().box;
const fromSite = () => scope.getStore().site;
const within = (box, work, site = false) => scope.run({ box, site }, work);

function boxOf(volume) {
  if (!boxes.has(volume)) {
    boxes.set(volume, { volume, slot: null, chat: null, progress: '', starting: null, tabOrder: [], opened: 0, loginChecked: 0, seen: Date.now(), google: undefined });
  }
  return boxes.get(volume);
}

const runArgs = (image, volume, slot) => [
  'run', '-d', '--name', slot.name, '--hostname', slot.name, '--init',
  '-p', `127.0.0.1:${slot.cdpPort}:9223`, '-p', `127.0.0.1:${slot.viewPort}:6080`,
  '--shm-size=1g', '-v', `${volume}:/data`,
  '--restart', slot.main ? 'unless-stopped' : 'no', image,
];

const ALLOWED_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);
const ALLOWED_ORIGINS = new Set([`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`]);

// Websites that may connect after the user types a pairing code.
const SITE_ORIGINS = new Set(
  (process.env.SHADOW_SITE_ORIGINS || 'https://madhav1811.github.io,https://shadow-browser-website.vercel.app,http://localhost:6100,http://127.0.0.1:6100')
    .split(',').map((s) => s.trim()).filter(Boolean),
);

// ---------- Docker ----------

function docker(...args) {
  return dockerWith({}, ...args);
}

function dockerWith({ timeout = 90_000 }, ...args) {
  return new Promise((resolve) => {
    execFile('docker', args, { timeout, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        out: String(stdout).trim(),
        err: String(stderr).trim() || (err ? err.message : ''),
      });
    });
  });
}

// What every slot holds now: { down, slots: [{ slot, state, volume }] }
// state: 'running' | 'stopped' | 'missing'
async function lookAtSlots() {
  // "container inspect", not plain "inspect": the image has the same name.
  const format = '{{.Name}} {{.State.Status}} {{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}';
  const r = await docker('container', 'inspect', '-f', format, ...SLOTS.map((s) => s.name));
  const down = !r.ok && r.err.split('\n').some((line) => line && !/No such container/i.test(line));
  const rows = down ? [] : r.out.split('\n').map((line) => line.split(' '));
  const slots = SLOTS.map((slot) => {
    const row = rows.find(([name]) => name === `/${slot.name}`);
    return { slot, state: !row ? 'missing' : row[1] === 'running' ? 'running' : 'stopped', volume: row?.[2] || '' };
  });
  if (!down) {
    for (const box of boxes.values()) box.slot = slots.find((s) => s.volume === box.volume)?.slot || null;
  }
  return { down, slots };
}

// The browser this request is about. state 'missing' when it is not open.
async function containerInfo(look) {
  const { down, slots } = look || await lookAtSlots();
  if (down) return { state: 'docker-down', slot: null };
  const mine = slots.find((s) => s.volume === here().volume);
  return mine ? { state: mine.state, slot: mine.slot } : { state: 'missing', slot: null };
}

const containerState = async () => (await containerInfo()).state;
const setProgress = (text) => { here().progress = text; };

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Open Docker Desktop if it is closed, and wait until it answers.
async function ensureDocker() {
  if ((await containerState()) !== 'docker-down') return;
  if (process.platform !== 'darwin') throw new Error('Docker is not running. Start it and try again.');
  setProgress('Opening Docker Desktop');
  await new Promise((resolve) => execFile('open', ['-a', 'Docker'], () => resolve()));
  for (let i = 0; i < 90; i++) {
    await wait(2000);
    if ((await containerState()) !== 'docker-down') return;
  }
  throw new Error('Docker Desktop did not start. Open it yourself and try again.');
}

// Use the image built here; if there is none, build it from this folder.
async function ensureImage() {
  if ((await docker('image', 'inspect', LOCAL_IMAGE)).ok) return LOCAL_IMAGE;
  if (REMOTE_IMAGE) {
    if ((await docker('image', 'inspect', REMOTE_IMAGE)).ok) return REMOTE_IMAGE;
    setProgress('Downloading the browser (first time only)');
    if ((await dockerWith({ timeout: 20 * 60_000 }, 'pull', '-q', REMOTE_IMAGE)).ok) return REMOTE_IMAGE;
  }
  setProgress('Building the browser (first time only, 3 to 10 minutes)');
  const built = await dockerWith({ timeout: 30 * 60_000 }, 'build', '-q', '-t', LOCAL_IMAGE, DIR);
  if (built.ok) return LOCAL_IMAGE;
  throw new Error(`Could not build the browser image. ${built.err.split('\n').pop()}`);
}

// Take a free slot, closing a browser nobody has looked at lately if needed.
async function freeSlot() {
  const { slots } = await lookAtSlots();
  const main = slots[0];
  if (!main.volume && (await mainVolume()) === here().volume) return MAIN;
  const free = slots.slice(1).find((s) => s.state !== 'running');
  if (free) {
    if (free.state !== 'missing') await removeContainer(free.slot);
    return free.slot;
  }
  const idle = slots.slice(1).map((s) => boxOf(s.volume)).filter(unused(5 * 60_000)).sort((a, b) => a.seen - b.seen)[0];
  if (idle) {
    const { slot } = idle;
    await closeBox(idle);
    return slot;
  }
  throw userError(`${MAX_OPEN} sandboxes are already open. Stop one first.`);
}

// Not looked at for a while, and Claude is not busy in it.
const unused = (ms) => (box) => Date.now() - box.seen > ms && !['running', 'stopping'].includes(box.chat?.status());

async function startContainer() {
  const box = here();
  // Two clicks at once share one start instead of racing each other.
  if (!box.starting) {
    box.starting = (async () => {
      await ensureDocker();
      const { state, slot } = await containerInfo();
      if (state === 'running') return;
      let r;
      if (state === 'missing') {
        const image = await ensureImage();
        setProgress('Starting the hidden browser');
        const free = await freeSlot();
        r = await docker(...runArgs(image, box.volume, free));
        if (r.ok) box.slot = free;
        else await docker('rm', '-f', free.name); // half made, for example when a port is taken
      } else {
        setProgress('Starting the hidden browser');
        r = await docker('start', slot.name);
      }
      if (!r.ok) {
        const port = /(?:ports are not available|already allocated)/i.test(r.err) && r.err.match(/127\.0\.0\.1:(\d+)/)?.[1];
        throw new Error(port ? `Another program is using port ${port}, which this sandbox needs. Close that program and try again.` : r.err || 'Could not start the hidden browser.');
      }
    })().finally(() => {
      box.starting = null;
      setProgress('');
    });
  }
  return box.starting;
}

// ---------- Saved logins ----------
// Each saved login is a Docker volume holding one browser profile. A sandbox
// names the volume it uses; sandboxes saved before this existed all use VOLUME.
// Each login has its own browser, so two can be open side by side.

const volumeOf = (shortcut) => shortcut.volume || VOLUME;

// The login of the first slot.
async function mainVolume(look) {
  return (look || await lookAtSlots()).slots[0].volume || (await readConfig()).activeVolume || VOLUME;
}

// Changes to the container run one after another, never at the same time.
let containerQueue = Promise.resolve();
function exclusive(work) {
  const result = containerQueue.then(work);
  containerQueue = result.catch(() => {});
  return result;
}

async function waitForBrowser() {
  for (let i = 0; i < 60; i++) {
    try {
      if ((await rawTabs()).length) return;
    } catch {
      // Still starting.
    }
    await wait(500);
  }
  throw new Error('The hidden browser took too long to start.');
}

// Ask the browser to close itself and wait until it has. Docker's own stop is
// too abrupt: sign-ins from the last half minute would not be saved.
async function closeBrowser(slot = here().slot) {
  if (!slot) return;
  const run = async () => (await docker('container', 'inspect', '-f', '{{.State.Running}} {{.State.StartedAt}}', slot.name)).out;
  const before = await run();
  if (!before.startsWith('true')) return;
  try {
    const version = await (await fetch(`http://127.0.0.1:${slot.cdpPort}/json/version`, { signal: AbortSignal.timeout(3000) })).json();
    const sock = await openSocket(version.webSocketDebuggerUrl);
    sock.send('Browser.close', {}, { timeout: 3000 }).catch(() => {});
    // Docker may start the container again by itself, so watch for either change.
    for (let i = 0; i < 40 && (await run()) === before; i++) await wait(250);
    sock.close();
  } catch {
    // Not answering: Docker's stop is all that is left.
  }
}

async function removeContainer(slot) {
  if (!slot) return;
  await closeBrowser(slot);
  await docker('stop', '-t', '15', slot.name);
  const r = await docker('rm', '-f', slot.name);
  if (!r.ok && !/No such container/i.test(r.err)) throw new Error(r.err);
  for (const box of boxes.values()) if (box.slot === slot) Object.assign(box, { slot: null, google: undefined });
}

// Close a sandbox's browser. Its login stays saved.
async function closeBox(box) {
  await box.chat?.stop('browser');
  await removeContainer(box.slot);
}

async function removeVolume(volume) {
  const r = await docker('volume', 'rm', volume);
  if (!r.ok && !/no such volume/i.test(r.err)) throw new Error(r.err);
  await updateConfig((config) => { if (config.logins) delete config.logins[volume]; });
}

// Open this sandbox's browser if it is not open yet.
async function openBox() {
  await startContainer();
  await waitForBrowser();
  await shareGoogle().catch((err) => console.error(`Could not share the Google sign-in: ${err.message}`));
}

// Give the first slot, which Terminal and the website use, to this sandbox.
async function makeMain() {
  await ensureDocker();
  const box = here();
  const look = await lookAtSlots();
  if (look.slots[0].volume !== box.volume) {
    setProgress('Switching to the other login');
    try {
      if (look.slots[0].volume) await closeBox(boxOf(look.slots[0].volume));
      if (box.slot) await closeBox(box);
    } finally {
      setProgress('');
    }
    await updateConfig((config) => { config.activeVolume = box.volume; });
    await closeSiteFeeds({ all: true }); // the website follows to this sandbox's chat
  }
  await openBox();
}

// Delete a saved login. If its browser is open, it starts again, signed out,
// unless the sandbox itself is going away; then the first slot moves to `next`.
async function wipeVolume(volume, next = '') {
  const look = await lookAtSlots();
  if (look.down) throw userError('Docker is not running. Start it and try again.');
  const held = look.slots.find((s) => s.volume === volume);
  const main = (await mainVolume(look)) === volume;
  await closeBox(boxOf(volume));
  if (held) await removeContainer(held.slot);
  await removeVolume(volume);
  if (main) await updateConfig((config) => { config.activeVolume = next || volume; });
  if (held?.state !== 'running') return;
  if (!next) await within(boxOf(volume), startContainer);
  else if (main) await within(boxOf(next), makeMain);
}

// Browsers other than the first are closed when nobody has watched them for
// half an hour and Claude is not working in them.
setInterval(() => {
  const old = [...boxes.values()].filter((b) => b.slot && !b.slot.main).filter(unused(30 * 60_000));
  for (const box of old) exclusive(() => (unused(30 * 60_000)(box) ? closeBox(box) : null)).catch(() => {});
}, 60_000).unref();

// ---------- One Google account for all ----------
// Sign in to Google in one hidden browser and the others get the same sign-in;
// signing out or changing account carries over too. The cookies go straight
// from one browser to the other on this Mac and are never saved here.

const GOOGLE = /(^|\.)google\.com$/;

async function browserSocket(slot) {
  const version = await (await fetch(`http://127.0.0.1:${slot.cdpPort}/json/version`, { signal: AbortSignal.timeout(2000) })).json();
  return openSocket(version.webSocketDebuggerUrl);
}

async function googleCookies(slot) {
  const sock = await browserSocket(slot);
  try {
    return (await sock.send('Storage.getCookies')).cookies.filter((c) => GOOGLE.test(c.domain));
  } finally {
    sock.close();
  }
}

async function setGoogle(slot, old, cookies) {
  const sock = await browserSocket(slot);
  try {
    // There is no "delete" for the whole browser: an expired copy removes one.
    const gone = old.map((c) => ({ ...cookieToSet(c), expires: 1 }));
    if (gone.length) await sock.send('Storage.setCookies', { cookies: gone });
    if (cookies.length) await sock.send('Storage.setCookies', { cookies: cookies.map(cookieToSet) });
  } finally {
    sock.close();
  }
}

function cookieToSet({ name, value, domain, path: at, secure, httpOnly, sameSite, expires, session, priority, partitionKey }) {
  const cookie = { name, value, path: at, secure, httpOnly, priority };
  // A cookie for one exact host has no domain of its own; its address says which.
  if (domain.startsWith('.')) cookie.domain = domain;
  else cookie.url = `http${secure ? 's' : ''}://${domain}${at}`;
  if (sameSite) cookie.sameSite = sameSite;
  if (partitionKey) cookie.partitionKey = partitionKey;
  if (!session) cookie.expires = expires;
  return cookie;
}

// box.google: the sign-in last seen in that browser ('' is signed out,
// undefined is not looked at yet). A change since then was made by the user.
let sharing = Promise.resolve();
function shareGoogle() {
  const run = sharing.then(async () => {
    const { slots } = await lookAtSlots();
    const open = [];
    for (const { slot, state, volume } of slots) {
      if (state !== 'running') continue;
      const box = boxOf(volume);
      const cookies = await googleCookies(slot).catch(() => null);
      if (cookies) open.push({ box, slot, cookies, sid: cookies.find((c) => c.name === 'SID' && c.domain === '.google.com')?.value || '' });
    }
    const source = open.find((b) => b.box.google !== undefined && b.sid !== b.box.google) // just changed
      || open.find((b) => b.box.google) || open.find((b) => b.box.google === undefined && b.sid);
    for (const b of open) {
      if (source && b.sid !== source.sid) {
        await setGoogle(b.slot, b.cookies, source.cookies);
        b.sid = source.sid;
      }
      b.box.google = b.sid;
    }
  });
  sharing = run.catch(() => {});
  return run;
}
setInterval(() => {
  if ([...boxes.values()].filter((b) => b.slot).length > 1) shareGoogle().catch(() => {});
}, 15_000).unref();

// Work out from the page on screen whether a sandbox needs a sign-in. It is
// marked signed in only after a sign-in page was seen to give way to it.
const LOGIN_PAGE = /(^|[^a-z])(log-?in|sign-?in)([^a-z]|$)/i;

async function noteLogin(tab, volume, shortcuts, logins) {
  const box = here();
  if (Date.now() - box.loginChecked < 4000 || !/^https?:/.test(tab.url)) return;
  box.loginChecked = Date.now();
  const url = new URL(tab.url);
  const onSandbox = shortcuts.some((s) => volumeOf(s) === volume && new URL(s.url).host === url.host);
  const justOpened = Date.now() - box.opened < 60_000;
  if (!onSandbox && !justOpened) return;

  const sock = await openSocket(tab.socket);
  let password;
  try {
    const expression = "document.readyState === 'complete' ? [...document.querySelectorAll('input[type=password]')].some((e) => e.offsetParent) : null";
    password = (await sock.send('Runtime.evaluate', { expression, returnByValue: true }, { timeout: 1500 })).result.value;
  } finally {
    sock.close();
  }
  if (typeof password !== 'boolean') return; // still loading

  const loginPage = LOGIN_PAGE.test(url.host + url.pathname);
  let seen = '';
  if (loginPage || (justOpened && password)) seen = 'needed';
  else if (onSandbox && !password && logins[volume] === 'needed') seen = 'done';
  if (seen && seen !== logins[volume]) {
    await updateConfig((config) => { config.logins = { ...config.logins, [volume]: seen }; });
  }
}

// ---------- Talking to the hidden browser ----------

function browserFetch(pathname, options = {}) {
  const { slot } = here();
  if (!slot) return Promise.reject(userError('This sandbox is not open. Start it first.'));
  return fetch(`http://127.0.0.1:${slot.cdpPort}${pathname}`, { signal: AbortSignal.timeout(3000), ...options });
}

async function openSocket(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('Could not reach the hidden browser.'));
  });
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.id && waiting.has(msg.id)) {
      waiting.get(msg.id)(msg);
      waiting.delete(msg.id);
    }
  };
  const send = (method, params = {}, { sessionId, timeout = 8000 } = {}) =>
    new Promise((resolve, reject) => {
      const myId = ++id;
      const timer = setTimeout(() => {
        waiting.delete(myId);
        reject(new Error('The hidden browser did not answer.'));
      }, timeout);
      waiting.set(myId, (msg) => {
        clearTimeout(timer);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      });
      const message = { id: myId, method, params };
      if (sessionId) message.sessionId = sessionId;
      ws.send(JSON.stringify(message));
    });
  return { send, close: () => ws.close() };
}

// ---------- Tabs ----------

const TAB_ID = /^[A-Za-z0-9-]{8,64}$/;

async function rawTabs() {
  const list = await (await browserFetch('/json/list', { signal: AbortSignal.timeout(1500) })).json();
  return list.filter((t) => t.type === 'page' && !t.url.startsWith('devtools://'));
}

// Ask each tab whether it is the one on screen. This stays correct even when
// Claude, or a click inside the live view, switches tabs behind our back.
async function visibleTabIds(tabs) {
  if (tabs.length <= 1) return new Set(tabs.map((t) => t.id));
  const version = await (await browserFetch('/json/version')).json();
  const sock = await openSocket(version.webSocketDebuggerUrl);
  try {
    const quick = { timeout: 1500 };
    const checks = await Promise.all(
      tabs.map(async (t) => {
        try {
          const { sessionId } = await sock.send('Target.attachToTarget', { targetId: t.id, flatten: true }, quick);
          const r = await sock.send(
            'Runtime.evaluate',
            { expression: 'document.visibilityState', returnByValue: true },
            { sessionId, timeout: 1500 },
          );
          return r.result.value === 'visible' ? t.id : null;
        } catch {
          return null;
        }
      }),
    );
    return new Set(checks.filter(Boolean));
  } finally {
    sock.close();
  }
}

async function listTabs() {
  const tabs = await rawTabs();
  const { tabOrder } = here(); // ids in the order they first appeared, so the row doesn't jump around
  for (const t of tabs) if (!tabOrder.includes(t.id)) tabOrder.push(t.id);
  for (let i = tabOrder.length - 1; i >= 0; i--) {
    if (!tabs.some((t) => t.id === tabOrder[i])) tabOrder.splice(i, 1);
  }
  let visible = new Set();
  try {
    visible = await visibleTabIds(tabs);
  } catch {
    // Fall back to the browser's own ordering below.
  }
  const activeId = (tabs.find((t) => visible.has(t.id)) || tabs[0] || {}).id;
  return tabs
    .sort((a, b) => tabOrder.indexOf(a.id) - tabOrder.indexOf(b.id))
    .map((t) => ({
      id: t.id,
      title: t.title,
      url: t.url,
      active: t.id === activeId,
      socket: t.webSocketDebuggerUrl,
    }));
}

async function activeTab() {
  return (await listTabs()).find((t) => t.active) || null;
}

function checkTabId(id) {
  if (!TAB_ID.test(String(id || ''))) throw new Error('That tab no longer exists.');
  return id;
}

async function newTab(url) {
  const r = await browserFetch(`/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  if (!r.ok) throw new Error('Could not open a new tab.');
  const tab = await r.json();
  await browserFetch(`/json/activate/${tab.id}`);
  return tab;
}

// Send one or more commands to the tab that is showing.
async function cdp(commands) {
  const tab = await activeTab();
  if (!tab) throw new Error('The hidden browser has no open tab.');
  const sock = await openSocket(tab.socket);
  try {
    return await commands(sock.send);
  } finally {
    sock.close();
  }
}

function cleanUrl(input) {
  let text = String(input || '').trim();
  if (!text) throw new Error('Type a link first.');
  if (text === 'about:blank') return text;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text}`;
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error('That does not look like a link.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Only http and https links are allowed.');
  }
  return url.href;
}

async function navigate(input, { inNewTab = false } = {}) {
  const url = cleanUrl(input);
  if (inNewTab || !(await activeTab())) {
    await newTab(url);
    return url;
  }
  await cdp(async (send) => {
    const r = await send('Page.navigate', { url });
    if (r.errorText && r.errorText !== 'net::ERR_ABORTED') throw new Error(`Could not open the page (${r.errorText}).`);
  });
  return url;
}

async function history(step) {
  await cdp(async (send) => {
    const h = await send('Page.getNavigationHistory');
    const entry = h.entries[h.currentIndex + step];
    if (entry) await send('Page.navigateToHistoryEntry', { entryId: entry.id });
  });
}

// ---------- Settings kept on this Mac only ----------

async function readConfig() {
  try {
    return JSON.parse(await readFile(CONFIG, 'utf8'));
  } catch {
    return {};
  }
}

// Every change goes through here, one at a time, so none overwrites another.
let configQueue = Promise.resolve();
function updateConfig(change) {
  const result = configQueue.then(async () => {
    const config = await readConfig();
    change(config);
    await writeFile(CONFIG, JSON.stringify(config, null, 2) + '\n');
  });
  configQueue = result.catch(() => {});
  return result;
}

const newId = () => randomUUID().slice(0, 8);

async function loadShortcuts() {
  const { shortcuts } = await readConfig();
  return Array.isArray(shortcuts) ? shortcuts : [];
}

async function saveShortcuts(shortcuts) {
  await updateConfig((config) => {
    delete config.sandboxUrl;
    config.shortcuts = shortcuts;
  });
}

// Older versions saved one sandbox link. Turn it into the first shortcut.
async function migrateConfig() {
  const config = await readConfig();
  if (Array.isArray(config.shortcuts) || !config.sandboxUrl) return;
  await saveShortcuts([{ id: newId(), name: 'My sandbox', url: config.sandboxUrl }]);
}

function cleanName(name, url) {
  const text = String(name || '').trim().slice(0, 60);
  if (text) return text;
  return new URL(url).hostname;
}

function findShortcut(shortcuts, id) {
  const found = shortcuts.find((s) => s.id === id);
  if (!found) throw new Error('That shortcut no longer exists.');
  return found;
}

// An error caused by the request (wrong code, etc.), answered with 400.
const userError = (message) => Object.assign(new Error(message), { status: 400 });

// ---------- Pairing a website ----------
// A website on SITE_ORIGINS may steer the browser only after the user types
// the 6-digit code shown on the control page. It then gets a long random
// token; only a fingerprint of that token is saved in config.local.json.

const newPairCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0');
const fingerprint = (token) => createHash('sha256').update(token).digest('hex');

let pairCode = newPairCode();
let pairFailures = 0;
let pairLockedUntil = 0;

async function loadPairings() {
  const { pairings } = await readConfig();
  return Array.isArray(pairings) ? pairings : [];
}

async function savePairings(pairings) {
  await updateConfig((config) => { config.pairings = pairings; });
}

function bearer(req) {
  const m = /^Bearer ([A-Za-z0-9_-]{20,200})$/.exec(req.headers.authorization || '');
  return m ? m[1] : '';
}

async function isPaired(req, origin) {
  const token = bearer(req);
  if (!token) return false;
  const hash = fingerprint(token);
  return (await loadPairings()).some((p) => p.origin === origin && p.hash === hash);
}

async function pair(origin, code) {
  if (Date.now() < pairLockedUntil) throw userError('Too many wrong codes. Wait a minute and try again.');
  if (String(code || '').trim() !== pairCode) {
    if (++pairFailures >= 5) {
      // Five misses: new code and a one-minute pause, so it can't be guessed.
      pairFailures = 0;
      pairCode = newPairCode();
      pairLockedUntil = Date.now() + 60_000;
    }
    throw userError('That code is not right. Check the control page and try again.');
  }
  const token = randomBytes(32).toString('base64url');
  const pairings = await loadPairings();
  pairings.push({ id: newId(), origin, hash: fingerprint(token), created: new Date().toISOString() });
  await savePairings(pairings);
  pairCode = newPairCode(); // each code works once
  pairFailures = 0;
  return token;
}

// Prompts are a permission of their own, given per website on the control page
// and off at first: Claude can act on every site the browser is signed in to.
async function mayPrompt(req, origin) {
  const hash = fingerprint(bearer(req));
  return (await loadPairings()).some((p) => p.origin === origin && p.hash === hash && p.prompts === true);
}

async function allowPrompts(origin, on) {
  await updateConfig((config) => {
    for (const p of config.pairings || []) if (p.origin === origin) p.prompts = on;
  });
  if (!on) await closeSiteFeeds();
}

// Live chat feeds open on websites, closed as soon as their permission ends.
const siteFeeds = new Map();
async function closeSiteFeeds({ all = false } = {}) {
  const allowed = new Set((await loadPairings()).filter((p) => p.prompts === true).map((p) => p.hash));
  for (const [res, hash] of siteFeeds) if (all || !allowed.has(hash)) res.end();
}

async function unpair(req, origin) {
  const hash = fingerprint(bearer(req));
  await savePairings((await loadPairings()).filter((p) => !(p.origin === origin && p.hash === hash)));
  await closeSiteFeeds();
}

// ---------- Status ----------

async function status({ forSelf = false } = {}) {
  const look = await lookAtSlots();
  const [info, config, shortcuts, pairings] = await Promise.all([containerInfo(look), readConfig(), loadShortcuts(), loadPairings()]);
  const { volume, progress } = here();
  // Only the first browser is ever "not set up yet"; the others are just closed.
  const state = info.state === 'missing' && volume !== (await mainVolume(look)) ? 'stopped' : info.state;
  const openNow = new Set(look.slots.filter((s) => s.state === 'running').map((s) => s.volume));
  const logins = config.logins || {};
  const result = {
    state, ready: false, url: '', title: '', tabs: [], progress, viewPort: (info.slot || MAIN).viewPort,
    shortcuts: shortcuts.map((s) => ({
      id: s.id,
      name: s.name,
      url: s.url,
      ...(forSelf && { original: s.original || '' }),
      current: volumeOf(s) === volume,
      shared: shortcuts.filter((o) => volumeOf(o) === volumeOf(s)).length > 1,
      login: logins[volumeOf(s)] || '',
      open: openNow.has(volumeOf(s)),
      working: boxes.get(volumeOf(s))?.chat?.status() === 'running',
      main: volumeOf(s) === look.slots[0].volume,
    })),
  };
  // Only the control page on this Mac may see the pairing code.
  if (forSelf) {
    result.pairCode = pairCode;
    result.pairedSites = [...new Set(pairings.map((p) => p.origin))]
      .map((origin) => ({ origin, prompts: pairings.every((p) => p.origin !== origin || p.prompts === true) }));
  }
  if (state !== 'running') return result;
  try {
    const tabs = await listTabs();
    result.ready = true;
    result.tabs = tabs.map(({ id, title, url, active }) => ({ id, title, url, active }));
    const active = tabs.find((t) => t.active);
    if (active) {
      result.url = active.url;
      result.title = active.title;
      noteLogin(active, volume, shortcuts, logins).catch(() => {}); // shown at the next refresh
    }
  } catch {
    // Container is up but the browser is still starting.
  }
  return result;
}

// ---------- HTTP ----------

function readBody(req, limit = 20_000) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      if (data.length > limit) return;
      data += chunk;
      if (data.length > limit) reject(userError('That is too large to send.'));
    });
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        reject(new Error('Bad request.'));
      }
    });
    req.on('error', reject);
  });
}

function json(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

const actions = {
  async start() {
    await exclusive(startContainer);
  },
  async stop() {
    const box = here();
    await box.chat.stop('browser');
    await exclusive(async () => {
      const { slot } = await containerInfo();
      if (!slot) return;
      if (!slot.main) return removeContainer(slot);
      await closeBrowser(slot);
      const r = await docker('stop', slot.name);
      if (!r.ok && !/No such container/i.test(r.err)) throw new Error(r.err);
      box.google = undefined;
    });
  },
  async restart() {
    await here().chat.stop('browser');
    await exclusive(async () => {
      const { state, slot } = await containerInfo();
      if (state === 'running') {
        await closeBrowser(slot);
        const r = await docker('restart', slot.name);
        if (!r.ok) throw new Error(r.err);
      } else {
        await startContainer();
      }
    });
  },
  // Every saved login, for every sandbox.
  async wipe() {
    await Promise.all([...boxes.values()].map((b) => b.chat?.stop('browser')));
    await exclusive(async () => {
      const list = await docker('volume', 'ls', '-q');
      if (!list.ok) throw new Error(list.err);
      const ours = new Set([VOLUME, ...(await loadShortcuts()).map(volumeOf)]);
      for (const name of list.out.split('\n')) {
        if (name.startsWith(`${VOLUME}-`) && /^[0-9a-f]{8}$/.test(name.slice(VOLUME.length + 1))) ours.add(name);
      }
      for (const { slot, state } of (await lookAtSlots()).slots) if (state !== 'missing') await removeContainer(slot);
      for (const volume of ours) await removeVolume(volume);
      await within(boxOf(await mainVolume()), startContainer);
    });
  },
  async navigate(body) {
    return { url: await navigate(body.url, { inNewTab: !!body.newTab }) };
  },
  async back() {
    await history(-1);
  },
  async forward() {
    await history(1);
  },
  async reload() {
    await cdp((send) => send('Page.reload'));
  },
  async 'tab-new'(body) {
    const tab = await newTab(body.url ? cleanUrl(body.url) : 'about:blank');
    return { id: tab.id };
  },
  async 'tab-activate'(body) {
    const r = await browserFetch(`/json/activate/${checkTabId(body.id)}`);
    if (!r.ok) throw new Error('That tab no longer exists.');
  },
  async 'tab-close'(body) {
    const id = checkTabId(body.id);
    const tabs = await rawTabs();
    if (!tabs.some((t) => t.id === id)) throw new Error('That tab no longer exists.');
    // Closing the last tab would quit the browser, so leave a blank one behind.
    if (tabs.length <= 1) await newTab('about:blank');
    await browserFetch(`/json/close/${id}`);
  },
  // `keep`: only show the sandbox. If its browser is open already, for example
  // because Claude is working there, leave its page alone.
  async 'shortcut-open'(body) {
    const shortcut = findShortcut(await loadShortcuts(), body.id);
    const box = await withChat(boxOf(volumeOf(shortcut)));
    const site = fromSite();
    return within(box, () => exclusive(async () => {
      const was = await containerState();
      if (site) await makeMain(); // the website shows the first browser only
      else await openBox();
      if (body.keep && was === 'running') {
        // Sandboxes that share a login share a browser too: go to the right site.
        const shared = (await loadShortcuts()).filter((s) => volumeOf(s) === box.volume).length > 1;
        const at = shared && box.chat.status() !== 'running' ? (await activeTab())?.url || '' : '';
        if (!at || (URL.canParse(at) && new URL(at).host === new URL(shortcut.url).host)) return {};
      }
      box.opened = Date.now();
      box.seen = Date.now();
      return { url: await navigate(shortcut.url, { inNewTab: !!body.newTab }) };
    }));
  },
  // Terminal, the website and the menu bar panel use this sandbox from now on.
  async 'shortcut-main'(body) {
    const box = await withChat(boxOf(volumeOf(findShortcut(await loadShortcuts(), body.id))));
    await within(box, () => exclusive(makeMain));
  },
  async 'shortcut-add'(body) {
    const url = cleanUrl(body.url);
    const shortcuts = await loadShortcuts();
    const id = newId();
    // Its own login, unless asked to share the one that is open now.
    const volume = body.sameLogin ? here().volume : `${VOLUME}-${id}`;
    const shortcut = { id, name: cleanName(body.name, url), url, volume, original: body.original ? cleanUrl(body.original) : '' };
    await saveShortcuts([...shortcuts, shortcut]);
    return { shortcut };
  },
  async 'shortcut-update'(body) {
    const shortcuts = await loadShortcuts();
    const shortcut = findShortcut(shortcuts, body.id);
    shortcut.url = cleanUrl(body.url);
    shortcut.name = cleanName(body.name, shortcut.url);
    if (body.original !== undefined) shortcut.original = body.original ? cleanUrl(body.original) : '';
    await saveShortcuts(shortcuts);
    return { shortcut };
  },
  async 'shortcut-delete'(body) {
    const volume = volumeOf(findShortcut(await loadShortcuts(), body.id));
    const others = (await loadShortcuts()).filter((s) => s.id !== body.id);
    // Its login goes too, unless another sandbox still uses it.
    if (!others.some((s) => volumeOf(s) === volume)) {
      await exclusive(async () => {
        // The first browser moves on to a sandbox that is not open elsewhere.
        const { slots } = await lookAtSlots();
        const next = others.map(volumeOf).find((v) => !slots.some((s) => s.volume === v)) || others.map(volumeOf)[0] || (volume === VOLUME ? `${VOLUME}-${newId()}` : VOLUME);
        await wipeVolume(volume, next);
        await dropChat(volume);
      });
    }
    await saveShortcuts((await loadShortcuts()).filter((s) => s.id !== body.id));
  },
  async 'shortcut-wipe'(body) {
    const volume = volumeOf(findShortcut(await loadShortcuts(), body.id));
    await exclusive(() => wipeVolume(volume));
  },
  async 'unpair-all'() {
    await savePairings([]);
    await closeSiteFeeds();
  },
  async 'site-prompts'(body) {
    await allowPrompts(String(body.origin || ''), body.on === true);
  },
};

// Actions a paired website may not run: only the control page can.
const SELF_ONLY = new Set(['unpair-all', 'site-prompts', 'wipe', 'shortcut-wipe', 'shortcut-delete', 'shortcut-main']);

// ---------- The prompt box ----------
// Served to the control page. A paired website gets only handleSiteChat below.

const accounts = await createAccounts({ dataDir: DATA });

// Every sandbox login has a chat of its own. The first one ever used keeps the
// place it had when there was only one.
async function withChat(box) {
  box.making ||= (async () => {
    let { firstChat } = await readConfig();
    if (!firstChat) {
      firstChat = await mainVolume();
      await updateConfig((config) => { config.firstChat ||= firstChat; });
    }
    const first = box.volume === firstChat;
    const like = first ? {} : (await withChat(boxOf(firstChat))).chat.login();
    box.chat = await createChat({
      dataDir: first ? DATA : path.join(DATA, 'boxes', box.volume),
      accounts,
      like,
      cdpUrl: () => `http://127.0.0.1:${(box.slot || MAIN).cdpPort}`,
      activeTab: () => within(box, activeTab),
      // The site this sandbox copies, if the user gave its link.
      async originalSite(url) {
        const mine = (await loadShortcuts()).filter((s) => volumeOf(s) === box.volume);
        const host = URL.canParse(url) ? new URL(url).host : '';
        return (mine.find((s) => new URL(s.url).host === host) || mine.find((s) => s.original))?.original || '';
      },
      async onBugs(found, folders) {
        const shortcut = (await loadShortcuts()).find((s) => volumeOf(s) === box.volume);
        await bugs.add(found, { sandbox: shortcut?.name || '', box: shortcut?.id || '', folders });
      },
    });
    return box;
  })().catch((err) => {
    box.making = null;
    throw err;
  });
  return box.making;
}

// The chat goes when its sandbox is deleted.
async function dropChat(volume) {
  await boxes.get(volume)?.chat?.reset();
}

const announce = (message) => { for (const box of boxes.values()) box.chat?.announce(message); };
const bugs = await createBugs({ dataDir: DATA, changed: () => announce({ type: 'bugs' }) });
const google = createGoogle({ dataDir: DATA });
let uploading = false;

async function uploadBugs(body) {
  if (uploading) throw userError('An upload is already running.');
  const ids = Array.isArray(body.ids) ? body.ids : [];
  const noShot = Array.isArray(body.noShot) ? body.noShot : [];
  const withOriginal = Array.isArray(body.withOriginal) ? body.withOriginal : []; // only when ticked
  const chosen = bugs.list().filter((b) => ids.includes(b.id) && !b.uploaded).slice(0, 30);
  if (!chosen.length) throw userError('Tick at least one bug.');
  uploading = true;
  announce({ type: 'bugs' });
  try {
    const { email, env } = await here().chat.accountInUse();
    const list = chosen.map((b) => ({ ...b, hasShot: b.shot, shot: b.shot && !noShot.includes(b.id) ? bugs.shotOf(b.id) : '', shotLink: noShot.includes(b.id) ? '' : b.shotLink,
      originalShot: b.original === 'seen' && withOriginal.includes(b.id) ? bugs.shotOf(b.id, 'original') : '', originalLink: withOriginal.includes(b.id) ? b.originalLink : '' }));
    await google.upload(list, { email, env, workDir: path.join(DATA, 'uploads') }, (id, fields) => bugs.update(id, fields));
    const missed = list.filter((b) => b.shotProblem || b.originalProblem).length;
    return { count: list.length, missed };
  } catch (err) {
    console.error(`${new Date().toISOString()} Upload failed: ${err.message}`);
    throw err;
  } finally {
    uploading = false;
    announce({ type: 'bugs' });
  }
}

// Choosing the sheet. One thing at a time, and never during an upload.
async function withSheet(work) {
  if (uploading) throw userError('Wait until the upload or the last sheet step is done.');
  uploading = 'sheet';
  try {
    const { email, env } = await here().chat.accountInUse();
    return await work({ email, env, workDir: path.join(DATA, 'uploads') });
  } finally {
    uploading = false;
    announce({ type: 'bugs' });
  }
}

const prompts = await createPrompts({ dataDir: DATA });

const chatActions = {
  async bugs() {
    const email = await here().chat.accountInUse().then((a) => a.email, () => '');
    return { bugs: bugs.list(), uploading: uploading === true, links: await google.places(email) };
  },
  'bugs-upload': (body) => uploadBugs(body),
  'sheet-look': (body) => withSheet((account) => google.look(body, account)),
  'sheet-use': (body) => withSheet((account) => google.use(body, account)),
  'sheet-new': (body) => withSheet((account) => google.make(body, account)),
  'sheet-images': (body) => withSheet((account) => google.images(body, account)),
  'bugs-clear': (body) => bugs.clearUploaded(Array.isArray(body.ids) ? body.ids : []),
  'bug-delete': (body) => bugs.remove(String(body.id || '')),
  prompts: () => prompts.list(),
  'prompt-save': (body) => prompts.save(body),
  'prompt-delete': (body) => prompts.remove(body),
  send: (body) => here().chat.send(body),
  continue: () => here().chat.resume(),
  stop: () => here().chat.stop('user'),
  pause: () => here().chat.stop('pause'),
  reset: () => here().chat.reset(),
  connect: () => here().chat.connect(),
  disconnect: () => here().chat.disconnect(),
  cancel: () => here().chat.cancel(),
  sessions: () => here().chat.sessions(),
  'session-use': (body) => here().chat.carryOn(String(body.id || '')),
  'account-add': () => here().chat.addAccount(),
  'account-use': (body) => here().chat.useAccount(String(body.id || '')),
  'account-remove': (body) => here().chat.removeAccount(String(body.id || '')),
  // A picture of the page on screen, to attach to a message.
  async view() {
    const shot = await cdp((send) => send('Page.captureScreenshot', { format: 'jpeg', quality: 85 }));
    return { image: `data:image/jpeg;base64,${shot.data}` };
  },
};

// What the menu bar panel shows of one sandbox.
async function panelOf(box) {
  const tab = box.slot && await within(box, activeTab).catch(() => null);
  return { ...box.chat.panel(), ready: !!tab, title: tab ? tab.title || tab.url : '' };
}

async function handleChat(req, res, pathname) {
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') {
    json(res, 403, { error: 'Forbidden' });
    return;
  }
  const name = pathname.slice('/api/chat/'.length);

  if (req.method === 'GET' && name === 'events') {
    here().chat.watch(req, res);
    return;
  }
  // For the menu bar panel.
  if (req.method === 'GET' && name === 'panel') {
    json(res, 200, await panelOf(here()));
    return;
  }
  // The same for every sandbox that is open, for its switcher.
  if (req.method === 'GET' && name === 'panels') {
    const [{ slots }, shortcuts] = await Promise.all([lookAtSlots(), loadShortcuts()]);
    const main = here().volume;
    const running = slots.filter((s) => s.state === 'running');
    for (const s of running) boxOf(s.volume).slot = s.slot; // not known yet just after the helper starts
    const open = running.map((s) => s.volume);
    const list = await Promise.all((open.length ? open : [main]).map(async (volume) => {
      const mine = shortcuts.filter((s) => volumeOf(s) === volume); // several when they share a login
      return { id: mine[0]?.id || '', name: mine.map((s) => s.name).join(', ') || 'Main browser', ...await panelOf(await withChat(boxOf(volume))) };
    }));
    json(res, 200, { boxes: list });
    return;
  }
  if (req.method === 'GET' && name === 'shot') {
    const shot = await cdp((send) => send('Page.captureScreenshot', { format: 'jpeg', quality: 60 }));
    res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' });
    res.end(Buffer.from(shot.data, 'base64'));
    return;
  }
  if (req.method === 'GET' && name.startsWith('bug-image/')) {
    const [, id, which = ''] = /^(\w+)(?:-(original))?$/.exec(name.slice('bug-image/'.length)) || [];
    const has = (b) => (which ? b.original === 'seen' : b.shot);
    const bytes = bugs.list().some((b) => b.id === id && has(b)) && await readFile(bugs.shotOf(id, which)).catch(() => null);
    if (!bytes) {
      json(res, 404, { error: 'That image is gone.' });
      return;
    }
    res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(bytes);
    return;
  }
  if (req.method === 'GET' && name.startsWith('image/')) {
    const image = await here().chat.image(name.slice('image/'.length));
    if (!image) {
      json(res, 404, { error: 'That image is gone.' });
      return;
    }
    res.writeHead(200, { 'Content-Type': image.type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(image.bytes);
    return;
  }
  const isJson = (req.headers['content-type'] || '').startsWith('application/json');
  if (req.method === 'POST' && isJson && Object.hasOwn(chatActions, name)) {
    const result = (await chatActions[name](await readBody(req, 36_000_000))) || {};
    json(res, 200, { ok: true, ...result });
    return;
  }
  json(res, 404, { error: 'Unknown action' });
}

// What a website with permission may do: ask, stop and start over. Accounts,
// earlier sessions, bugs, uploads and images stay on the control page.
const SITE_CHAT = new Set(['prompts', 'send', 'continue', 'stop', 'pause', 'reset', 'connect', 'cancel']);

// The chat as a website sees it: no email, organization, accounts or images.
function forSite(message) {
  if (message.type === 'bugs') return null;
  const item = ({ id, kind, text, state, tone }) => ({ id, kind, text, state, tone });
  const shown = { ...message };
  if (message.account) shown.account = { state: message.account.state, plan: message.account.plan, model: message.account.model };
  if (message.item) shown.item = item(message.item);
  if (message.items) shown.items = message.items.map(item);
  return shown;
}

async function handleSiteChat(req, res, name, origin) {
  if (!(await mayPrompt(req, origin))) {
    json(res, 403, { error: 'Prompts are not allowed from this website. Turn them on at the control page.' });
    return;
  }
  if (req.method === 'GET' && name === 'events') {
    siteFeeds.set(res, fingerprint(bearer(req)));
    res.on('close', () => siteFeeds.delete(res));
    here().chat.watch(req, res, forSite);
    return;
  }
  const isJson = (req.headers['content-type'] || '').startsWith('application/json');
  if (req.method === 'POST' && isJson && SITE_CHAT.has(name)) {
    const body = await readBody(req);
    // Text only: images are attached on the control page.
    const result = (await chatActions[name](name === 'send' ? { text: body.text } : {})) || {};
    json(res, 200, { ok: true, ...result });
    return;
  }
  json(res, 404, { error: 'Unknown action' });
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    for (const box of boxes.values()) box.chat?.killNow();
    process.exit(0);
  });
}

function allowSite(res, origin) {
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
}

// Requests from a paired website (see "Pairing a website").
async function handleSite(req, res, pathname, origin) {
  allowSite(res, origin);

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Methods': 'GET, POST',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Max-Age': '600',
      // Lets Chrome's local-network check pass for a site served from the web.
      ...(req.headers['access-control-request-private-network'] ? { 'Access-Control-Allow-Private-Network': 'true' } : {}),
    });
    res.end();
    return;
  }

  const paired = await isPaired(req, origin);

  if (req.method === 'GET' && pathname === '/api/hello') {
    json(res, 200, { app: 'shadow-browser', version: 1, paired });
    return;
  }

  const isJsonPost = req.method === 'POST' && (req.headers['content-type'] || '').startsWith('application/json');

  if (isJsonPost && pathname === '/api/pair') {
    const body = await readBody(req);
    json(res, 200, { ok: true, token: await pair(origin, body.code) });
    return;
  }

  if (!paired) {
    json(res, 401, { error: 'Not paired. Enter the code from the control page.' });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/status') {
    json(res, 200, { ...(await status()), prompts: await mayPrompt(req, origin) });
    return;
  }

  if (pathname.startsWith('/api/chat/')) {
    await handleSiteChat(req, res, pathname.slice('/api/chat/'.length), origin);
    return;
  }

  if (isJsonPost && pathname === '/api/unpair') {
    await unpair(req, origin);
    json(res, 200, { ok: true });
    return;
  }

  const name = pathname.slice('/api/'.length);
  if (isJsonPost && pathname.startsWith('/api/') && Object.hasOwn(actions, name) && !SELF_ONLY.has(name)) {
    const result = (await actions[name](await readBody(req))) || {};
    json(res, 200, { ok: true, ...result });
    return;
  }

  json(res, 404, { error: 'Unknown action' });
}

// Read once, so the page always matches the helper that serves it. Restart the
// helper to see a changed page.
const page = await readFile(PAGE);
// The Motion Canvas eye on it: its player and its scene, built from website/animation.
const motion = {};
for (const name of ['player.js', 'eye.js']) motion[`/motion/${name}`] = await readFile(path.join(DIR, 'public', 'motion', name)).catch(() => null);

const server = http.createServer(async (req, res) => {
  // Only answer requests that really come from this page on this Mac.
  if (!ALLOWED_HOSTS.has(req.headers.host || '')) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  const { pathname, searchParams } = new URL(req.url, `http://${req.headers.host}`);
  const origin = req.headers.origin;

  try {
    if (pathname.startsWith('/api/')) {
      const site = !!origin && SITE_ORIGINS.has(origin);
      const box = await withChat(await boxFor(site ? '' : searchParams.get('box'), pathname));
      if (searchParams.has('box')) box.seen = Date.now();
      await within(box, () => answer(req, res, pathname, origin), site);
      return;
    }
    await answer(req, res, pathname, origin);
  } catch (err) {
    json(res, err.status || 500, { error: err.message || 'Something went wrong.' });
  }
});

// Which sandbox a request is about. Without one it is the first browser, or
// for the menu bar panel, the one where Claude is working.
async function boxFor(id, pathname) {
  const shortcut = id && (await loadShortcuts()).find((s) => s.id === id);
  if (shortcut) return boxOf(volumeOf(shortcut));
  // Never act on another sandbox because the one asked for was deleted.
  if (id && pathname !== '/api/status') throw userError('That sandbox no longer exists.');
  if (/^\/api\/chat\/(panel|shot|pause|continue)$/.test(pathname)) { // a panel built before it had a switcher
    const busy = [...boxes.values()].find((b) => b.chat?.status() === 'running') || [...boxes.values()].find((b) => b.chat?.status() === 'paused' && b.slot);
    if (busy) return busy;
  }
  return boxOf(await mainVolume());
}

async function answer(req, res, pathname, origin) {
  // A connecting website: its own rules, and a pairing code first.
  if (origin && SITE_ORIGINS.has(origin) && pathname.startsWith('/api/')) {
    await handleSite(req, res, pathname, origin);
    return;
  }
  // Any other website is turned away.
  if (origin && !ALLOWED_ORIGINS.has(origin)) {
    json(res, 403, { error: 'Forbidden' });
    return;
  }

  if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
    });
    res.end(page);
    return;
  }

  if (req.method === 'GET' && Object.hasOwn(motion, pathname) && motion[pathname]) {
    res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    res.end(motion[pathname]);
    return;
  }

  if (req.method === 'GET' && pathname === '/api/status') {
    const site = req.headers['sec-fetch-site'];
    json(res, 200, await status({ forSelf: !site || site === 'same-origin' || site === 'none' }));
    return;
  }

  if (pathname.startsWith('/api/chat/')) {
    await handleChat(req, res, pathname);
    return;
  }

  if (req.method === 'POST' && pathname.startsWith('/api/')) {
    const isJson = (req.headers['content-type'] || '').startsWith('application/json');
    if (!isJson) {
      json(res, 403, { error: 'Forbidden' });
      return;
    }
    const action = Object.hasOwn(actions, pathname.slice('/api/'.length))
      ? actions[pathname.slice('/api/'.length)]
      : null;
    if (!action) {
      json(res, 404, { error: 'Unknown action' });
      return;
    }
    const result = (await action(await readBody(req))) || {};
    json(res, 200, { ok: true, ...result });
    return;
  }

  res.writeHead(404).end('Not found');
}

// ---------- Running in the background (macOS) ----------

const LABEL = 'com.shadowbrowser.helper';
const PLIST = path.join(os.homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);
const MENU_LABEL = 'com.shadowbrowser.menu';
const MENU_PLIST = path.join(os.homedir(), 'Library', 'LaunchAgents', `${MENU_LABEL}.plist`);
const LOG = path.join(os.homedir(), 'Library', 'Logs', 'shadow-browser.log');

function sh(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout).trim(), err: String(stderr).trim() }));
  });
}

const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Start a login service, replacing an older copy. macOS removes the old one in
// its own time and refuses the new one until then, so wait for that.
async function startService(domain, label, plist) {
  await sh('launchctl', ['bootout', `${domain}/${label}`]);
  for (let i = 0; i < 40 && (await sh('launchctl', ['print', `${domain}/${label}`])).ok; i++) await wait(250);
  let r;
  for (let i = 0; i < 5; i++) {
    r = await sh('launchctl', ['bootstrap', domain, plist]);
    if (r.ok) return;
    await wait(1000);
  }
  throw new Error(r.err);
}

// Homebrew keeps each Node version in its own folder and deletes old ones, so
// use the lasting link to this Node when there is one.
async function lastingNode() {
  const real = await realpath(process.execPath);
  const found = (await sh('/bin/sh', ['-lc', 'command -v node'])).out;
  for (const link of ['/opt/homebrew/bin/node', '/usr/local/bin/node', found]) {
    if (link && (await realpath(link).catch(() => '')) === real) return link;
  }
  return process.execPath;
}

async function install() {
  if (process.platform !== 'darwin') throw new Error('Background install is only for macOS. Run "node server.mjs" instead.');
  const dockerPath = (await sh('/bin/sh', ['-lc', 'command -v docker'])).out;
  if (!dockerPath) throw new Error('Docker was not found. Install Docker Desktop first.');

  // A login service gets a bare PATH, so hand it the folders docker lives in.
  const pathDirs = [path.dirname(dockerPath), '/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>${xml(await lastingNode())}</string><string>${xml(fileURLToPath(import.meta.url))}</string></array>
  <key>WorkingDirectory</key><string>${xml(DIR)}</string>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>${xml([...new Set(pathDirs)].join(':'))}</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${xml(LOG)}</string>
  <key>StandardErrorPath</key><string>${xml(LOG)}</string>
</dict>
</plist>
`;
  await mkdir(path.dirname(PLIST), { recursive: true });
  await mkdir(path.dirname(LOG), { recursive: true });
  await writeFile(PLIST, plist);
  const domain = `gui/${process.getuid()}`;
  await startService(domain, LABEL, PLIST).catch((err) => {
    throw new Error(`Could not start the background helper: ${err.message}`);
  });
  console.log('Installed. The helper now runs in the background and starts when you log in.');
  try {
    await installPanel(domain);
    console.log('The menu bar panel starts when you log in too.');
  } catch (err) {
    console.log(`The menu bar panel was not set up: ${err.message}`); // the helper works without it
  }
  console.log(`Your pairing code is on the control page: http://localhost:${PORT}`);
  console.log(`Messages go to ${LOG}`);
}

// No KeepAlive here: when you quit the panel, it stays closed until next login.
async function installPanel(domain) {
  const binary = await buildPanel();
  await writeFile(MENU_PLIST, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${MENU_LABEL}</string>
  <key>ProgramArguments</key><array><string>${xml(binary)}</string></array>
  <key>RunAtLoad</key><true/>
  <key>LimitLoadToSessionType</key><string>Aqua</string>
</dict>
</plist>
`);
  await sh('pkill', ['-f', binary]); // a copy opened by hand
  await startService(domain, MENU_LABEL, MENU_PLIST);
}

async function uninstall() {
  await sh('launchctl', ['bootout', `gui/${process.getuid()}/${MENU_LABEL}`]);
  await unlink(MENU_PLIST).catch(() => {});
  await sh('launchctl', ['bootout', `gui/${process.getuid()}/${LABEL}`]);
  await unlink(PLIST).catch(() => {});
  console.log('Removed. The helper and the menu bar panel no longer run in the background.');
}

// Build the menu bar panel from source. Nothing is downloaded.
async function buildPanel() {
  if (process.platform !== 'darwin') throw new Error('The menu bar panel is only for macOS.');
  const app = path.join(DATA, 'Shadow Browser.app');
  const binary = path.join(app, 'Contents', 'MacOS', 'ShadowBrowserMenu');
  await mkdir(path.dirname(binary), { recursive: true });
  await writeFile(path.join(app, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>com.shadowbrowser.menu</string>
  <key>CFBundleName</key><string>Shadow Browser</string>
  <key>CFBundleExecutable</key><string>ShadowBrowserMenu</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>LSUIElement</key><true/>
  <key>ShadowPort</key><integer>${PORT}</integer>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict>
</plist>
`);
  console.log('Building the menu bar panel...');
  const built = await sh('xcrun', ['swiftc', '-O', '-swift-version', '5', '-parse-as-library', '-o', `${binary}.new`, path.join(DIR, 'menubar', 'ShadowBrowserMenu.swift')]);
  if (!built.ok) throw new Error(`Could not build it. If the tools are missing, run "xcode-select --install".\n${built.err}`);
  await rename(`${binary}.new`, binary);
  const signed = await sh('codesign', ['--force', '--sign', '-', app]);
  if (!signed.ok) throw new Error(signed.err);
  return binary;
}

async function menubar() {
  const binary = await buildPanel();
  if (process.argv[3] === '--no-open') return;
  await sh('pkill', ['-f', binary]); // an older copy of this same panel
  await wait(500);
  // When it starts at login, macOS only runs the build it was registered with,
  // so register the new one.
  if (existsSync(MENU_PLIST)) {
    await startService(`gui/${process.getuid()}`, MENU_LABEL, MENU_PLIST);
    console.log('Updated: look for the eye in the menu bar.');
    return;
  }
  const opened = await sh('open', [path.resolve(binary, '..', '..', '..')]);
  if (!opened.ok) throw new Error(opened.err);
  console.log('Open: look for the eye in the menu bar.');
}

const command = process.argv[2];
if (command === 'install' || command === 'uninstall' || command === 'menubar') {
  try {
    await { install, uninstall, menubar }[command]();
    process.exit(0);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
} else if (command) {
  console.error(`Unknown command "${command}". Use: node server.mjs [install | uninstall | menubar]`);
  process.exit(1);
}

await migrateConfig();

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use: the helper is probably running already (in the background or another Terminal).`);
  } else {
    console.error(err.message);
  }
  process.exit(1);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Shadow Browser control page: http://localhost:${PORT}`);
  console.log(`Pairing code for the website: ${pairCode}`);
});
