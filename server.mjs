#!/usr/bin/env node
// Shadow Browser control page.
// A tiny helper that serves the page and runs the buttons (start, stop,
// go to a link, switch tabs). It listens on this Mac only and needs nothing
// installed beyond Node.js and Docker.

import http from 'node:http';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.SHADOW_UI_PORT || 6090);
const NAME = 'shadow-browser';
const VOLUME = 'shadow-profile';
const CDP = 'http://127.0.0.1:9223';
const CONFIG = path.join(DIR, 'config.local.json');
const PAGE = path.join(DIR, 'public', 'index.html');

const RUN_ARGS = [
  'run', '-d', '--name', NAME, '--hostname', NAME, '--init',
  '-p', '127.0.0.1:9223:9223', '-p', '127.0.0.1:6080:6080',
  '--shm-size=1g', '-v', `${VOLUME}:/data`,
  '--restart', 'unless-stopped', NAME,
];

const ALLOWED_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);
const ALLOWED_ORIGINS = new Set([`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`]);

// ---------- Docker ----------

function docker(...args) {
  return new Promise((resolve) => {
    execFile('docker', args, { timeout: 90_000 }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        out: String(stdout).trim(),
        err: String(stderr).trim() || (err ? err.message : ''),
      });
    });
  });
}

// 'running' | 'stopped' | 'missing' | 'docker-down'
async function containerState() {
  // "container inspect", not plain "inspect": the image has the same name.
  const r = await docker('container', 'inspect', '-f', '{{.State.Status}}', NAME);
  if (r.ok) return r.out === 'running' ? 'running' : 'stopped';
  if (/No such container/i.test(r.err)) return 'missing';
  return 'docker-down';
}

async function startContainer() {
  const state = await containerState();
  if (state === 'docker-down') throw new Error('Docker Desktop is not running. Open it and try again.');
  if (state === 'running') return;
  const r = state === 'missing' ? await docker(...RUN_ARGS) : await docker('start', NAME);
  if (!r.ok) {
    if (/Unable to find image|pull access denied/i.test(r.err)) {
      throw new Error('The shadow-browser image is missing. Run "docker build -t shadow-browser ." in the project folder.');
    }
    throw new Error(r.err || 'Could not start the hidden browser.');
  }
}

// ---------- Talking to the hidden browser ----------

function browserFetch(pathname, options = {}) {
  return fetch(`${CDP}${pathname}`, { signal: AbortSignal.timeout(3000), ...options });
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
const tabOrder = []; // tab ids in the order they first appeared, so the row doesn't jump around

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

const newId = () => randomUUID().slice(0, 8);

async function loadShortcuts() {
  const { shortcuts } = await readConfig();
  return Array.isArray(shortcuts) ? shortcuts : [];
}

async function saveShortcuts(shortcuts) {
  const config = await readConfig();
  delete config.sandboxUrl;
  await writeFile(CONFIG, JSON.stringify({ ...config, shortcuts }, null, 2) + '\n');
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

// ---------- Status ----------

async function status() {
  const [state, shortcuts] = await Promise.all([containerState(), loadShortcuts()]);
  const result = { state, ready: false, url: '', title: '', tabs: [], shortcuts };
  if (state !== 'running') return result;
  try {
    const tabs = await listTabs();
    result.ready = true;
    result.tabs = tabs.map(({ id, title, url, active }) => ({ id, title, url, active }));
    const active = tabs.find((t) => t.active);
    if (active) {
      result.url = active.url;
      result.title = active.title;
    }
  } catch {
    // Container is up but the browser is still starting.
  }
  return result;
}

// ---------- HTTP ----------

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 20_000) reject(new Error('Request too large.'));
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
    await startContainer();
  },
  async stop() {
    const r = await docker('stop', NAME);
    if (!r.ok && !/No such container/i.test(r.err)) throw new Error(r.err);
  },
  async restart() {
    const state = await containerState();
    if (state === 'running') {
      const r = await docker('restart', NAME);
      if (!r.ok) throw new Error(r.err);
    } else {
      await startContainer();
    }
  },
  async wipe() {
    await docker('rm', '-f', NAME);
    const r = await docker('volume', 'rm', VOLUME);
    if (!r.ok && !/no such volume/i.test(r.err)) throw new Error(r.err);
    await startContainer();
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
  async 'shortcut-open'(body) {
    const shortcut = findShortcut(await loadShortcuts(), body.id);
    return { url: await navigate(shortcut.url, { inNewTab: !!body.newTab }) };
  },
  async 'shortcut-add'(body) {
    const url = cleanUrl(body.url);
    const shortcuts = await loadShortcuts();
    const shortcut = { id: newId(), name: cleanName(body.name, url), url };
    await saveShortcuts([...shortcuts, shortcut]);
    return { shortcut };
  },
  async 'shortcut-update'(body) {
    const shortcuts = await loadShortcuts();
    const shortcut = findShortcut(shortcuts, body.id);
    shortcut.url = cleanUrl(body.url);
    shortcut.name = cleanName(body.name, shortcut.url);
    await saveShortcuts(shortcuts);
    return { shortcut };
  },
  async 'shortcut-delete'(body) {
    const shortcuts = await loadShortcuts();
    findShortcut(shortcuts, body.id);
    await saveShortcuts(shortcuts.filter((s) => s.id !== body.id));
  },
};

const server = http.createServer(async (req, res) => {
  // Only answer requests that really come from this page on this Mac.
  if (!ALLOWED_HOSTS.has(req.headers.host || '')) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  const { pathname } = new URL(req.url, `http://${req.headers.host}`);

  try {
    if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      const html = await readFile(PAGE);
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'no-referrer',
      });
      res.end(html);
      return;
    }

    if (req.method === 'GET' && pathname === '/api/status') {
      json(res, 200, await status());
      return;
    }

    if (req.method === 'POST' && pathname.startsWith('/api/')) {
      const origin = req.headers.origin;
      const isJson = (req.headers['content-type'] || '').startsWith('application/json');
      if (!isJson || (origin && !ALLOWED_ORIGINS.has(origin))) {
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
  } catch (err) {
    json(res, 500, { error: err.message || 'Something went wrong.' });
  }
});

await migrateConfig();

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Shadow Browser control page: http://localhost:${PORT}`);
});
