import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, execSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { configureTool, inspectTools } from '../src/install.mjs';

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), "nudge O'Neil $HOME "));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

const read = file => JSON.parse(readFileSync(file, 'utf8'));

test('inspection and removal leave an empty home untouched', t => {
  const home = fixture(t);
  assert.deepEqual(inspectTools(home), {
    claude: { detected: false, installed: false },
    codex: { detected: false, installed: false },
    gemini: { detected: false, installed: false },
    cursor: { detected: false, installed: false },
  });
  configureTool('claude', false, home);
  assert.equal(existsSync(join(home, '.claude')), false);
  assert.throws(() => configureTool('__proto__', true, home));
  assert.throws(() => configureTool('codex', 'false', home));
});

for (const tool of ['claude', 'codex']) {
  test(tool + ' installs scoped hooks, runs in paths with quotes and restores existing settings', t => {
    const home = fixture(t);
    const file = join(home, '.' + tool, tool === 'claude' ? 'settings.json' : 'hooks.json');
    const existing = {
      description: 'Personal configuration',
      hooks: {
        Stop: [{ hooks: [{ type: 'command', command: 'keep' }] }],
        PostToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: 'save' }] }],
      },
    };
    mkdirSync(dirname(file));
    writeFileSync(file, JSON.stringify(existing));
    assert.deepEqual(inspectTools(home)[tool], { detected: true, installed: false });

    configureTool(tool, true, home);
    const saved = read(file);
    const hooks = saved.hooks;
    assert.equal(inspectTools(home)[tool].installed, true);
    assert.equal(hooks.Stop.length, 2);
    assert.deepEqual(hooks.Stop[0], existing.hooks.Stop[0]);
    const handler = hooks.PermissionRequest[0].hooks[0];
    assert.deepEqual(hooks.Stop[1], { hooks: [handler] });
    assert.equal(handler.timeout, 330);
    assert.equal(handler.async, undefined);
    if (tool === 'claude') {
      assert.equal(hooks.PreToolUse, undefined);
      assert.deepEqual(hooks.Elicitation, [{ hooks: [{ ...handler, async: true }] }]);
      assert.deepEqual(hooks.Notification, [{
        matcher: '^agent_needs_input$', hooks: [{ ...handler, async: true }],
      }]);
    } else {
      assert.deepEqual(hooks.PreToolUse, [{
        matcher: '^(request_user_input|request_user_input_async)$', hooks: [handler],
      }]);
    }
    if (process.platform !== 'win32') {
      assert.equal(statSync(file).mode & 0o777, 0o600);
      const script = join(home, '.local', 'share', 'nudge', 'src', 'hook.mjs');
      mkdirSync(dirname(script), { recursive: true });
      writeFileSync(script, 'process.stdout.write(JSON.stringify(process.argv.slice(2)))');
      const args = execSync(handler.command, { cwd: home, encoding: 'utf8' });
      assert.deepEqual(JSON.parse(args), [tool]);
    }

    configureTool(tool, true, home);
    assert.deepEqual(read(file), saved);
    configureTool(tool, false, home);
    configureTool(tool, false, home);
    assert.deepEqual(read(file), existing);
    assert.equal(inspectTools(home)[tool].installed, false);
  });
}

test('repair replaces obsolete commands without dropping a user hook in the same group', t => {
  const home = fixture(t);
  const file = join(home, '.codex', 'hooks.json');
  configureTool('codex', true, home);
  const saved = read(file);
  const entry = saved.hooks.Stop[0].hooks[0];
  entry.command = 'old-node' + entry.command.slice(entry.command.indexOf(' '));
  const other = { ...entry, command: 'custom nudge hook.mjs codex' };
  saved.hooks.Stop[0].hooks.push(other);
  delete saved.hooks.PreToolUse;
  writeFileSync(file, JSON.stringify(saved));
  assert.equal(inspectTools(home).codex.installed, false);
  configureTool('codex', true, home);
  assert.equal(inspectTools(home).codex.installed, true);
  configureTool('codex', false, home);
  assert.deepEqual(read(file), { hooks: { Stop: [{ hooks: [other] }] } });
});

test('invalid settings remain byte-for-byte unchanged and do not disable the other tool', t => {
  const home = fixture(t);
  const file = join(home, '.claude', 'settings.json');
  mkdirSync(dirname(file));
  configureTool('codex', true, home);
  for (const bad of ['INVALID PRIVATE', '[]', 'null', '{"hooks":[]}', '{"hooks":{"Stop":[{}]}}']) {
    writeFileSync(file, bad);
    assert.equal(inspectTools(home).codex.installed, true);
    assert.equal(inspectTools(home).claude.installed, false);
    for (const enabled of [true, false]) {
      assert.throws(() => configureTool('claude', enabled, home), /^Error: Invalid .* No changes made\.$/);
    }
    assert.equal(readFileSync(file, 'utf8'), bad);
  }
});

test('refuses to replace linked files and directories', { skip: process.platform === 'win32' }, t => {
  const home = fixture(t);
  const other = join(home, 'other');
  mkdirSync(other);
  symlinkSync(other, join(home, '.codex'));
  assert.throws(() => configureTool('codex', true, home), /directory/);
  const original = join(other, 'settings.json');
  writeFileSync(original, '{}');
  mkdirSync(join(home, '.claude'));
  symlinkSync(original, join(home, '.claude', 'settings.json'));
  assert.throws(() => configureTool('claude', true, home), /linked/);
  assert.equal(readFileSync(original, 'utf8'), '{}');
});

test('default home honors custom config directories', t => {
  const home = fixture(t);
  const claude = join(home, 'first');
  const codex = join(home, 'second');
  const url = new URL('../src/install.mjs', import.meta.url).href;
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { configureTool } from ${JSON.stringify(url)};
    configureTool('claude', true);
    configureTool('codex', true);
  `], {
    env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: claude, CODEX_HOME: codex },
  });
  assert.ok(read(join(claude, 'settings.json')).hooks.Elicitation);
  assert.ok(read(join(codex, 'hooks.json')).hooks.PreToolUse);
});

test('upgrade replaces only matching legacy commands, even if the executable moved', t => {
  const home = fixture(t);
  const path = join(home, '.codex', 'hooks.json');
  configureTool('codex', true, home);
  const old = read(path);
  for (const [group] of Object.values(old.hooks)) {
    const [entry] = group.hooks;
    entry.statusMessage = 'Checking for input with Psst';
    entry.command = entry.command.replace(join('share', 'nudge', 'src'), join('share', 'psst', 'src'))
      .replace(process.execPath, 'previous-node');
  }
  const unrelated = { ...old.hooks.Stop[0].hooks[0], command: 'run-my-own-script' };
  old.hooks.Stop[0].hooks.push(unrelated);
  writeFileSync(path, JSON.stringify(old));
  configureTool('codex', true, home);
  const { hooks } = read(path);
  assert.deepEqual(hooks.Stop[0].hooks, [unrelated]);
  assert.equal(hooks.Stop.length, 2);
  assert.equal(hooks.PermissionRequest.length, 1);
  assert.equal(hooks.PreToolUse.length, 1);
  assert.equal(inspectTools(home).codex.installed, true);
});
