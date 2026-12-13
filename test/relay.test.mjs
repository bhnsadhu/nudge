import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaults, installRuntime, load, save, settingsDir, takeInbox } from '../src/state.mjs';
import { configureTool } from '../src/install.mjs';
import { customPrompt, promptFor } from '../src/prompts.mjs';
import { route } from '../src/relay.mjs';

const paired = { ...defaults, desktop: false, mode: 'reply', phone: {
  token: '123456:' + 'x'.repeat(30), chatId: 555, username: 'example_bot',
} };
const prompt = customPrompt('Which color?');

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'nudge-test-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  save(paired, home);
  return home;
}

test('only explicit questions can produce an answer, even if the caller asks for permissions', async t => {
  const home = fixture(t);
  const sent = [];
  const call = async (method, args) => sent.push([method, args.text]);
  const event = promptFor('claude', { hook_event_name: 'PermissionRequest', tool_name: 'Bash',
    tool_input: { command: 'sensitive stuff' } });
  assert.equal(await route(event, { home, call }), undefined);
  save({ ...paired, mode: 'remind' }, home);
  assert.equal(await route(prompt, { home, call }), undefined);
  assert.equal(sent.length, 2);
  assert.ok(sent.every(([method, text]) => method === 'sendMessage' &&
    !text.includes('sensitive') && !text.includes('color')));
});

test('a second request gets a reminder instead of consuming the first reply', async t => {
  const home = fixture(t);
  const release = takeInbox(home);
  const calls = [];
  await route(prompt, { home, call: async method => calls.push(method) });
  assert.deepEqual(calls, ['sendMessage']);
  release();
  assert.equal(typeof takeInbox(home), 'function');
});

test('dead poller and connection failure leave the next request usable', async t => {
  const home = fixture(t);
  writeFileSync(join(settingsDir(home), 'inbox.lock'), '2147483646-test');
  await assert.rejects(route(prompt, { home, call: async () => { throw Error('offline'); } }), /offline/);
  assert.equal(typeof takeInbox(home), 'function');
});

test('disconnecting while a question is open prevents any reply from taking effect', async t => {
  const home = fixture(t);
  const call = async method => {
    if (method === 'sendMessage') return { message_id: 1 };
    if (method === 'getUpdates') {
      save(defaults, home);
      return [{ update_id: 9, message: { chat: { type: 'private', id: 555 },
        from: { id: 555, is_bot: false }, text: 'Green', reply_to_message: { message_id: 1 } } }];
    }
  };
  assert.equal(await route(prompt, { home, call }), undefined);
});

test('config is private and local notifications do not include question text', async t => {
  const home = fixture(t);
  save(defaults, home);
  if (process.platform !== 'win32') {
    assert.equal(statSync(settingsDir(home)).mode & 0o777, 0o700);
    assert.equal(statSync(join(settingsDir(home), 'settings.json')).mode & 0o777, 0o600);
  }
  const titles = [];
  await route(prompt, { home, notify: async title => titles.push(title) });
  assert.deepEqual(titles, [prompt.title]);
  assert.deepEqual(load(home), defaults);
});

test('installed hooks run standalone and exit silently on invalid events and unavailable delivery',
  { skip: process.platform === 'win32' }, t => {
    const home = fixture(t);
    installRuntime(home);
    configureTool('codex', true, home);
    const { hooks } = JSON.parse(readFileSync(join(home, '.codex', 'hooks.json')));
    const command = hooks.Stop[0].hooks[0].command;
    const run = input => execSync(command, { encoding: 'utf8', env: { HOME: home }, input, timeout: 3000 });
    save({ ...defaults, desktop: false }, home);
    assert.equal(run('invalid'), '');
    assert.equal(run('{"hook_event_name":"Stop","last_assistant_message":"Passed."}'), '');
    assert.equal(run('{"hook_event_name":"PermissionRequest","tool_name":"Bash"}'), '');
    writeFileSync(join(settingsDir(home), 'settings.json'), '{broken');
    assert.equal(run('{"hook_event_name":"Stop","last_assistant_message":"Ready?"}'), '');
  });
