import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ntfy, validateNtfy } from '../src/ntfy.mjs';

const phone = { kind: 'ntfy', topic: 'nudge-' + '0123456789abcdef'.repeat(2) };
const generic = 'Your terminal needs input. Check your laptop to continue.';
const code = 'Your Nudge pairing code is 123456. Enter it on your laptop within five minutes. Keep this code private.';

function fixture() {
  const calls = [];
  const app = ntfy(phone, async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, options, body });
    return Response.json({ id: 'ntfyTest1234', event: 'message', ...body });
  });
  return { app, calls };
}

test('ntfy only accepts the generated topic format and never contacts the service during verification', async () => {
  assert.ok(validateNtfy(phone));
  const { app, calls } = fixture();
  await app.verify();
  assert.deepEqual(calls, []);
  for (const invalid of [null, {}, { ...phone, kind: 'other' },
    ...['nudge', phone.topic.slice(1), phone.topic.slice(0, -1), phone.topic + '1', phone.topic + '\n',
      phone.topic.toUpperCase(), 'nudge-' + 'x'.repeat(32), phone.topic + '/json', [phone.topic]].map(topic => ({ ...phone, topic }))]) {
    assert.equal(validateNtfy(invalid), false);
    const invalidApp = ntfy(invalid, async () => assert.fail('Unexpected request'));
    await assert.rejects(invalidApp.verify(), /topic/);
    await assert.rejects(invalidApp.send(generic), /topic/);
  }
});

test('ntfy posts pairing codes to the HTTPS root without caching or following redirects', async () => {
  const { app, calls } = fixture();
  await app.send(code);
  assert.equal(calls.length, 1);
  const [{ url, options, body }] = calls;
  assert.equal(url, 'https://ntfy.sh/');
  assert.equal(options.method, 'POST');
  assert.equal(options.redirect, 'error');
  assert.ok(options.signal instanceof AbortSignal);
  assert.deepEqual(options.headers, { 'Content-Type': 'application/json', 'X-Cache': 'no' });
  assert.deepEqual(body, { topic: phone.topic, title: 'Nudge', message: code });
});

test('ntfy preserves fixed reminders and never forwards unrecognized prompt text', async () => {
  const { app, calls } = fixture();
  const messages = [
    'Claude Code needs a plan review. Check your laptop to continue.',
    'Codex needs permission. Check your laptop to continue.',
    'Gemini CLI needs an answer. Check your laptop to continue.',
    'Cursor needs your input. Check your laptop to continue.',
    'Your terminal needs an answer. The phone reply window closed. Check your laptop to continue.',
    'Nudge test. Your reminders are connected.', 'Nudge test. Your phone can receive reminders.',
  ];
  for (const text of messages) await app.send(text);
  for (const text of ['Sensitive project question?', generic + '\nSecret', phone.topic, 'Nudge test. Secret']) {
    await app.send(text);
    assert.equal(calls.at(-1).body.message, generic);
  }
  assert.deepEqual(calls.slice(0, messages.length).map(call => call.body.message), messages);
  await app.send(code + '\nPrivate context');
  assert.equal(calls.at(-1).body.message, code);
});

test('ntfy never sends an interactive or cancelled message', async () => {
  const { app, calls } = fixture();
  await assert.rejects(app.send('Question?', true), /reminders only/);
  await app.send(code, false, () => false);
  assert.deepEqual(calls, []);
});

test('ntfy reports failed and unconfirmed posts without retrying or exposing the topic', async () => {
  for (const failure of [
    () => { throw new Error(phone.topic); },
    () => new Response(phone.topic, { status: 403 }),
    () => new Response(phone.topic, { status: 429 }),
    () => new Response(phone.topic),
    () => Response.json({ id: 'wrong', topic: 'other', event: 'message' }),
    () => Response.json({ id: 'wrong', topic: phone.topic, event: 'open' }),
    () => Response.json({ topic: phone.topic, event: 'message' }),
  ]) {
    let count = 0;
    const app = ntfy(phone, async () => { count++; return failure(); });
    await assert.rejects(app.send(generic), error => /ntfy/.test(error.message) && !error.message.includes(phone.topic));
    assert.equal(count, 1);
  }
});
