import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { hookCommand, hookFile } from './hook-files.mjs';

function settingsPath(tool, home) {
  if (tool === 'cursor') return join(home, '.cursor', 'hooks.json');
  const root = (home === homedir() && process.env.GEMINI_CLI_HOME) || home;
  if (!isAbsolute(root)) throw new Error('Use an absolute path for GEMINI_CLI_HOME.');
  return join(root, '.gemini', 'settings.json');
}

function geminiHooks(tool, home) {
  const { command, suffix } = hookCommand(tool, home);
  // This format measures timeouts in milliseconds.
  const events = ['Notification', 'AfterAgent'];
  const groups = events.map(event => [
    event, { hooks: [{ type: 'command', command, name: 'nudge-' + event, timeout: 20_000 }] },
  ]);
  const owned = entry => entry.type === 'command' && events.some(event => entry.name === 'nudge-' + event) &&
    typeof entry.command === 'string' && entry.command.endsWith(suffix);
  return { groups, owned };
}

function cursorHooks(tool, home) {
  const { command, suffix } = hookCommand(tool, home);
  const groups = [['afterAgentResponse', { command, timeout: 20 }]];
  // Flat entries have no name. Recognize only a quoted Node path and our exact script arguments.
  function owned(entry) {
    if (entry.type && entry.type !== 'command') return false;
    if (entry.command === command) return true;
    if (!entry.command.endsWith(suffix)) return false;
    const executable = entry.command.slice(0, -suffix.length).replaceAll("'\\''", '');
    return /^(?:'\/[^']*\/node(?:js)?'|"[A-Za-z]:\\[^"]*\\node\.exe")$/i.test(executable);
  }
  return { groups, owned, flat: true, version: 1 };
}

export const extraTools = {
  gemini: hookFile('gemini', settingsPath, geminiHooks),
  cursor: hookFile('cursor', settingsPath, cursorHooks),
};

function endsWithQuestion(text) {
  return typeof text === 'string' && /[?？]\s*$/u.test(text);
}

export function extraPrompt(tool, event) {
  if (!event || event.stop_hook_active) return null;
  if (tool === 'gemini') {
    if (event.hook_event_name === 'Notification' && event.notification_type === 'ToolPermission') {
      return { title: 'Gemini CLI needs permission' };
    }
    if (event.hook_event_name === 'AfterAgent' && endsWithQuestion(event.prompt_response)) {
      return { title: 'Gemini CLI needs an answer' };
    }
  }
  if (tool === 'cursor' && event.hook_event_name === 'afterAgentResponse' && endsWithQuestion(event.text)) {
    return { title: 'Cursor needs an answer' };
  }
  return null;
}
