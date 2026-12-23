// Finds earlier Claude Code sessions on this Mac, so the prompt box can carry
// one on. Files are only read here, never changed. They can be very large, so
// only the start and the end of each are looked at.

import { open, readdir, stat } from 'node:fs/promises';
import path from 'node:path';

const SESSION_FILE = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl$/;
const MAX_LISTED = 40;
const MAX_BYTES = 100 * 1024 * 1024;

async function readPart(file, size, bytes, fromEnd) {
  const length = Math.min(size, bytes);
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, fromEnd ? size - length : 0);
    return buffer.toString('utf8').split('\n').flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return []; // cut off at the edge
      }
    });
  } finally {
    await handle.close();
  }
}

// The words of a message a person typed or Claude wrote; '' for anything else.
function wordsOf(row) {
  if (row.isMeta || row.isSidechain || row.isCompactSummary || row.isVisibleInTranscriptOnly) return '';
  if (row.type !== 'user' && row.type !== 'assistant') return '';
  const content = row.message?.content;
  const text = typeof content === 'string' ? content
    : Array.isArray(content) ? content.filter((b) => b.type === 'text').map((b) => b.text).join('\n') : '';
  const words = text.replace(/^\[(Tab on screen|Original site|This chat continues)[^\]]*\]\s*/gm, '').trim();
  return row.type === 'user' && /^(<|\[Request interrupted)/.test(words) ? '' : words;
}

const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

// configDir: the Claude Code settings folder. orgId: the connected account's
// organization; sessions known to belong to another one are left out.
// isOwn: whether a folder is one the prompt box itself runs in.
export async function listSessions({ configDir, orgId, isOwn }) {
  const root = path.join(configDir, 'projects');
  const files = [];
  for (const project of await readdir(root).catch(() => [])) {
    for (const name of await readdir(path.join(root, project)).catch(() => [])) {
      const id = SESSION_FILE.exec(name)?.[1];
      if (!id) continue;
      const file = path.join(root, project, name);
      const info = await stat(file).catch(() => null);
      if (info?.isFile()) files.push({ id, file, size: info.size, at: info.mtimeMs });
    }
  }
  files.sort((a, b) => b.at - a.at);

  const found = [];
  for (const { id, file, size, at } of files) {
    if (found.length >= MAX_LISTED) break;
    const rows = [
      ...await readPart(file, size, 128 * 1024, false).catch(() => []),
      ...await readPart(file, size, 256 * 1024, true).catch(() => []),
    ];
    const owner = rows.findLast((r) => r.type === 'session-owner')?.organizationUuid;
    if (owner && owner !== orgId) continue;
    const cwd = rows.find((r) => r.cwd)?.cwd || '';
    const here = isOwn(cwd);
    // Runs started by scripts are not sessions anyone would look for.
    if (!here && rows.find((r) => r.entrypoint)?.entrypoint?.startsWith('sdk')) continue;
    const first = rows.find((r) => r.type === 'user' && wordsOf(r));
    const title = rows.findLast((r) => r.type === 'custom-title')?.customTitle
      || rows.findLast((r) => r.type === 'ai-title')?.aiTitle
      || (first && wordsOf(first));
    if (!title) continue;
    found.push({
      id, file, size, at,
      title: clip(title.replace(/\s+/g, ' '), 100),
      place: here ? 'Prompt box' : path.basename(cwd) || 'Terminal',
      tooBig: size > MAX_BYTES,
    });
  }
  return found;
}

// The last few messages, to show where the session left off.
export async function lastMessages({ file, size }, count = 6) {
  const rows = await readPart(file, size, 2 * 1024 * 1024, true);
  return rows
    .map((row) => ({ kind: row.type === 'user' ? 'user' : 'text', text: clip(wordsOf(row), 1500) }))
    .filter((m) => m.text)
    .slice(-count);
}
