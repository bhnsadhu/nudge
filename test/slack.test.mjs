import test from 'node:test';
import assert from 'node:assert/strict';
import { slack, validateSlack } from '../src/slack.mjs';

const phone = { kind: 'slack', token: 'xoxb-' + 'x'.repeat(32), userId: 'U123ABC456' };
const dm = { id: 'D069C7QFK', is_im: true, user: phone.userId };
const ts = '1750000000.123450';
const deadline = () => Date.now() + 1000;
const ok = body => Response.json({ ok: true, ...body });
const message = (text, extra) => ({
  type: 'message', user: phone.userId, ts: '1750000000.123451', text, ...extra,
});

function fixture(overrides = {}) {
  const calls = [];
  let code;
  const app = slack(phone, async (url, options) => {
    const { pathname, searchParams } = new URL(url);
    const method = pathname.split('/').at(-1);
    const data = options.body ? JSON.parse(options.body) : Object.fromEntries(searchParams);
    calls.push({ url, method, options, data });
    if (overrides[method]) return overrides[method](data, code);
    if (method === 'conversations.open') return ok({ channel: dm });
    if (method === 'chat.postMessage') {
      code = data.text.match(/P-[A-F0-9]{6}/)?.[0];
      return ok({ channel: dm.id, ts });
    }
    return ok({ messages: [] });
  });
  return { app, calls };
}

test('Slack requires a bot token and a single member ID', () => {
  assert.ok(validateSlack(phone));
  assert.ok(validateSlack({ ...phone, userId: 'W12345678' }));
  for (const bad of [null, {}, ...[
    { userId: 'C123ABC456' }, { userId: phone.userId + ',U99999999' }, { userId: [phone.userId] },
    { kind: 'telegram' }, { token: 'xoxp-' + 'a'.repeat(32) }, { token: phone.token + '\n' },
  ].map(fields => ({ ...phone, ...fields }))]) {
    assert.equal(validateSlack(bad), false);
    assert.throws(() => slack(bad), /Slack/);
  }
});

test('Slack verifies a one-to-one DM without posting and sends plain reminders without polling', async () => {
  const { app, calls } = fixture();
  await app.verify();
  assert.deepEqual(calls.map(call => call.method), ['conversations.open']);
  assert.deepEqual(calls[0].data, { users: phone.userId, return_im: true });
  const id = await app.send('Check your laptop.');
  assert.equal(id, ts);
  assert.equal(await app.reply(id, deadline()), undefined);
  assert.deepEqual(calls.map(call => call.method), ['conversations.open', 'chat.postMessage']);
  assert.deepEqual(calls[1].data, {
    channel: dm.id, text: 'Check your laptop.', mrkdwn: false, parse: 'none',
    unfurl_links: false, unfurl_media: false,
  });
  for (const { url, options } of calls) {
    assert.equal(options.method, 'POST');
    assert.equal(options.headers.Authorization, 'Bearer ' + phone.token);
    assert.equal(options.redirect, 'error');
    assert.match(url, /^https:\/\/slack\.com\/api\//);
    assert.ok(!url.includes(phone.token));
  }
});

test('Slack fails closed on missing scopes, wrong destinations or unconfirmed delivery', async () => {
  const missing = fixture({
    'conversations.open': () => Response.json({ ok: true, channel: dm }, {
      headers: { 'x-oauth-scopes': 'im:write,chat:write' },
    }),
  });
  await assert.rejects(missing.app.verify(), /im:history/);
  for (const fields of [{ user: 'U999999999' }, { id: 'C123456789' }, { is_im: false }]) {
    const { app, calls } = fixture({ 'conversations.open': () => ok({ channel: { ...dm, ...fields } }) });
    await assert.rejects(app.send('test'), /direct message/);
    assert.equal(calls.length, 1);
  }
  const { app } = fixture({ 'chat.postMessage': () => ok({ channel: 'D55555555', ts }) });
  await assert.rejects(app.send('test'), /confirm/);
});

test('Slack never posts after a disconnect during DM verification', async () => {
  let active = true;
  const { app, calls } = fixture({
    'conversations.open': () => {
      active = false;
      return ok({ channel: dm });
    },
  });
  assert.equal(await app.send('Question?', true, () => active), undefined);
  assert.deepEqual(calls.map(call => call.method), ['conversations.open']);
});

test('Slack ignores unrelated DMs and accepts the first matching answer once', async () => {
  const { app, calls } = fixture({
    'conversations.history': (_, code) => {
      const wrong = code === 'P-FFFFFF' ? 'P-AAAAAA' : 'P-FFFFFF';
      const text = code + ' invalid';
      return ok({ messages: [
        message(code + ' later', { ts: '1750000000.123453' }),
        message(code.toLowerCase() + '   2  ', { ts: '1750000000.123452' }),
        message(text, { user: 'U632178963' }), message(text, { bot_id: 'B1' }),
        message(text, { channel: 'D55555555' }), message(text, { edited: { ts } }),
        message(text, { app_id: 'A1' }), message(text, { subtype: 'message_changed' }),
        message(text, { ts }), message(text, { ts: '1749999999.999999' }),
        message(text, { thread_ts: '1749999999.999999' }), message(wrong + ' wrong'),
        message('no prefix'), message(code), message(code + ' ' + 'a'.repeat(2001)),
      ] });
    },
  });
  const id = await app.send('Pick a number', true);
  assert.match(calls[1].data.text, /Reply in this thread.*P-[A-F0-9]{6}/);
  assert.match(calls[1].data.text, /send (P-[A-F0-9]{6}) .*send \1 !laptop/);
  assert.equal(await app.reply('wrong id', deadline()), undefined);
  assert.equal(await app.reply(id, deadline()), '2');
  assert.equal(await app.reply(id, deadline()), undefined);
  assert.deepEqual(calls.slice(2).map(call => call.method), ['conversations.history', 'conversations.replies']);
  assert.equal(calls[2].options.method, 'GET');
  assert.deepEqual(calls[2].data, { channel: dm.id, oldest: ts, limit: '15' });
  assert.deepEqual(calls[3].data, { ...calls[2].data, ts });
});

test('Slack accepts either reply path independently and stops on revoked access', async () => {
  const failed = () => { throw new Error('unavailable'); };
  for (const threaded of [false, true]) {
    const { app } = fixture({
      'conversations.history': threaded ? failed : (_, code) => ok({ messages: [message(code + ' Dark')] }),
      'conversations.replies': threaded ? () => ok({ messages: [message('Dark', { thread_ts: ts })] }) : failed,
    });
    assert.equal(await app.reply(await app.send('Question?', true), deadline()), 'Dark');
  }
  const revoked = () => Response.json({ ok: false, error: 'invalid_auth' });
  const { app } = fixture({ 'conversations.history': revoked, 'conversations.replies': revoked });
  const id = await app.send('Question?', true);
  await assert.rejects(app.reply(id, deadline()), /rejected/);
});

test('Slack resumes both feeds after a temporary outage without reposting', async () => {
  let attempts = 0;
  const { app, calls } = fixture({
    'conversations.history': () => { throw new Error('offline'); },
    'conversations.replies': () => ++attempts === 1 ? Response.json({}, { status: 503 }) :
      ok({ messages: [message('Dark', { thread_ts: ts })] }),
  });
  assert.equal(await app.reply(await app.send('Question?', true), Date.now() + 5000), 'Dark');
  assert.equal(calls.filter(c => c.method === 'chat.postMessage').length, 1);
  assert.deepEqual(calls[3].data, calls[5].data);
});

test('Slack does not retry reads past the deadline or after disconnect', async () => {
  for (const disconnect of [true, false]) {
    let active = true;
    const failed = () => { active = !disconnect; throw new Error('offline'); };
    const { app, calls } = fixture({ 'conversations.history': failed, 'conversations.replies': failed });
    const id = await app.send('Question?', true);
    assert.equal(await app.reply(id, Date.now() + (disconnect ? 5000 : 1000), () => active), undefined);
    assert.equal(calls.length, 4);
  }
});

test('Slack accepts plain text or a matching code only in the exact prompt thread', async () => {
  for (const prefix of [true, false]) {
    const { app } = fixture({
      'conversations.replies': (_, code) => {
        const wrong = code === 'P-FFFFFF' ? 'P-AAAAAA' : 'P-FFFFFF';
        return ok({ messages: [
          message('parent', { thread_ts: ts, ts }), message('unrelated'),
          message('other thread', { thread_ts: '1750000000.123420' }),
          message(wrong + ' wrong', { thread_ts: ts }),
          message((prefix ? code + ' ' : '') + 'a &lt; b &amp; b &gt; c', { thread_ts: ts }),
        ] });
      },
    });
    assert.equal(await app.reply(await app.send('Compare?', true), deadline()), 'a < b & b > c');
  }
});

test('Slack drops cancelled and expired replies, including cancellation during a fetch', async () => {
  for (const mode of ['inactive', 'expired', 'cancelled']) {
    let active = mode !== 'inactive';
    const { app, calls } = fixture({
      'conversations.replies': () => {
        active = false;
        return ok({ messages: [message('answer', { thread_ts: ts })] });
      },
    });
    const id = await app.send('test', true);
    assert.equal(await app.reply(id, mode === 'expired' ? 1 : deadline(), () => active), undefined);
    assert.equal(calls.length, mode === 'cancelled' ? 4 : 2);
  }
});

test('Slack honors a Retry-After beyond the reply window and never retries a post', async () => {
  const busy = () => new Response(null, { status: 429, headers: { 'Retry-After': '60' } });
  const { app, calls } = fixture({ 'conversations.history': busy, 'conversations.replies': busy });
  assert.equal(await app.reply(await app.send('test', true), deadline()), undefined);
  assert.equal(calls.length, 4);
  const thread = fixture({
    'conversations.history': busy,
    'conversations.replies': () => ok({ messages: [message('answer', { thread_ts: ts })] }),
  });
  assert.equal(await thread.app.reply(await thread.app.send('test', true), deadline()), 'answer');
  const limited = fixture({ 'chat.postMessage': busy });
  await assert.rejects(limited.app.send('test'), error => error.retryAfter === 60_000);
  assert.equal(limited.calls.length, 2);
});

test('Slack errors do not include server or transport details', async () => {
  for (const request of [() => { throw new Error(phone.token); }, () => Response.json({ ok: false, error: phone.token })]) {
    await assert.rejects(slack(phone, request).verify(), error => /Slack/.test(error.message) && !error.message.includes(phone.token));
  }
});
