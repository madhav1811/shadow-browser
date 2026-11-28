#!/usr/bin/env node
// Shadow Browser control page.
// A tiny helper that serves the page and runs the buttons (start, stop,
// go to a link). It listens on this Mac only and needs nothing installed
// beyond Node.js and Docker.

import http from 'node:http';
import { execFile } from 'node:child_process';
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

// ---------- Browser control ----------

async function pageTarget() {
  const r = await fetch(`${CDP}/json/list`, { signal: AbortSignal.timeout(1500) });
  const list = await r.json();
  return list.find((t) => t.type === 'page') || null;
}

// Send one or more commands to the tab that is showing.
async function cdp(commands) {
  const target = await pageTarget();
  if (!target) throw new Error('The hidden browser has no open tab.');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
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
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const myId = ++id;
      const timer = setTimeout(() => reject(new Error('The hidden browser did not answer.')), 8000);
      waiting.set(myId, (msg) => {
        clearTimeout(timer);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      });
      ws.send(JSON.stringify({ id: myId, method, params }));
    });
  try {
    return await commands(send);
  } finally {
    ws.close();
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

async function navigate(input) {
  const url = cleanUrl(input);
  const target = await pageTarget();
  if (!target) {
    // Every tab was closed: open a fresh one.
    await fetch(`${CDP}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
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

// ---------- Status ----------

async function status() {
  const [state, config] = await Promise.all([containerState(), readConfig()]);
  const result = { state, ready: false, url: '', title: '', sandboxUrl: config.sandboxUrl || '' };
  if (state !== 'running') return result;
  try {
    const target = await pageTarget();
    result.ready = true;
    if (target) {
      result.url = target.url;
      result.title = target.title;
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
    return { url: await navigate(body.url) };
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
  async sandbox() {
    const { sandboxUrl } = await readConfig();
    if (!sandboxUrl) throw new Error('No sandbox link saved yet.');
    return { url: await navigate(sandboxUrl) };
  },
  async config(body) {
    const sandboxUrl = body.sandboxUrl ? cleanUrl(body.sandboxUrl) : '';
    await writeFile(CONFIG, JSON.stringify({ ...(await readConfig()), sandboxUrl }, null, 2) + '\n');
    return { sandboxUrl };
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
      const action = actions[pathname.slice('/api/'.length)];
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

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Shadow Browser control page: http://localhost:${PORT}`);
});
