import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, execSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { extraPrompt, extraTools } from '../src/extra-tools.mjs';
import { configureTool, inspectTools } from '../src/install.mjs';
import { defaults, installRuntime, save } from '../src/state.mjs';

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), "nudge O'Neil $HOME "));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

const read = path => JSON.parse(readFileSync(path, 'utf8'));
const runtime = home => join(home, '.local', 'share', 'nudge', 'src', 'hook.mjs');
const existing = {
  gemini: {
    ui: { theme: 'custom' }, hooksConfig: { disabled: ['keep'] },
    hooks: {
      Notification: [{ matcher: 'ToolPermission', hooks: [{ type: 'command', command: 'keep' }] }],
      BeforeTool: [{ matcher: '.*', hooks: [{ type: 'command', command: 'other' }] }],
    },
  },
  cursor: {
    version: 1, hooks: {
      afterAgentResponse: [{ command: 'keep', timeout: 3 }],
      stop: [{ command: 'other', loop_limit: 2 }],
    },
  },
};

for (const tool of ['gemini', 'cursor']) {
  const gemini = tool === 'gemini';
  const file = home => join(home, '.' + tool, gemini ? 'settings.json' : 'hooks.json');

  test(tool + ' preserves existing settings and installs only reminder hooks', t => {
    const home = fixture(t), path = file(home);
    assert.deepEqual(extraTools[tool].inspect(home), { detected: false, installed: false });
    configureTool(tool, false, home);
    assert.ok(!existsSync(dirname(path)));
    mkdirSync(dirname(path));
    writeFileSync(path, JSON.stringify(existing[tool]));
    assert.deepEqual(inspectTools(home)[tool], { detected: true, installed: false });
    configureTool(tool, true, home);
    const saved = read(path);
    assert.equal(inspectTools(home)[tool].installed, true);
    const entry = gemini ? saved.hooks.Notification[1].hooks[0] : saved.hooks.afterAgentResponse[1];
    assert.ok(entry.command.includes(process.execPath) && entry.command.endsWith(' ' + tool));
    if (gemini) {
      assert.equal(entry.type, 'command');
      assert.equal(entry.timeout, 20_000);
      assert.equal(saved.hooks.AfterAgent[0].hooks[0].command, entry.command);
      assert.deepEqual(Object.keys(saved.hooks), ['Notification', 'BeforeTool', 'AfterAgent']);
    } else {
      assert.equal(entry.timeout, 20);
      assert.equal(saved.version, 1);
      assert.deepEqual(Object.keys(saved.hooks), ['afterAgentResponse', 'stop']);
    }
    if (process.platform !== 'win32') {
      assert.equal(statSync(path).mode & 0o777, 0o600);
      mkdirSync(dirname(runtime(home)), { recursive: true });
      writeFileSync(runtime(home), 'process.stdout.write(JSON.stringify(process.argv.slice(2)))');
      const output = execSync(entry.command, { cwd: home, encoding: 'utf8' });
      assert.deepEqual(JSON.parse(output), [tool]);
    }
    configureTool(tool, true, home);
    assert.deepEqual(read(path), saved);
    configureTool(tool, false, home);
    configureTool(tool, false, home);
    assert.deepEqual(read(path), existing[tool]);
  });

  test(tool + ' repairs moved executables without removing nearby user commands', t => {
    const home = fixture(t), path = file(home);
    configureTool(tool, true, home);
    const saved = read(path);
    if (!gemini) assert.equal(saved.version, 1);
    const group = gemini ? saved.hooks.Notification[0].hooks : saved.hooks.afterAgentResponse;
    const [entry] = group;
    entry.command = entry.command.replace(process.execPath, process.platform === 'win32' ? 'C:\\old\\node.exe' : '/old/node');
    const keep = { ...entry, command: 'keep-this-command' };
    group.push(keep);
    writeFileSync(path, JSON.stringify(saved));
    assert.equal(extraTools[tool].inspect(home).installed, false);
    configureTool(tool, true, home);
    assert.equal(extraTools[tool].inspect(home).installed, true);
    configureTool(tool, false, home);
    assert.deepEqual(read(path), gemini
      ? { hooks: { Notification: [{ hooks: [keep] }] } }
      : { version: 1, hooks: { afterAgentResponse: [keep] } });
  });

  test(tool + ' never replaces malformed or linked settings', t => {
    const home = fixture(t), path = file(home);
    mkdirSync(dirname(path));
    const malformed = gemini ? ['{"hooks":{"Notification":[{}]}}'] :
      ['{"version":2,"hooks":{}}', '{"hooks":{"afterAgentResponse":[{}]}}'];
    for (const bad of ['invalid-private-value', '[]', '{"hooks":false}', ...malformed]) {
      writeFileSync(path, bad);
      assert.equal(extraTools[tool].inspect(home).installed, false);
      for (const enabled of [true, false]) {
        assert.throws(() => configureTool(tool, enabled, home), /^Error: Invalid .* No changes made\.$/);
        assert.equal(readFileSync(path, 'utf8'), bad);
      }
    }
    if (process.platform !== 'win32') {
      const target = join(home, 'private.json');
      writeFileSync(target, '{}');
      rmSync(path);
      symlinkSync(target, path);
      assert.throws(() => configureTool(tool, true, home), /linked/);
      assert.equal(readFileSync(target, 'utf8'), '{}');
    }
  });
}

test('custom config root keeps .gemini under GEMINI_CLI_HOME and runtime under the user home', t => {
  const home = fixture(t), root = join(home, 'profile');
  const url = new URL('../src/install.mjs', import.meta.url).href;
  const script = 'import { configureTool } from ' + JSON.stringify(url) + '; configureTool("gemini", true);';
  execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: home, env: { HOME: home, USERPROFILE: home, GEMINI_CLI_HOME: root },
  });
  const { hooks } = read(join(root, '.gemini', 'settings.json'));
  assert.ok(hooks.AfterAgent[0].hooks[0].command.includes(join('.local', 'share', 'nudge', 'src')));
  assert.ok(!existsSync(join(home, '.gemini')));
});

const permission = { hook_event_name: 'Notification', notification_type: 'ToolPermission', message: 'private command' };
const question = { hook_event_name: 'AfterAgent', prompt_response: 'Which private branch? \n' };
const response = { hook_event_name: 'afterAgentResponse', text: 'Which private branch？' };

test('only tool permission alerts and question-ending responses produce content-free reminders', () => {
  assert.deepEqual(extraPrompt('gemini', permission), { title: 'Gemini CLI needs permission' });
  assert.deepEqual(extraPrompt('gemini', question), { title: 'Gemini CLI needs an answer' });
  assert.deepEqual(extraPrompt('cursor', response), { title: 'Cursor needs an answer' });
  for (const tool of ['gemini', 'cursor']) {
    for (const event of [
      null, {}, { ...permission, notification_type: 'Other' },
      { ...question, stop_hook_active: true }, { ...question, prompt_response: 'Done.' },
      { ...response, text: 'Which? Already resolved.' }, { ...response, text: 123 },
      { hook_event_name: 'afterAgentThought', text: 'Why?' },
      { hook_event_name: 'stop', status: 'completed', text: 'Why?' },
      { hook_event_name: 'BeforeTool', tool_name: 'run_shell_command' },
    ]) assert.equal(extraPrompt(tool, event), null);
  }
  assert.equal(extraPrompt('cursor', question), null);
  assert.equal(extraPrompt('gemini', response), null);
  assert.equal(extraPrompt('unknown', response), null);
});

test('installed reminder hooks return empty JSON without waiting for an answer or sharing the question', t => {
  const home = fixture(t);
  installRuntime(home);
  const phone = { token: '123456:' + 'x'.repeat(30), chatId: 12, username: 'fixture_bot' };
  save({ ...defaults, phone, mode: 'reply', desktop: false }, home);
  const preload = [
    "import { appendFileSync } from 'node:fs';",
    "globalThis.fetch = async (url, { body }) => {",
    "  appendFileSync('sent', JSON.stringify([new URL(url).pathname.split('/').at(-1), JSON.parse(body).text]) + '\\n');",
    "  return Response.json({ ok: true, result: {} });",
    "};",
  ].join('\n');
  for (const [tool, input] of [['gemini', permission], ['gemini', question], ['cursor', response], ['cursor', {}]]) {
    const output = execFileSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(preload),
      runtime(home), tool], {
      cwd: home, env: { HOME: home, USERPROFILE: home }, encoding: 'utf8', timeout: 4000, input: JSON.stringify(input),
    });
    assert.equal(output, '{}\n');
  }
  const sent = readFileSync(join(home, 'sent'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(sent, [
    ['sendMessage', 'Gemini CLI needs permission. Check your laptop to continue.'],
    ['sendMessage', 'Gemini CLI needs an answer. Check your laptop to continue.'],
    ['sendMessage', 'Cursor needs an answer. Check your laptop to continue.'],
  ]);
});
