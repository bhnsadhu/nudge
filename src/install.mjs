import { randomUUID } from 'node:crypto';
import {
  lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const tools = {
  claude: {
    env: 'CLAUDE_CONFIG_DIR',
    file: 'settings.json',
    events: {
      PermissionRequest: {},
      Stop: {},
      Elicitation: { async: true },
      Notification: { matcher: '^agent_needs_input$', async: true },
    },
  },
  codex: {
    env: 'CODEX_HOME',
    file: 'hooks.json',
    events: {
      PermissionRequest: {},
      PreToolUse: { matcher: '^(request_user_input|request_user_input_async)$' },
      Stop: {},
    },
  },
};

function settingsPath(tool, home) {
  const { env, file } = tools[tool];
  const dir = (home === homedir() && process.env[env]) || join(home, '.' + tool);
  if (!isAbsolute(dir)) throw new Error(`Use an absolute path for ${env}.`);
  return join(dir, file);
}

function quote(path, tool) {
  if (process.platform !== 'win32') return "'" + path.replaceAll("'", "'\\''") + "'";
  if (tool === 'claude') return "'" + path.replaceAll("'", "''") + "'";
  // cmd.exe expands environment variables even in double quotes.
  if (/[%!"\r\n]/.test(path)) throw new Error('Unsupported Windows hook path.');
  return '"' + path + '"';
}

function definitions(tool, home) {
  const script = join(home, '.local', 'share', 'nudge', 'src', 'hook.mjs');
  const powershell = process.platform === 'win32' && tool === 'claude';
  const suffix = ` ${quote(script, tool)} ${tool}`;
  const handler = {
    type: 'command',
    ...(powershell && { shell: 'powershell' }),
    command: (powershell ? '& ' : '') + quote(process.execPath, tool) + suffix,
    statusMessage: 'Checking for input with Nudge',
    timeout: 330,
  };
  const groups = Object.entries(tools[tool].events).map(([event, { matcher, async }]) => [
    event, {
      ...(matcher && { matcher }),
      hooks: [async ? { ...handler, async: true } : handler],
    },
  ]);
  // A Node upgrade can change the executable prefix. Match the marker AND
  // the exact script path so reinstalling replaces only our command.
  const previous = join(home, '.local', 'share', 'psst', 'src', 'hook.mjs');
  const owned = entry => entry.type === 'command' && typeof entry.command === 'string' && (
    (entry.statusMessage === handler.statusMessage && entry.command.endsWith(suffix)) ||
    (entry.statusMessage === 'Checking for input with Psst' && entry.command.endsWith(` ${quote(previous, tool)} ${tool}`))
  );
  return { groups, owned };
}

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function readSettings(path, tool) {
  const dir = lstatSync(dirname(path), { throwIfNoEntry: false });
  if (dir && !dir.isDirectory()) throw new Error(`Expected a regular ${tool} config directory.`);
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (!file) return { detected: Boolean(dir), settings: {} };
  if (!file.isFile() || file.nlink > 1) throw new Error(`Refusing to replace a linked or special ${tool} file.`);
  const raw = readFileSync(path, 'utf8');
  let settings;
  try {
    settings = JSON.parse(raw);
  } catch {
    // SyntaxError messages can leak parts of the settings file.
    throw new Error(`Invalid JSON in ${tool} settings. No changes made.`);
  }
  if (!object(settings) || ('hooks' in settings && !object(settings.hooks))) {
    throw new Error(`Invalid ${tool} settings. No changes made.`);
  }
  for (const event of Object.keys(tools[tool].events)) {
    const groups = settings.hooks?.[event];
    if (groups === undefined) continue;
    if (!Array.isArray(groups) || !groups.every(group => object(group)
      && Array.isArray(group.hooks) && group.hooks.every(object))) {
      throw new Error(`Invalid ${event} hooks in ${tool} settings. No changes made.`);
    }
  }
  return { detected: true, settings, raw };
}

export function inspectTools(home = homedir()) {
  const result = {};
  for (const tool of Object.keys(tools)) {
    try {
      const { detected, settings } = readSettings(settingsPath(tool, home), tool);
      const { groups } = definitions(tool, home);
      const installed = groups.every(([event, expected]) =>
        settings.hooks?.[event]?.some(group => isDeepStrictEqual(group, expected)));
      result[tool] = { detected, installed };
    } catch {
      // One broken config must not prevent configuring the other tool.
      result[tool] = { detected: true, installed: false };
    }
  }
  return result;
}

export function configureTool(tool, enabled, home = homedir()) {
  if (!Object.hasOwn(tools, tool) || typeof enabled !== 'boolean') {
    throw new Error('Invalid tool or switch value.');
  }
  const path = settingsPath(tool, home);
  const { settings, raw } = readSettings(path, tool);
  const { groups, owned } = definitions(tool, home);
  const hooks = settings.hooks ?? {};
  let changed = false;
  for (const [event, expected] of groups) {
    const before = hooks[event] ?? [];
    const after = before.flatMap(group => {
      const keep = group.hooks.filter(entry => !owned(entry));
      if (keep.length === group.hooks.length) return [group];
      return keep.length ? [{ ...group, hooks: keep }] : [];
    });
    if (enabled) after.push(expected);
    if (isDeepStrictEqual(before, after)) continue;
    changed = true;
    if (after.length) hooks[event] = after;
    else delete hooks[event];
  }
  if (!changed) return;
  if (Object.keys(hooks).length) settings.hooks = hooks;
  else delete settings.hooks;

  mkdirSync(dirname(path), { mode: 0o700, recursive: true });
  const temp = path + '.' + randomUUID();
  try {
    writeFileSync(temp, JSON.stringify(settings, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    if (readSettings(path, tool).raw !== raw) {
      throw new Error(`${tool} settings changed while saving. Please try again.`);
    }
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}
