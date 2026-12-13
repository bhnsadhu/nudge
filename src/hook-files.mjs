import { randomUUID } from 'node:crypto';
import {
  lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

export function hookCommand(tool, home, directory = 'nudge') {
  if (!isAbsolute(home)) throw new Error('Use an absolute home directory for hooks.');
  const powershell = process.platform === 'win32' && (tool === 'claude' || tool === 'gemini');
  function quote(path) {
    if (process.platform !== 'win32') return "'" + path.replaceAll("'", "'\\''") + "'";
    if (powershell) return "'" + path.replaceAll("'", "''") + "'";
    // cmd.exe expands environment variables even in double quotes.
    if (/[%!"\r\n]/.test(path)) throw new Error('Unsupported Windows hook path.');
    return '"' + path + '"';
  }
  const script = join(home, '.local', 'share', directory, 'src', 'hook.mjs');
  const suffix = ' ' + quote(script) + ' ' + tool;
  const command = (powershell ? '& ' : '') + quote(process.execPath) + suffix;
  return { command, suffix, powershell };
}

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function readSettings(path, tool, { groups, flat, version }) {
  const dir = lstatSync(dirname(path), { throwIfNoEntry: false });
  if (dir && !dir.isDirectory()) throw new Error('Expected a regular ' + tool + ' config directory.');
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (!file) return { detected: Boolean(dir), settings: {} };
  if (!file.isFile() || file.nlink > 1) throw new Error('Refusing to replace a linked or special ' + tool + ' file.');
  const raw = readFileSync(path, 'utf8');
  let settings;
  try {
    settings = JSON.parse(raw);
  } catch {
    // SyntaxError messages can leak parts of the settings file.
    throw new Error('Invalid JSON in ' + tool + ' settings. No changes made.');
  }
  if (!object(settings) || ('hooks' in settings && !object(settings.hooks)) ||
      (version && 'version' in settings && settings.version !== version)) {
    throw new Error('Invalid ' + tool + ' settings. No changes made.');
  }
  for (const [event] of groups) {
    const existing = settings.hooks?.[event];
    if (existing === undefined) continue;
    if (!Array.isArray(existing) || !existing.every(group => object(group) &&
        (flat ? typeof group.command === 'string' : Array.isArray(group.hooks) && group.hooks.every(object)))) {
      throw new Error('Invalid ' + event + ' hooks in ' + tool + ' settings. No changes made.');
    }
  }
  return { detected: true, settings, raw };
}

function writeSettings(path, tool, spec, settings, raw) {
  mkdirSync(dirname(path), { mode: 0o700, recursive: true });
  const temp = path + '.' + randomUUID();
  try {
    writeFileSync(temp, JSON.stringify(settings, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    if (readSettings(path, tool, spec).raw !== raw) {
      throw new Error(tool + ' settings changed while saving. Please try again.');
    }
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

// Most settings store an array of groups per event. Flat files list commands directly.
export function hookFile(tool, settingsPath, definitions) {
  function inspect(home = homedir()) {
    try {
      const spec = definitions(tool, home);
      const { detected, settings } = readSettings(settingsPath(tool, home), tool, spec);
      const installed = (!spec.version || settings.version === spec.version) &&
        spec.groups.every(([event, expected]) =>
          settings.hooks?.[event]?.some(group => isDeepStrictEqual(group, expected)));
      return { detected, installed };
    } catch {
      // A broken file must not prevent configuring another tool.
      return { detected: true, installed: false };
    }
  }

  function configure(enabled, home = homedir()) {
    if (typeof enabled !== 'boolean') throw new Error('Invalid switch value.');
    const path = settingsPath(tool, home);
    const spec = definitions(tool, home);
    const { settings, raw } = readSettings(path, tool, spec);
    const hooks = settings.hooks ?? {};
    let changed = false;
    for (const [event, expected] of spec.groups) {
      const before = hooks[event] ?? [];
      const after = before.flatMap(group => {
        if (spec.flat) return spec.owned(group) ? [] : [group];
        const keep = group.hooks.filter(entry => !spec.owned(entry));
        if (keep.length === group.hooks.length) return [group];
        return keep.length ? [{ ...group, hooks: keep }] : [];
      });
      if (enabled) after.push(expected);
      if (isDeepStrictEqual(before, after)) continue;
      changed = true;
      if (after.length) hooks[event] = after;
      else delete hooks[event];
    }
    if (enabled && spec.version && !settings.version) {
      settings.version = spec.version;
      changed = true;
    }
    if (!changed) return;
    if (Object.keys(hooks).length || spec.flat) settings.hooks = hooks;
    else delete settings.hooks;
    writeSettings(path, tool, spec, settings, raw);
  }

  return { inspect, configure };
}
