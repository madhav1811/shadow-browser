// Saved prompts for the prompt box. Kept in the data folder on this Mac only.

import { randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

const MAX_PROMPTS = 100;
const LOOK_ONLY = 'Only look: do not create, change, save, submit or delete anything.';

// What a new user starts with. They can be edited or deleted like any other.
const STARTERS = [
  {
    name: 'Find broken pages',
    text: `Check the left menu of the page that is open now. Open every item in it, one by one, including items inside collapsed groups. For each page, wait until it has loaded, then note any error message, blank page, missing section or endless loading. Skip links that leave this site. ${LOOK_ONLY}

At the end, list the broken pages with their menu name, their address and what you saw. Then say how many pages you opened, and name any you could not check.`,
  },
  {
    name: 'Check this page',
    text: `Check the page that is open now and stay on it. Try each tab, filter, search box, sort, page control, dropdown and expandable section, and see whether it does what its label says. Open dialogs and menus to look at them, then close them with Cancel. ${LOOK_ONLY}

Try anything that seems broken a second time before you report it. At the end, list what does not work: the control, what you did, what you expected and what happened. Then name anything you did not check.`,
  },
  {
    name: 'Compare regions',
    text: `Compare the page that is open now in two regions: us-east-1 and ap-south-1. Use the region menu to switch, wait until the page has loaded, and look at the same page in both: headings, sections, columns, buttons, menu items, empty-state texts and errors. Different resources or numbers are normal, so do not list them as differences. ${LOOK_ONLY}

At the end, list the differences, saying what each region shows, or say there are none. Then switch back to the region that was open at the start.`,
  },
];

const userError = (message) => Object.assign(new Error(message), { status: 400 });

export async function createPrompts({ dataDir }) {
  const file = path.join(dataDir, 'prompts.json');
  let prompts;
  try {
    prompts = JSON.parse(await readFile(file, 'utf8'));
    if (!Array.isArray(prompts)) throw new Error('not a list');
  } catch (err) {
    // Keep a file that cannot be read, instead of writing over it.
    if (err.code !== 'ENOENT') await rename(file, `${file}.unreadable`).catch(() => {});
    prompts = STARTERS.map((p) => ({ id: randomUUID().slice(0, 8), ...p }));
  }

  let saving = Promise.resolve();
  function store(next) {
    const result = saving.then(async () => {
      await writeFile(`${file}.tmp`, JSON.stringify(next, null, 2), { mode: 0o600 });
      await rename(`${file}.tmp`, file);
    });
    prompts = next;
    saving = result.catch(() => {});
    return result;
  }

  return {
    list: () => ({ prompts }),

    // With an id it changes that prompt, without one it adds a new one.
    async save(body) {
      const text = String(body.text || '').trim();
      const name = String(body.name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
      if (!name) throw userError('Give the prompt a name.');
      if (!text) throw userError('The prompt is empty.');
      if (text.length > 20_000) throw userError('That prompt is too long.');
      if (body.id) {
        if (!prompts.some((p) => p.id === body.id)) throw userError('That prompt no longer exists.');
        await store(prompts.map((p) => (p.id === body.id ? { id: p.id, name, text } : p)));
      } else {
        if (prompts.length >= MAX_PROMPTS) throw userError(`You can save up to ${MAX_PROMPTS} prompts.`);
        await store([...prompts, { id: randomUUID().slice(0, 8), name, text }]);
      }
      return { prompts };
    },

    async remove(body) {
      if (!prompts.some((p) => p.id === body.id)) throw userError('That prompt no longer exists.');
      await store(prompts.filter((p) => p.id !== body.id));
      return { prompts };
    },
  };
}
