import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { extraTools } from './extra-tools.mjs';
import { hookCommand, hookFile } from './hook-files.mjs';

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

function definitions(tool, home) {
  const { command, suffix, powershell } = hookCommand(tool, home);
  const handler = {
    type: 'command',
    ...(powershell && { shell: 'powershell' }),
    command,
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
  const previous = hookCommand(tool, home, 'psst').suffix;
  const owned = entry => entry.type === 'command' && typeof entry.command === 'string' && (
    (entry.statusMessage === handler.statusMessage && entry.command.endsWith(suffix)) ||
    (entry.statusMessage === 'Checking for input with Psst' && entry.command.endsWith(previous))
  );
  return { groups, owned };
}

const installers = {
  claude: hookFile('claude', settingsPath, definitions),
  codex: hookFile('codex', settingsPath, definitions),
  ...extraTools,
};

export const toolNames = Object.keys(installers);

export function inspectTools(home = homedir()) {
  return Object.fromEntries(toolNames.map(tool => [tool, installers[tool].inspect(home)]));
}

export function configureTool(tool, enabled, home = homedir()) {
  if (!Object.hasOwn(installers, tool) || typeof enabled !== 'boolean') {
    throw new Error('Invalid tool or switch value.');
  }
  return installers[tool].configure(enabled, home);
}
