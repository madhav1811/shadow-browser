// Bugs that Claude found, waiting for the user to look them over. Kept in the
// data folder on this Mac; nothing is uploaded until the user says so.

import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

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
  const shotOf = (id) => path.join(shotDir, `${id}.png`);
  let bugs = [];
  try {
    const saved = JSON.parse(await readFile(file, 'utf8'));
    if (Array.isArray(saved)) bugs = saved;
  } catch {
    // None yet.
  }

  let saving = Promise.resolve();
  function store(next) {
    bugs = next;
    const text = JSON.stringify(bugs, null, 2);
    const result = saving.then(async () => {
      await writeFile(`${file}.tmp`, text, { mode: 0o600 });
      await rename(`${file}.tmp`, file);
    });
    saving = result.catch(() => {});
    changed();
    return result;
  }
  const find = (id) => bugs.find((b) => b.id === id);

  return {
    list: () => bugs,
    shotOf,

    // `folders`: where Claude's screenshots may be.
    async add(found, { sandbox, folders }) {
      await mkdir(shotDir, { recursive: true, mode: 0o700 });
      const now = new Date();
      const day = new Date(now - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 16).replace('T', ' ');
      const added = [];
      for (const b of found) {
        const id = randomUUID().slice(0, 8);
        let shot = false;
        const name = path.basename(String(b.screenshot || ''));
        if (/^[\w.-]+\.png$/i.test(name)) {
          for (const folder of folders) {
            if (shot) break;
            shot = await copyFile(path.join(folder, name), shotOf(id)).then(() => true, () => false);
          }
        }
        added.push({
          id, found: day, sandbox: clip(sandbox, 60), shot,
          title: clip(b.title, 200), page: clip(b.page, 1000),
          steps: clip(b.steps, 3000), expected: clip(b.expected, 2000), actual: clip(b.actual, 2000),
        });
      }
      const next = [...bugs, ...added];
      for (const old of next.slice(0, -MAX_BUGS)) await rm(shotOf(old.id), { force: true });
      await store(next.slice(-MAX_BUGS));
    },

    update: (id, fields) => store(bugs.map((b) => (b.id === id ? { ...b, ...fields } : b))),

    async remove(id) {
      if (!find(id)) throw userError('That bug is no longer in the list.');
      await store(bugs.filter((b) => b.id !== id));
      await rm(shotOf(id), { force: true });
    },

    async clearUploaded() {
      const gone = bugs.filter((b) => b.uploaded);
      await store(bugs.filter((b) => !b.uploaded));
      for (const b of gone) await rm(shotOf(b.id), { force: true });
    },
  };
}
