import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaults, save } from '../src/state.mjs';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const phone = { token: '123456:' + 'x'.repeat(30), chatId: 89491, username: 'test_bot' };
const paired = { ...defaults, phone, desktop: false, mode: 'reply' };

// Preload a fake transport before the executable imports any other modules.
const preload = `
  globalThis.fetch = async (url, {body}) => {
    if (process.env.TEST_RESPONSE === 'fail') throw new Error(url);
    const { chat_id } = JSON.parse(body);
    if (chat_id && chat_id !== 89491) throw new Error('unexpected chat');
    let result;
    switch (url.split('/').at(-1)) {
      case 'sendMessage': result = { message_id: 7 }; break;
      case 'getUpdates': result = [{ update_id: 1, message: {
        from: { is_bot: false, id: 89491 }, chat: { id: 89491, type: 'private' },
        reply_to_message: { message_id: 7 }, text: process.env.TEST_RESPONSE,
      } }]; break;
      case 'editMessageText': result = true; break;
      default: throw new Error('unexpected API call');
    }
    return { json: async () => ({ ok: true, result }) };
  }
`;

function fixture(t, response = 'ok') {
  const home = mkdtempSync(join(tmpdir(), 'nudge-cli-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { ...process.env, HOME: home, USERPROFILE: home, TEST_RESPONSE: response };
  delete env.CLAUDE_CONFIG_DIR;
  delete env.CODEX_HOME;
  delete env.GEMINI_CLI_HOME;
  delete env.NODE_OPTIONS;
  const run = (...args) => {
    const result = spawnSync(process.execPath, [
      '--import', 'data:text/javascript,' + encodeURIComponent(preload), cli, ...args,
    ], { cwd: home, env, encoding: 'utf8', timeout: 8000 });
    assert.ifError(result.error);
    assert.doesNotMatch(result.stdout + result.stderr, new RegExp(phone.token));
    return result;
  };
  return { home, run };
}

test('help and invalid arguments cannot reveal token values or start configuration', t => {
  const { home, run } = fixture(t);
  assert.match(run('--help').stdout, /nudge ask/);
  for (const args of [['setup', phone.token], ['enable', phone.token], ['ask', phone.token], [phone.token]]) {
    const result = run(...args);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
  }
  assert.equal(existsSync(join(home, '.local')), false);
});

test('enable and disable target individual tools or both while status hides pairing details', t => {
  const { home, run } = fixture(t);
  save(paired, home);
  assert.equal(run('enable', 'claude').status, 0);
  assert.equal(existsSync(join(home, '.codex')), false);
  assert.ok(existsSync(join(home, '.local/share/nudge/src/hook.mjs')));
  assert.match(run('enable', 'all').stdout, /\/hooks/);
  const status = run('status').stdout;
  assert.match(status, /claude hooks installed/);
  assert.match(status, /codex hooks installed/);
  assert.match(status, /Telegram replies on/);
  assert.doesNotMatch(status, /89491|test_bot/);
  assert.equal(run('disable', 'codex').status, 0);
  assert.ok(JSON.parse(readFileSync(join(home, '.claude/settings.json'))).hooks);
  assert.equal(run('disable').status, 0);
  assert.equal(JSON.parse(readFileSync(join(home, '.claude/settings.json'))).hooks, undefined);
  assert.equal(JSON.parse(readFileSync(join(home, '.codex/hooks.json'))).hooks, undefined);
});

test('ask emits just the phone answer and treats shell-like text as plain data', t => {
  const answer = '$(touch marker) && done';
  const { home, run } = fixture(t, answer);
  save(paired, home);
  const result = run('ask', 'Which branch?');
  assert.equal(result.status, 0);
  assert.equal(result.stdout, answer + '\n');
  assert.equal(result.stderr, '');
  assert.equal(existsSync(join(home, 'marker')), false);
});

test('unpaired, reminder mode and offline questions exit nonzero without stdout', t => {
  const { home, run } = fixture(t, 'fail');
  for (const settings of [
    { ...defaults, desktop: false }, { ...paired, mode: 'remind' }, paired,
  ]) {
    save(settings, home);
    const result = run('ask', 'Which branch?');
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Telegram/);
  }
  assert.match(run('test').stderr, /reach Telegram/);
});

test('test and remind require a destination and use the configured phone', t => {
  const { home, run } = fixture(t);
  save({ ...defaults, desktop: false }, home);
  assert.equal(run('test').status, 1);
  assert.equal(run('remind').status, 1);
  save(paired, home);
  assert.match(run('test').stdout, /Telegram accepted/);
  assert.equal(run('remind').status, 0);
});
