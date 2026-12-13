import {
  chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync,
  rmSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { validPhone, supportsReplies } from './channels.mjs';

export const defaults = { desktop: true, mode: 'remind', wait: 180, phone: null };
export const settingsDir = (home = homedir()) => join(home, '.config', 'nudge');

function privateDir(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!lstatSync(dir).isDirectory()) throw new Error('Nudge requires a regular directory.');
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
      ![60, 180, 300].includes(wait) || (phone !== null && !validPhone(phone)) ||
      (mode === 'reply' && !supportsReplies(phone))) {
    throw new Error('Invalid Nudge settings.');
  }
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
    throw new Error('Check ~/.config/nudge/settings.json for invalid settings.');
  }
}

export function save(settings, home) {
  writePrivate(settingsDir(home), 'settings.json', JSON.stringify(validate(settings), null, 2) + '\n');
}

// npx may evict its cache. Keep the dependency-free hook code in a stable user-owned location.
export function installRuntime(home = homedir()) {
  const dir = join(home, '.local', 'share', 'nudge', 'src');
  for (const file of ['prompts.mjs', 'telegram.mjs', 'discord.mjs', 'slack.mjs', 'link-reply.mjs', 'imessage.mjs',
    'mail.mjs', 'ntfy.mjs', 'extra-tools.mjs', 'hook-files.mjs', 'channels.mjs', 'state.mjs', 'relay.mjs', 'hook.mjs']) {
    writePrivate(dir, file, readFileSync(new URL('./' + file, import.meta.url)));
  }
}

function removeTicket(lock, ticket) {
  try {
    if (ticket) unlinkSync(join(lock, ticket));
    // An intervening owner always has a different ticket in a nonempty directory.
    rmdirSync(lock);
  } catch (err) {
    if (!['ENOENT', 'ENOTDIR', 'ENOTEMPTY', 'EEXIST'].includes(err.code)) throw err;
  }
}

function ownerAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code !== 'ESRCH';
  }
}

function clearDeadOwner(lock) {
  const existing = lstatSync(lock, { throwIfNoEntry: false });
  if (!existing) return true;
  const legacy = existing.isFile();
  if (!legacy && !existing.isDirectory()) return false;
  try {
    const tickets = legacy ? [readFileSync(lock, 'utf8')] : readdirSync(lock);
    if (!tickets.length) {
      removeTicket(lock);
      return true;
    }
    if (tickets.length !== 1) return false;
    const [ticket] = tickets;
    if (!legacy && !/^\d+-[a-f0-9-]{36}$/.test(ticket)) return false;
    const pid = Number(ticket.split('-')[0]);
    if (!Number.isSafeInteger(pid) || pid < 1) {
      if (!legacy || Date.now() - existing.mtimeMs < 340000) return false;
    } else if (ownerAlive(pid)) return false;
    // unlink cannot remove a directory, even if another process upgraded the lock.
    if (legacy) unlinkSync(lock);
    else removeTicket(lock, ticket);
    return true;
  } catch (err) {
    if (err.code === 'ENOENT') return true;
    if (['EISDIR', 'ENOTDIR', 'EPERM'].includes(err.code)) return false;
    throw err;
  }
}

// Only one question can occupy the inbox. Other sessions send reminders.
export function takeInbox(home) {
  const dir = settingsDir(home);
  privateDir(dir);
  const lock = join(dir, 'inbox.lock');
  if (!clearDeadOwner(lock)) return;
  const ticket = process.pid + '-' + randomUUID();
  const staging = join(dir, ticket);
  mkdirSync(staging, { mode: 0o700 });
  try {
    writeFileSync(join(staging, ticket), '', { flag: 'wx', mode: 0o600 });
    // Publish atomically. A rename cannot replace another nonempty directory.
    renameSync(staging, lock);
  } catch (err) {
    rmSync(staging, { recursive: true, force: true });
    if (['EEXIST', 'ENOTEMPTY'].includes(err.code)) return;
    if (['EPERM', 'EACCES'].includes(err.code) && lstatSync(lock, { throwIfNoEntry: false })) return;
    throw err;
  }
  return () => removeTicket(lock, ticket);
}
