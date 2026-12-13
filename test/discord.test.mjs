import { test } from 'node:test';
import assert from 'node:assert/strict';
import { discord, validateDiscord } from '../src/discord.mjs';

const channelId = '101010101010101010', userId = '202020202020202020', botId = '303030303030303030';
const guild = '404040404040404040', question = '505050505050505050';
const phone = { kind: 'discord', channelId, userId, token: 'mock-token-for-tests-only' };
const info = { id: channelId, type: 0, guild_id: guild,
  permission_overwrites: [{ id: guild, type: 0, deny: '1024' }] };
const posted = { id: question, channel_id: channelId, author: { id: botId, bot: true } };
const ref = { channel_id: channelId, message_id: question };
const answer = { type: 19, channel_id: channelId, message_reference: ref, author: { id: userId }, content: 'wrong' };
const ok = value => ({ ok: true, json: async () => value });

function fixture(...results) {
  const calls = [];
  const api = discord(phone, async (url, options) => {
    calls.push({ url, ...options });
    const result = results.shift();
    return typeof result === 'function' ? result() : ok(result);
  });
  return { api, calls };
}

test('Discord validation keeps untrusted IDs out of API routes', () => {
  assert.ok(validateDiscord(phone));
  for (const patch of [
    { kind: 'other' }, { token: 'Bot ' + phone.token }, { token: 'x\r\ny' },
    { channelId: '123/../1' }, { userId: 123 }, { userId: '0' }, { channelId: '18446744073709551616' },
  ]) {
    assert.equal(validateDiscord({ ...phone, ...patch }), false);
    assert.throws(() => discord({ ...phone, ...patch }), /Check/);
  }
});

test('verification checks both members without posting or fetching message history', async () => {
  const power = { permissions: '68608' };
  const { api, calls } = fixture(posted.author, info, power, power);
  await api.verify();
  assert.deepEqual(calls.map(c => c.url), [
    '/users/@me', '/channels/' + channelId, ...[botId, userId].map(id =>
      '/channels/' + channelId + '/permissions/member/' + id),
  ].map(path => 'https://discord.com/api/v10' + path));
  for (const c of calls) {
    assert.equal(c.method, 'GET');
    assert.equal(c.redirect, 'error');
    assert.equal(c.headers.Authorization, 'Bot ' + phone.token);
    assert.match(c.headers['User-Agent'], /^DiscordBot /);
  }
  await assert.rejects(fixture({ id: userId }).api.verify(), /bot token/);
  await assert.rejects(fixture(posted.author, info, power, { permissions: '3072' }).api.verify(), /Read Message History/);
});

test('messages recheck channel privacy, suppress mentions and fall back for long prompts', async () => {
  for (const change of [{ type: 1 }, { permission_overwrites: [] }, { id: guild }]) {
    const { api, calls } = fixture({ ...info, ...change });
    await assert.rejects(api.send('a private question'), /private/);
    assert.equal(calls.length, 1);
  }
  const { api, calls } = fixture(info, posted, info, posted, info, posted);
  assert.equal(await api.send('@everyone', true), question);
  const data = JSON.parse(calls[1].body);
  assert.deepEqual(data.allowed_mentions, { parse: [] });
  assert.equal(data.flags, 4);
  assert.match(data.content, /Use Reply.*mention/);
  assert.match(data.content, /Reply with !laptop/);
  assert.equal(await api.send('x'.repeat(2000)), question);
  assert.equal(JSON.parse(calls[3].body).content.length, 2000);
  assert.equal(await api.send('x'.repeat(2000), true), undefined);
  assert.match(JSON.parse(calls[5].body).content, /Check your laptop/);
});

test('Discord never posts after a disconnect during channel verification', async () => {
  let active = true;
  const { api, calls } = fixture(() => {
    active = false;
    return ok(info);
  });
  assert.equal(await api.send('Question?', true, () => active), undefined);
  assert.deepEqual(calls.map(c => c.method), ['GET']);
});

test('only the correct user replying directly to this question can supply an answer', async () => {
  const messages = [
    { ...answer, id: question },
    ...[
      { type: 0 }, { author: { id: '555' } }, { webhook_id: '222' }, { author: { id: userId, bot: true } },
      { channel_id: guild }, { message_reference: null }, { message_reference: { ...ref, channel_id: guild } },
      { message_reference: { ...ref, message_id: guild } }, { message_reference: { ...ref, type: 1 } },
      { content: '' }, { content: ' <@' + botId + '> ' }, { content: '<@' + botId + '>  Dark ' },
    ].map((patch, n) => ({ ...answer, ...patch, id: String(BigInt(question) + BigInt(n + 1)) })),
  ].reverse();
  const { api, calls } = fixture(info, posted, messages);
  const id = await api.send('Choose a theme', true);
  assert.equal(await api.reply(guild, Date.now() + 100), undefined);
  assert.equal(await api.reply(id, Date.now() + 100), 'Dark');
  assert.equal(await api.reply(id, Date.now() + 100), undefined);
  assert.equal(calls.length, 3);
  assert.ok(calls[2].url.endsWith('/messages?after=' + question + '&limit=50'));
});

test('expiry, disconnect and rate limiting do not return stale answers or cause extra polls', async () => {
  const { api, calls } = fixture(info, posted, () => ({ status: 429, headers: new Headers({ 'Retry-After': '90' }) }));
  await api.send('Ready?', true);
  assert.equal(await api.reply(undefined, Date.now() + 50), undefined);
  assert.equal(calls.length, 2);
  assert.equal(await api.reply(question, Date.now() + 30), undefined);
  assert.equal(calls.length, 3);
  const expired = fixture(info, posted);
  await expired.api.send('Ready?', true);
  assert.equal(await expired.api.reply(question, Date.now() - 1), undefined);
  assert.equal(expired.calls.length, 2);
  let active = true;
  const disconnected = fixture(info, posted, () => {
    active = false;
    return ok([{ ...answer, id: String(BigInt(question) + 2n) }]);
  });
  await disconnected.api.send('Ready?', true);
  assert.equal(await disconnected.api.reply(question, Date.now() + 500, () => active), undefined);
});

test('network and authentication errors exclude tokens and remote response text', async () => {
  const offline = discord(phone, async () => { throw new Error(phone.token); });
  await assert.rejects(offline.verify(), error => /reach Discord/.test(error.message) && !error.message.includes(phone.token));
  const unauthorized = fixture(() => ({ status: 401, json: async () => ({ message: phone.token }) }));
  await assert.rejects(unauthorized.api.verify(), /^Error: Discord rejected the bot token\.$/);
});

test('Discord resumes a failed history read with the same cursor and never reposts', async () => {
  const { api, calls } = fixture(info, posted, () => { throw new Error('offline'); },
    [{ ...answer, id: String(BigInt(question) + 1n), content: 'Dark' }]);
  const id = await api.send('Ready?', true);
  assert.equal(await api.reply(id, Date.now() + 5000), 'Dark');
  assert.equal(calls[2].url, calls[3].url);
  assert.deepEqual(calls.map(c => c.method), ['GET', 'POST', 'GET', 'GET']);
  const failure = fixture(info, () => ({ status: 503 }));
  await assert.rejects(failure.api.send('Ready?', true), /unavailable/);
  assert.equal(failure.calls.length, 2);
});

test('Discord stops retrying unavailable reads on disconnect, expiry or revoked permissions', async () => {
  for (const mode of ['expired', 'disconnected', 'revoked']) {
    let active = true;
    const { api, calls } = fixture(info, posted, () => {
      active = mode !== 'disconnected';
      return { status: mode === 'revoked' ? 403 : 503 };
    });
    const id = await api.send('Ready?', true);
    const reply = api.reply(id, Date.now() + (mode === 'expired' ? 500 : 5000), () => active);
    if (mode === 'revoked') await assert.rejects(reply, /access/);
    else assert.equal(await reply, undefined);
    assert.equal(calls.length, 3);
  }
});
