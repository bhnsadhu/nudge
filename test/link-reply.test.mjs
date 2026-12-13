import { test } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { createLink } from '../src/link-reply.mjs';

const { subtle } = webcrypto;
const bytes = text => new TextEncoder().encode(text);
const encode = data => Buffer.from(data).toString('base64url');
const decode = data => Buffer.from(data, 'base64url');

// Use browser-compatible WebCrypto as an independent peer. All relay traffic stays in memory.
async function fixture(options = {}) {
  const responses = [], calls = [];
  const request = async (url, init) => {
    calls.push({ url, ...init });
    const next = responses.shift();
    if (typeof next === 'function') return next(init);
    if (next instanceof Response) return next;
    return new Response(next ?? '');
  };
  const deadline = Date.now() + 4000;
  const link = createLink({ deadline, ...options }, request);
  const [, secret] = new URL(link.url).hash.slice(1).split('.');
  const key = await subtle.importKey('raw', decode(secret), 'AES-GCM', false, ['encrypt', 'decrypt']);
  async function topicFor(kind) {
    const hash = await subtle.digest('SHA-256', bytes('v1.' + kind + '.' + secret));
    return 'nudge-' + Buffer.from(hash).toString('hex').slice(0, 32);
  }
  const reply = await topicFor('reply'), ack = await topicFor('ack');
  async function packet(text, topic = reply) {
    const iv = webcrypto.getRandomValues(new Uint8Array(12));
    const data = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: bytes(topic) },
      key, typeof text === 'string' ? bytes(text) : text);
    return 'v1.' + encode(iv) + '.' + encode(data);
  }
  const line = (message, extra) => JSON.stringify({ event: 'message', topic: reply, message, ...extra });
  async function checkReceipt(post, message) {
    assert.equal(post.url, 'https://ntfy.sh/');
    assert.equal(post.method, 'POST');
    assert.equal(post.redirect, 'error');
    assert.equal(post.headers['Content-Type'], 'application/json');
    const body = JSON.parse(post.body);
    assert.deepEqual(Object.keys(body).sort(), ['message', 'topic']);
    assert.equal(body.topic, ack);
    const [version, iv, ciphertext] = body.message.split('.');
    assert.equal(version, 'v1');
    assert.equal(decode(iv).length, 12);
    const plaintext = await subtle.decrypt({ name: 'AES-GCM', iv: decode(iv), additionalData: bytes(ack) },
      key, decode(ciphertext));
    assert.equal(new TextDecoder().decode(plaintext), 'received.' + message.split('.')[1]);
  }
  return { ...link, secret, calls, responses, packet, reply, ack, line, checkReceipt };
}

test('links have a fresh 256-bit fragment key, expiration and only the given choices', async () => {
  const deadline = Date.now() + 30_000;
  const choices = ['First', 'Málaga 🚀'];
  const f = await fixture({ deadline, choices, question: 'Never include this question' });
  const url = new URL(f.url);
  assert.equal(url.origin + url.pathname + url.search, 'https://nudge.bhanusadhu.com/reply');
  assert.equal(url.hash, '#v1.' + f.secret + '.' + Math.floor(deadline / 1000) + '.' + encode(JSON.stringify(choices)));
  assert.match(f.secret, /^[\w-]{43}$/);
  assert.equal(decode(f.secret).length, 32);
  const second = await fixture({ deadline });
  assert.notEqual(f.secret, second.secret);
  assert.ok(second.url.endsWith('.W10'));
  assert.deepEqual(f.calls, []);
  for (const bad of [Array(9).fill('ok'), new Array(1), ['x'.repeat(49)], [''], [null], ['a\0b'], ['\ud800'], ['a\u202e'], {}]) {
    assert.throws(() => createLink({ deadline, choices: bad }, () => {}), /Invalid/);
  }
  for (const bad of [Infinity, -1, 'tomorrow', 1.2]) {
    assert.throws(() => createLink({ deadline: bad }, () => {}), /Invalid/);
  }
});

test('long multilingual choices stay intact in short link segments', () => {
  const choices = Array.from({ length: 8 }, (_, i) => i + '藍'.repeat(47));
  const link = createLink({ deadline: Date.now() + 60000, choices });
  const pieces = new URL(link.url).hash.split('.')[3].split('~');
  assert.ok(pieces.length > 1);
  assert.ok(pieces.every(s => s.length > 0 && s.length <= 192));
  assert.deepEqual(JSON.parse(decode(pieces.join(''))), choices);
});

test('streaming handles partial lines and confirms only the first authenticated reply once', async () => {
  const f = await fixture({ choices: ['Choice A', 'Choice B'] });
  const message = await f.packet('1');
  const data = bytes(f.line('', { event: 'open' }) + '\n' + f.line(message) + '\r\n' + f.line(await f.packet('2')) + '\n');
  let cancelled = false;
  f.responses.push(new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(data.slice(0, 11));
      controller.enqueue(data.slice(11, -100));
      controller.enqueue(data.slice(-100));
    },
    cancel() { cancelled = true; },
  })));
  const pending = f.wait(() => true);
  assert.equal(await f.wait(), undefined);
  assert.equal(await pending, '1');
  assert.equal(await f.wait(), undefined);
  assert.equal(cancelled, true);
  assert.equal(f.calls.length, 2);
  const [get, post] = f.calls;
  assert.equal(get.url, 'https://ntfy.sh/' + f.reply + '/json?since=all');
  assert.equal(get.method, 'GET');
  assert.equal(get.redirect, 'error');
  await f.checkReceipt(post, message);
  assert.doesNotMatch(JSON.stringify(f.calls), /Choice A|Choice B|received/);
  assert.ok(!JSON.stringify(f.calls).includes(f.secret));
});

test('malformed, tampered, misdirected and oversized replies cannot trigger an acknowledgement', async () => {
  const f = await fixture();
  const other = await fixture();
  const message = await f.packet('wrong');
  const parts = message.split('.');
  const tampered = decode(parts[2]);
  tampered[0] ^= 1;
  const invalid = [
    'bad JSON', 'null', f.line('raw text'), f.line(null), f.line({}), f.line('v2.' + parts.slice(1).join('.')),
    f.line('v1.short.' + parts[2]), f.line(message + '='), f.line('v1.' + parts[1] + '.' + encode(tampered)),
    f.line(message, { topic: f.ack }), f.line(message, { event: 'keepalive' }),
    f.line(await f.packet('wrong AAD', f.ack)), f.line(await other.packet('other key', f.reply)),
    f.line(await f.packet(new Uint8Array([0xff]))), f.line(await f.packet(' \n')), f.line(await f.packet('a\0b')),
    f.line(await f.packet('a'.repeat(2001))), f.line(await f.packet('é'.repeat(1251))),
  ];
  const valid = await f.packet('!laptop');
  f.responses.push([...invalid, f.line(valid)].join('\n'));
  assert.equal(await f.wait(), '!laptop');
  assert.equal(f.calls.length, 2);
  await f.checkReceipt(f.calls[1], valid);
});

test('cached fallback recovers exact boundary answers without leaking data or retrying a failed receipt', async () => {
  for (const text of ['a'.repeat(2000), 'é'.repeat(1250), 'Ship the blue theme 🔵']) {
    const f = await fixture();
    const message = await f.packet(text);
    const offline = () => { throw new Error(f.secret); };
    f.responses.push(offline, f.line(message), offline);
    assert.equal(await f.wait(), text);
    assert.equal(f.calls.length, 3);
    assert.equal(f.calls[1].url, 'https://ntfy.sh/' + f.reply + '/json?poll=1&since=all');
    assert.ok(!JSON.stringify(f.calls).includes(text));
    await f.checkReceipt(f.calls[2], message);
  }
});

test('expiry, cancellation and rate limits prevent any subsequent requests', async () => {
  const expired = await fixture({ deadline: Date.now() - 1 });
  assert.equal(await expired.wait(), undefined);
  assert.deepEqual(expired.calls, []);
  const inactive = await fixture();
  assert.equal(await inactive.wait(() => false), undefined);
  assert.deepEqual(inactive.calls, []);
  const f = await fixture();
  let connected = true;
  const message = await f.packet('Too late');
  f.responses.push(() => {
    connected = false;
    return new Response(f.line(message));
  });
  assert.equal(await f.wait(() => connected), undefined);
  assert.equal(f.calls.length, 1);
  const limited = await fixture();
  limited.responses.push(new Response('', { status: 429, headers: { 'Retry-After': '60' } }));
  assert.equal(await limited.wait(), undefined);
  assert.equal(limited.calls.length, 1);
});

test('a stalled subscription is aborted at expiry or when the user disconnects', async () => {
  for (const disconnect of [false, true]) {
    const f = await fixture({ deadline: Date.now() + (disconnect ? 3000 : 100) });
    let active = true;
    f.responses.push(({ signal }) => new Promise((resolve, reject) => {
      if (disconnect) active = false;
      signal.addEventListener('abort', () => reject(new Error(f.secret)), { once: true });
    }));
    assert.equal(await f.wait(() => active), undefined);
    assert.equal(f.calls.length, 1);
    assert.ok(f.calls[0].signal.aborted);
  }
});

test('a stalled acknowledgement is bounded, is sent only once and preserves the answer', async () => {
  const f = await fixture({ deadline: Date.now() + 4500 });
  const message = await f.packet('Dark');
  f.responses.push(f.line(message), ({ signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error(f.secret)), { once: true });
  }));
  const start = Date.now();
  assert.equal(await f.wait(), 'Dark');
  assert.ok(Date.now() - start < 3000);
  assert.equal(f.calls.length, 2);
  assert.ok(f.calls[1].signal.aborted);
  await f.checkReceipt(f.calls[1], message);
});
