import {
  chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { homedir } from 'node:os';

export const defaults = { desktop: true, mode: 'remind', wait: 180, phone: null };
export const settingsDir = (home = homedir()) => join(home, '.config', 'psst');

function privateDir(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!lstatSync(dir).isDirectory()) throw new Error('Psst requires a regular directory.');
  if (process.platform !== 'win32') chmodSync(dir, 0o700);
}

function writePrivate(dir, name, data) {
  privateDir(dir);
  const temp = join(dir, randomUUID());
  try {
    writeFileSync(temp, data, { flag: 'wx', mode: 0o600 });
    renameSync(temp, join(dir, name));
  } finally {
    rmSync(temp, { force: true });
  }
}

export function validate({ desktop, mode, wait, phone }) {
  if (typeof desktop !== 'boolean' || !['reply', 'remind'].includes(mode) ||
      ![60, 180, 300].includes(wait) || (phone !== null && (
        !Number.isSafeInteger(phone?.chatId) || phone.chatId <= 0 ||
        typeof phone?.token !== 'string' || !/^[a-zA-Z0-9_]{5,32}$/.test(phone?.username)
      ))) throw new Error('Invalid Psst settings.');
  return { desktop, mode, wait, phone };
}

export function load(home) {
  let raw;
  try {
    raw = readFileSync(join(settingsDir(home), 'settings.json'), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { ...defaults };
    throw error;
  }
  try {
    return validate(JSON.parse(raw));
  } catch {
    throw new Error('Check ~/.config/psst/settings.json for invalid settings.');
  }
}

export function save(settings, home) {
  writePrivate(settingsDir(home), 'settings.json', JSON.stringify(validate(settings), null, 2) + '\n');
}

// npx may evict its cache. Keep the dependency-free hook code in a stable user-owned location.
export function installRuntime(home = homedir()) {
  const dir = join(home, '.local', 'share', 'psst', 'src');
  for (const file of ['prompts.mjs', 'telegram.mjs', 'state.mjs', 'relay.mjs', 'hook.mjs']) {
    writePrivate(dir, file, readFileSync(new URL('./' + file, import.meta.url)));
  }
}

// Telegram supports one poller per bot. Concurrent prompts get an immediate laptop reminder.
export function takeInbox(home) {
  const dir = settingsDir(home);
  privateDir(dir);
  const lock = join(dir, 'inbox.lock');
  const ticket = process.pid + '-' + randomUUID();
  const existing = lstatSync(lock, { throwIfNoEntry: false });
  if (existing) {
    const pid = Number(readFileSync(lock, 'utf8').split('-')[0]);
    if (Date.now() - existing.mtimeMs < 340000) {
      if (!Number.isSafeInteger(pid) || pid < 1) return;
      try { process.kill(pid, 0); return; } catch (err) { if (err.code !== 'ESRCH') return; }
    }
    rmSync(lock, { force: true });
  }
  try {
    writeFileSync(lock, ticket, { flag: 'wx', mode: 0o600 });
  } catch (err) {
    if (err.code === 'EEXIST') return;
    throw err;
  }
  return () => {
    if (readFileSync(lock, 'utf8') === ticket) rmSync(lock, { force: true });
  };
}
