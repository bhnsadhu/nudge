import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../src/server.mjs';
import { load } from '../src/state.mjs';

const token = '123456:' + 'z'.repeat(30);
const username = 'NudgeTestBot';
const chat = { id: 1324567890, type: 'private' };
const from = { id: chat.id, is_bot: false };
const start = code => [{ update_id: 1, message: { text: '/start ' + code, chat, from } }];

async function fixture(t, makeChannel) {
  const home = mkdtempSync(join(tmpdir(), 'nudge-server-'));
  const notifications = [], sent = [], polls = [];
  const connect = key => {
    assert.equal(key, token);
    return async (method, body) => {
      switch (method) {
        case 'getMe': return { is_bot: true, username };
        case 'getWebhookInfo': return { url: '' };
        case 'getUpdates': {
          const poll = polls.shift();
          assert.ok(poll, 'Unexpected poll');
          return poll();
        }
        case 'sendMessage':
          sent.push(body);
          return { message_id: sent.length };
        case 'editMessageText': return true;
        default: assert.fail('Unexpected bot method ' + method);
      }
    };
  };
  const { url, server } = await startServer({
    home, connect, makeChannel, notify: async title => notifications.push(title),
  });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    rmSync(home, { recursive: true, force: true });
  });

  const { origin, hash } = new URL(url);
  assert.equal(server.address().address, '127.0.0.1');
  assert.equal(origin, 'http://127.0.0.1:' + server.address().port);
  const key = hash.slice(1);
  assert.match(key, /^[\w-]{24}$/);
  const auth = { origin, 'x-nudge': key, 'content-type': 'application/json' };
  // Use the raw HTTP client so Host, Origin and missing headers reach the server as written.
  function http(path, { headers = {}, body, method = body === undefined ? 'GET' : 'POST' } = {}) {
    return new Promise((resolve, reject) => {
      const req = request(origin + path, { method, headers, agent: false }, res => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { text += chunk; });
        res.on('error', reject);
        res.on('end', () => resolve({ code: res.statusCode, headers: res.headers, text }));
      });
      req.on('error', reject);
      req.setTimeout(3000, () => req.destroy(new Error('Setup server did not respond')));
      req.end(body);
    });
  }
  async function api(action, data = {}, expected = 200) {
    const { code, text, headers } = await http('/api/' + action, {
      headers: auth, body: JSON.stringify(data),
    });
    for (const secret of [token, String(chat.id), key]) {
      assert.ok(!text.includes(secret), 'Response exposed private data on ' + action);
    }
    assert.equal(code, expected, action);
    assert.equal(headers['cache-control'], 'no-store');
    assert.match(headers['content-type'], /^application\/json/);
    const response = JSON.parse(text);
    if (code >= 400) assert.ok(response.error);
    return response;
  }
  return { home, http, api, auth, notifications, sent, polls };
}

// Hold a simulated Telegram long poll open while another setup request runs.
async function duringPoll(polls, request, updates, action) {
  let entered, release;
  const started = new Promise(resolve => { entered = resolve; });
  const waiting = new Promise(resolve => { release = resolve; });
  polls.push(() => {
    entered();
    return waiting;
  });
  const response = request();
  try {
    await Promise.race([started, response.then(() => assert.fail('Request did not poll'))]);
    await action();
  } finally {
    release(updates);
  }
  return response;
}

test('setup serves only local assets and requires the setup fragment, origin and JSON for the API', async t => {
  const { http, auth } = await fixture(t);
  const page = await http('/');
  assert.equal(page.code, 200);
  assert.ok(!page.text.includes(auth['x-nudge']));
  assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.equal(page.headers['referrer-policy'], 'no-referrer');
  assert.equal(page.headers['x-content-type-options'], 'nosniff');
  assert.match(page.headers['x-robots-tag'], /noindex/);
  assert.match(page.text, /data-local/);
  assert.match((await http('/setup')).text, /Connect iMessage/);
  for (const asset of ['/home.css', '/home.js', '/wave.svg', '/style.css', '/app.js', '/mark.svg', '/inter.woff2']) {
    assert.equal((await http(asset)).code, 200);
  }
  const crawler = { headers: { 'user-agent': 'Test gPtBoT/1.0' } };
  assert.equal((await http('/', crawler)).code, 403);
  assert.match((await http('/robots.txt', crawler)).text, /Disallow: \/\?\*/);
  assert.equal((await http('/?x=1')).code, 404);
  assert.equal((await http('/src/state.mjs')).code, 404);
  assert.equal((await http('/api/status')).code, 404);
  for (const override of [
    { host: 'other.invalid' }, { origin: 'https://other.invalid' },
    { 'x-nudge': 'wrong' }, { 'content-type': 'text/plain' }, crawler.headers,
  ]) {
    const response = await http('/api/status', { headers: { ...auth, ...override }, body: '{}' });
    assert.equal(response.code, 403);
  }
  assert.equal((await http('/api/status', { body: '{}' })).code, 403);
  assert.equal((await http('/api/status?x=1', { headers: auth, body: '{}' })).code, 404);
});

test('malformed, oversized and invalid settings requests leave existing preferences intact', async t => {
  const { http, auth, api, home, notifications } = await fixture(t);
  const initial = await api('status');
  assert.deepEqual(initial, {
    desktop: true, mode: 'remind', wait: 180, kind: null, mac: process.platform === 'darwin', username: null,
    tools: Object.fromEntries(['claude', 'codex', 'gemini', 'cursor'].map(name =>
      [name, { detected: false, installed: false }])),
  });
  await api('test');
  assert.equal(notifications.length, 1);
  const settings = { desktop: false, mode: 'remind', wait: 60 };
  await api('settings', { ...settings, phone: { token, username, chatId: chat.id } });
  await api('test', {}, 400);
  for (const body of ['{', '[]', 'null', 'false']) {
    assert.equal((await http('/api/settings', { headers: auth, body })).code, 400);
  }
  await api('settings', { extra: 'x'.repeat(4097) }, 413);
  await api('unknown', {}, 400);
  for (const override of [{ desktop: 1 }, { mode: 'always' }, { wait: 61 }, { wait: '60' }]) {
    await api('settings', { ...settings, ...override }, 400);
  }
  assert.deepEqual(load(home), { ...settings, phone: null });
  assert.deepEqual(await api('status'), { ...initial, ...settings });
});

test('enabling and disabling tools through setup installs a usable runtime in the selected home', async t => {
  const { api, home } = await fixture(t);
  await api('tool', { tool: 'other', enabled: true }, 400);
  await api('tool', { tool: 'claude', enabled: 'yes' }, 400);
  assert.equal(existsSync(join(home, '.local')), false);
  for (const [tool, file] of [['claude', 'settings.json'], ['codex', 'hooks.json']]) {
    const status = await api('tool', { tool, enabled: true });
    assert.deepEqual(status.tools[tool], { detected: true, installed: true });
    const runtime = join(home, '.local', 'share', 'nudge', 'src', 'hook.mjs');
    const config = JSON.parse(readFileSync(join(home, '.' + tool, file), 'utf8'));
    assert.ok(config.hooks.PermissionRequest[0].hooks[0].command.includes(runtime));
    assert.equal(readFileSync(runtime, 'utf8'), readFileSync(new URL('../src/hook.mjs', import.meta.url), 'utf8'));
  }
  const status = await api('tool', { tool: 'claude', enabled: false });
  assert.equal(status.tools.claude.installed, false);
  assert.equal(status.tools.codex.installed, true);
});

test('pairing, reminders, replies and disconnect keep bot credentials out of the browser', async t => {
  const { api, polls, sent, home } = await fixture(t);
  await api('check', {}, 400);
  await api('pair', { token: null }, 400);
  const { url, qr } = await api('pair', { token: ' ' + token + ' ' });
  const link = new URL(url);
  assert.equal(link.origin + link.pathname, 'https://t.me/' + username);
  const code = link.searchParams.get('start');
  assert.match(code, /^[\w-]{24}$/);
  assert.match(qr, /^data:image\/svg\+xml;base64,/);
  const svg = Buffer.from(qr.split(',')[1], 'base64').toString();
  assert.match(svg, /<svg\b/);
  assert.ok(!svg.includes(token));
  polls.push(() => start('wrong'), () => start(code));
  assert.equal((await api('check')).username, null);
  assert.equal(load(home).phone, null);
  assert.equal((await api('check')).username, username);
  assert.deepEqual(load(home).phone, { username, token, chatId: chat.id });
  await api('check', {}, 400);
  await api('pair', { token }, 400);
  assert.match((await api('test')).message, /reminder/i);
  assert.equal(sent[0].chat_id, chat.id);
  assert.equal(sent[0].reply_markup, undefined);
  await api('settings', { desktop: false, mode: 'reply', wait: 300 }, 400);
  polls.push(() => [{ update_id: 2, message: {
    chat, from, reply_to_message: { message_id: 2 }, text: 'Dark',
  } }]);
  const paired = await api('enable-replies', { confirm: 'telegram' });
  assert.equal(paired.mode, 'reply');
  const status = await api('settings', { desktop: false, mode: 'reply', wait: 300 });
  assert.equal(status.username, username);
  const reply = [{ update_id: 3, message: {
    chat, from, reply_to_message: { message_id: 3 }, text: 'Dark',
  } }];
  const result = await duringPoll(polls, () => api('test'), reply, () => api('test', {}, 400));
  assert.match(result.message, /^Phone reply received/);
  assert.ok(sent[1].reply_markup.inline_keyboard.length > 1);
  assert.deepEqual(await api('disconnect'), { ...status, kind: null, username: null, mode: 'remind' });
  assert.equal(load(home).phone, null);
  await api('test', {}, 400);
  assert.equal(sent.length, 3);
});

test('cancel during an active check invalidates the pending phone even if its reply arrives later', async t => {
  const { api, polls, home } = await fixture(t);
  const { url } = await api('pair', { token });
  const updates = start(new URL(url).searchParams.get('start'));
  const result = await duringPoll(polls, () => api('check'), updates, async () => {
    await api('check', {}, 400);
    await api('cancel');
  });
  assert.equal(result.username, null);
  assert.equal(load(home).phone, null);
  await api('check', {}, 400);
});

const destinations = [
  { kind: 'imessage', address: 'phone@example.com' },
  { kind: 'slack', token: 'xoxb-offline-example', userId: 'U87654321' },
  { kind: 'discord', token: 'example-offline-token', channelId: '9123456781234567', userId: '88888888888888888' },
];

for (const phone of destinations) {
  test(phone.kind + ' pairing proves delivery and requires a separate real reply before enabling answers', async t => {
    const sent = [];
    const replies = ['other', '2', 'Dark'];
    const { api, home } = await fixture(t, target => {
      assert.deepEqual(target, target.replyMethod ? { ...phone, replyMethod: 'link' } : phone);
      return {
        verify: async () => {},
        send: async (text, interactive = false) => {
          sent.push({ text, interactive });
          return String(sent.length);
        },
        reply: async id => {
          assert.equal(id, String(sent.length));
          assert.equal(sent.at(-1).interactive, true);
          return replies.shift();
        },
      };
    });
    const result = await api('pair', { ...phone, extra: 'discard' });
    assert.deepEqual(result, { needsCode: true });
    assert.equal(load(home).phone, null);
    assert.equal(sent[0].interactive, false);
    await api('check', { code: '000000' }, 400);
    assert.equal(load(home).phone, null);
    const code = sent[0].text.match(/\d{6}/)[0];
    const status = await api('check', { code });
    assert.equal(status.kind, phone.kind);
    for (const secret of Object.values(phone).slice(1)) assert.ok(!JSON.stringify(status).includes(secret));
    assert.deepEqual(load(home).phone, phone);
    await api('check', { code }, 400);
    await api('test');
    assert.equal(sent.at(-1).interactive, false);
    await api('settings', { mode: 'reply', desktop: true, wait: 180 }, 400);
    await api('enable-replies', { confirm: 'bad' }, 400);
    assert.equal(sent.length, 2);
    const confirmation = { confirm: phone.kind };
    if (phone.kind === 'imessage') {
      await api('enable-replies', confirmation, 400);
      await api('enable-replies', { ...confirmation, replyMethod: 'unknown' }, 400);
      confirmation.replyMethod = 'link';
    }
    await api('enable-replies', confirmation, 400);
    assert.equal(load(home).mode, 'remind');
    assert.deepEqual(load(home).phone, phone);
    const enabled = await api('enable-replies', confirmation);
    assert.equal(enabled.mode, 'reply');
    if (phone.kind === 'imessage') {
      assert.equal(enabled.replyMethod, 'link');
      assert.equal(load(home).phone.replyMethod, 'link');
    }
    assert.match(sent.at(-1).text, /1 = Dark.*2 = Light/);
    assert.match((await api('test')).message, /reply received/);
    assert.equal((await api('disconnect')).kind, null);
    assert.equal(load(home).phone, null);
  });
}

test('cancelled confirmation cannot turn replies on, even when an answer arrives', async t => {
  const polls = [];
  let code;
  const { api, home } = await fixture(t, () => ({
    verify: async () => {},
    send: async text => { code = text.match(/\d{6}/)?.[0]; return 'test'; },
    reply: () => polls.shift()(),
  }));
  await api('pair', destinations[0]);
  await api('check', { code });
  await duringPoll(polls, () => api('enable-replies', { confirm: 'imessage', replyMethod: 'direct' }, 400),
    'Dark', () => api('cancel-test'));
  assert.equal(load(home).mode, 'remind');
  assert.equal(existsSync(join(home, '.config', 'nudge', 'inbox.lock')), false);
});

test('pairing codes expire, stop after five guesses and cannot be replayed', async t => {
  let code, now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const { api, home } = await fixture(t, () => ({
    verify: async () => {},
    send: async text => { code = text.match(/\d{6}/)[0]; },
  }));
  await api('pair', destinations[1]);
  now += 300001;
  await api('check', { code }, 400);
  await api('pair', destinations[2]);
  for (let i = 0; i < 5; i++) await api('check', { code: '000000' }, 400);
  await api('check', { code }, 400);
  assert.equal(load(home).phone, null);
});

for (const phone of [{ kind: 'mail', address: 'private@example.org' },
  { kind: 'ntfy', topic: 'nudge-' + '0a'.repeat(16) }]) {
  test(phone.kind + ' pairs only for reminders and refuses any attempt to share questions', async t => {
    const messages = [];
    const { api, home } = await fixture(t, target => {
      assert.deepEqual(target, phone);
      return {
        verify: async () => {},
        send: async (text, interactive) => {
          assert.equal(interactive, false);
          messages.push(text);
        },
      };
    });
    await api('pair', phone);
    const code = messages[0].match(/\b\d{6}\b/)[0];
    const status = await api('check', { code });
    assert.equal(status.kind, phone.kind);
    assert.ok(!JSON.stringify(status).includes(phone.address || phone.topic));
    assert.equal(load(home).mode, 'remind');
    await api('test');
    await api('enable-replies', { confirm: phone.kind }, 400);
    await api('settings', { mode: 'reply', desktop: true, wait: 60 }, 400);
    assert.equal(messages.length, 2);
    await api('disconnect');
    assert.equal(load(home).phone, null);
  });
}
