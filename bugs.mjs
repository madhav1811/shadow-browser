// Bugs that Claude found, waiting for the user to look them over. Kept in the
// data folder on this Mac; nothing is uploaded until the user says so.

import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { readJson, saveJson } from './files.mjs';

const MAX_BUGS = 300;
const MAX_AT_ONCE = 30;
const BLOCK = /```bugs\s*\n([\s\S]*?)```/g;
const userError = (message) => Object.assign(new Error(message), { status: 400 });
const clip = (value, max) => {
  const text = String(Array.isArray(value) ? value.join('\n') : value ?? '').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

// Takes the list of bugs out of a reply: { words, bugs }. A list that cannot be
// read stays in the text, so nothing Claude found is lost.
export function splitBugs(text) {
  const bugs = [];
  const words = text.replace(BLOCK, (whole, json) => {
    try {
      const list = JSON.parse(json);
      if (!Array.isArray(list) || !list.every((b) => b && typeof b === 'object' && b.title)) return whole;
      bugs.push(...list);
      return '';
    } catch {
      return whole;
    }
  });
  return { words: words.trim(), bugs: bugs.slice(0, MAX_AT_ONCE) };
}

export async function createBugs({ dataDir, changed }) {
  const file = path.join(dataDir, 'bugs.json');
  const shotDir = path.join(dataDir, 'bugs');
  // which: '' for the site under test, 'original' for the site it copies
  const shotOf = (id, which = '') => path.join(shotDir, `${id}${which && `-${which}`}.png`);
  const dropShots = (id) => Promise.all(['', 'original'].map((w) => rm(shotOf(id, w), { force: true })));
  const saved = await readJson(file, []);
  let bugs = Array.isArray(saved) ? saved : [];

  let saving = Promise.resolve();
  function store(next) {
    bugs = next;
    const result = saving.then(() => saveJson(file, next, 2));
    saving = result.catch(() => {});
    changed();
    return result;
  }
  const find = (id) => bugs.find((b) => b.id === id);

  return {
    list: () => bugs,
    shotOf,

    // `folders`: where Claude's screenshots may be.
    async add(found, { sandbox, box = '', folders }) {
      await mkdir(shotDir, { recursive: true, mode: 0o700 });
      const now = new Date();
      const day = new Date(now - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 16).replace('T', ' ');
      const added = [];
      for (const b of found) {
        const id = randomUUID().slice(0, 8);
        const keep = async (file, which) => {
          const name = path.basename(String(file || ''));
          if (!/^[\w.-]+\.png$/i.test(name)) return false;
          for (const folder of folders) {
            if (await copyFile(path.join(folder, name), shotOf(id, which)).then(() => true, () => false)) return true;
          }
          return false;
        };
        const shot = await keep(b.screenshot);
        // 'seen' (there is a picture), 'no-access', or '' for not checked
        const original = b.original === 'no access' ? 'no-access' : await keep(b.originalScreenshot, 'original') ? 'seen' : '';
        added.push({
          id, found: day, sandbox: clip(sandbox, 60), box, shot, original, originalPage: clip(b.originalPage, 1000),
          title: clip(b.title, 200), page: clip(b.page, 1000),
          steps: clip(b.steps, 3000), expected: clip(b.expected, 2000), actual: clip(b.actual, 2000),
        });
      }
      const next = [...bugs, ...added];
      for (const old of next.slice(0, -MAX_BUGS)) await dropShots(old.id);
      await store(next.slice(-MAX_BUGS));
    },

    update: (id, fields) => store(bugs.map((b) => (b.id === id ? { ...b, ...fields } : b))),

    async remove(id) {
      if (!find(id)) throw userError('That bug is no longer in the list.');
      await store(bugs.filter((b) => b.id !== id));
      await dropShots(id);
    },

    async clearUploaded(ids) {
      const gone = bugs.filter((b) => b.uploaded && ids.includes(b.id));
      await store(bugs.filter((b) => !gone.includes(b)));
      for (const b of gone) await dropShots(b.id);
    },
  };
}
