// Reading and saving the small JSON files the helper keeps.

import { copyFile, readFile, rename, writeFile } from 'node:fs/promises';

const told = new Set(); // some files are read every second: say it once

// `fallback` when there is no such file. One that cannot be read is copied
// first, because the next save would write over it.
export async function readJson(file, fallback) {
  let text;
  try {
    text = await readFile(file, 'utf8');
    return JSON.parse(text);
  } catch (err) {
    if (err.code !== 'ENOENT' && !told.has(file)) {
      told.add(file);
      console.error(`Could not read ${file}: ${err.message}`);
      if (text?.trim()) await copyFile(file, `${file}.unreadable`).catch(() => {});
    }
    return fallback;
  }
}

// Written next to the file and then swapped in, so nobody ever reads half of it
// and a crash in the middle leaves the old one.
export async function saveJson(file, value, space) {
  await writeFile(`${file}.tmp`, `${JSON.stringify(value, null, space)}\n`, { mode: 0o600 });
  await rename(`${file}.tmp`, file);
  told.delete(file);
}
