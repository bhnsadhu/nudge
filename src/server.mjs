import { createServer } from 'node:http';
import { randomInt } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { renderSVG } from 'uqr';
import { configureTool, inspectTools, toolNames } from './install.mjs';
import { notifyDesktop } from './relay.mjs';
import { load, save, installRuntime, takeInbox } from './state.mjs';
import { channelFor, askChannel, kindOf, names, supportsReplies } from './channels.mjs';
import { telegram, challenge, beginPairing } from './telegram.mjs';

function staticFiles() {
  const files = new Map();
  for (const [name, type] of Object.entries({
    'index.html': 'text/html', 'style.css': 'text/css', 'app.js': 'text/javascript',
    'home.html': 'text/html', 'home.js': 'text/javascript', 'home.css': 'text/css',
    'wave.svg': 'image/svg+xml', 'mark.svg': 'image/svg+xml', 'robots.txt': 'text/plain',
  })) {
    const body = readFileSync(new URL('../public/' + name, import.meta.url));
    const path = name === 'index.html' ? '/setup' : name === 'home.html' ? '/' : '/' + name;
    const data = path === '/' ? body.toString().replace('<html lang="en">', '<html lang="en" data-local>') : body;
    files.set(path, [type + '; charset=utf-8', data]);
  }
  const font = import.meta.resolve('@fontsource-variable/inter/files/inter-latin-standard-normal.woff2');
  files.set('/inter.woff2', ['font/woff2', readFileSync(new URL(font))]);
  return files;
}

const sample = {
  title: 'Nudge reply test',
  questions: [{
    text: 'color', body: 'Choose Dark or Light to confirm phone replies.', choices: ['Dark', 'Light'],
  }],
  resolve: answers => answers.color,
};

function destination(body) {
  const clean = value => typeof value === 'string' ? value.trim() : '';
  const kind = body.kind;
  if (kind === 'ntfy') return { kind, topic: clean(body.topic) };
  if (kind === 'imessage' || kind === 'mail') return { kind, address: clean(body.address) };
  if (kind === 'slack' || kind === 'discord') {
    const phone = { kind, token: clean(body.token), userId: clean(body.userId) };
    if (kind === 'discord') phone.channelId = clean(body.channelId);
    return phone;
  }
  throw new Error('Choose a supported app.');
}

function setupAPI({ home = homedir(), connect = telegram, notify = notifyDesktop, makeChannel }) {
  let pairing;
  let generation = 0;
  let checking;
  let testing;
  const status = () => {
    const { phone, desktop, mode, wait } = load(home);
    return { desktop, mode, wait, kind: kindOf(phone), mac: process.platform === 'darwin',
      ...(kindOf(phone) === 'imessage' && mode === 'reply' && { replyMethod: phone.replyMethod ?? 'direct' }),
      username: phone?.username ?? null, tools: inspectTools(home) };
  };
  const transport = phone => channelFor(phone, {
    call: kindOf(phone) === 'telegram' ? connect(phone.token) : undefined, makeChannel,
  });

  const finishPairing = phone => {
    if (load(home).phone) throw new Error('Disconnect the current phone first.');
    if (Object.values(inspectTools(home)).some(tool => tool.installed)) installRuntime(home);
    save({ ...load(home), phone, mode: 'remind' }, home);
    pairing = null;
  };

  async function test(current, enable, body, connected) {
    if (testing) throw new Error('A test is already running.');
    const { phone, mode, desktop, wait } = current;
    const kind = kindOf(phone);
    if (enable && phone && !supportsReplies(phone)) throw new Error('This app supports reminders only.');
    if (enable && (!phone || body.confirm !== kind || mode !== 'remind')) {
      throw new Error('Pair your app and confirm the reply test first.');
    }
    if (enable && kind === 'imessage' && !['link', 'direct'].includes(body.replyMethod)) {
      throw new Error('Choose how to answer iMessages and try again.');
    }
    const target = enable && kind === 'imessage' ? { ...phone, replyMethod: body.replyMethod } : phone;
    const test = { cancelled: false };
    testing = test;
    let release;
    try {
      if (!phone) {
        if (!desktop) throw new Error('Turn on desktop alerts or pair a phone first.');
        await notify('Test notification');
        return { message: 'Desktop alert requested. Check your notification settings if it did not appear.' };
      }
      const channel = transport(target);
      const active = () => {
        const latest = load(home);
        return !test.cancelled && connected() && latest.mode === mode && isDeepStrictEqual(latest.phone, phone);
      };
      if (!enable && mode === 'remind') {
        await channel.send('Nudge test. Your reminders are connected.', false, active);
        if (!active()) throw new Error('Test cancelled.');
        return { message: names[kind] + ' accepted the test reminder. Check your phone for delivery.' };
      }
      release = takeInbox(home);
      if (!release) throw new Error('A question is already waiting. Answer it first.');
      const testWindow = kind === 'imessage' && target.replyMethod === 'link' ? 180 : 60;
      const answer = await askChannel(channel, sample, enable ? testWindow : wait, active);
      if (!active()) throw new Error('Test cancelled.');
      if (!/^(dark|light|1|2)$/i.test(answer ?? '')) {
        throw new Error('No matching test reply. Try again and choose Dark or Light.');
      }
      if (enable) {
        if (kind === 'imessage' && Object.values(inspectTools(home)).some(tool => tool.installed)) installRuntime(home);
        save({ ...load(home), phone: target, mode: 'reply' }, home);
        return status();
      }
      return { message: 'Phone reply received. Two-way messaging works in ' + names[kind] + '.' };
    } finally {
      testing = null;
      release?.();
    }
  }

  return async (path, body, connected) => {
    const current = load(home);
    switch (path) {
      case '/api/status':
        break;
      case '/api/tool':
        if (!toolNames.includes(body.tool)) throw new Error('Unknown tool.');
        if (body.enabled === true) installRuntime(home);
        configureTool(body.tool, body.enabled, home);
        break;
      case '/api/settings':
        if (body.mode === 'reply' && current.mode !== 'reply') throw new Error('Test a phone reply first.');
        save({ ...current, desktop: body.desktop, mode: body.mode, wait: body.wait }, home);
        break;
      case '/api/pair': {
        if (current.phone) throw new Error('Disconnect the current phone first.');
        const attempt = ++generation;
        pairing = null;
        const cancelled = () => attempt !== generation || !connected() || load(home).phone;
        if (body.kind && body.kind !== 'telegram') {
          const phone = destination(body);
          const channel = transport(phone);
          await channel.verify();
          if (cancelled()) throw new Error('Pairing cancelled.');
          const code = String(randomInt(100000, 1000000));
          await channel.send('Your Nudge pairing code is ' + code + '. Enter it on your laptop within five minutes. Keep this code private.', false, () => !cancelled());
          if (cancelled()) throw new Error('Pairing cancelled.');
          pairing = { phone, code, attempts: 5, expires: Date.now() + 300_000 };
          return { needsCode: true };
        }
        if (typeof body.token !== 'string') throw new Error('Paste a bot token to continue.');
        const token = body.token.trim();
        const pending = await beginPairing(token, connect(token));
        if (cancelled()) throw new Error('Pairing cancelled.');
        pairing = pending;
        const qr = renderSVG(pending.url, { border: 4, ecc: 'M' });
        return { url: pending.url, qr: 'data:image/svg+xml;base64,' + Buffer.from(qr).toString('base64') };
      }
      case '/api/check': {
        const pending = pairing;
        if (!pending || checking === pending) throw new Error('Restart pairing to get a fresh code.');
        if (pending.phone) {
          if (Date.now() >= pending.expires || --pending.attempts < 0) {
            pairing = null;
            throw new Error('Code expired. Restart pairing to get a new one.');
          }
          if (body.code !== pending.code) throw new Error('Check the six-digit code and try again.');
          finishPairing(pending.phone);
        } else {
          checking = pending;
          try {
            const phone = await pending.check();
            if (phone && pending === pairing && connected()) finishPairing(phone);
          } finally { if (checking === pending) checking = null; }
        }
        break;
      }
      case '/api/cancel':
        generation++;
        pairing = null;
        break;
      case '/api/disconnect':
        generation++;
        pairing = null;
        if (testing) testing.cancelled = true;
        save({ ...current, phone: null, mode: 'remind' }, home);
        break;
      case '/api/cancel-test':
        if (testing) testing.cancelled = true;
        break;
      case '/api/enable-replies':
      case '/api/test':
        return test(current, path === '/api/enable-replies', body, connected);
      default:
        throw new Error('Unknown request.');
    }
    return status();
  };
}

export async function startServer(options = {}) {
  const key = challenge();
  const files = staticFiles();
  const blocked = readFileSync(new URL('../public/robots.txt', import.meta.url), 'utf8')
    .split('\n').filter(s => s.startsWith('User-agent: ') && !s.endsWith('*')).map(s => s.slice(12).toLowerCase());
  const api = setupAPI(options);
  let origin;
  const server = createServer({ requestTimeout: 10000, headersTimeout: 8000 }, async (req, res) => {
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'");
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    const reply = (code, data) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if ('http://' + req.headers.host !== origin || (req.url !== '/robots.txt' &&
        blocked.some(agent => req.headers['user-agent']?.toLowerCase().includes(agent)))) {
      return reply(403, { error: 'Local setup only.' });
    }
    if (req.method === 'GET' && files.has(req.url)) {
      const [mime, data] = files.get(req.url);
      res.writeHead(200, { 'Content-Type': mime });
      return res.end(data);
    }
    if (req.method !== 'POST' || !req.url.startsWith('/api/') || req.url.includes('?')) {
      return reply(404, { error: 'Not found.' });
    }
    if (req.headers.origin !== origin || req.headers['x-nudge'] !== key ||
        req.headers['content-type'] !== 'application/json') {
      return reply(403, { error: 'Open the setup link printed in your terminal.' });
    }
    let body;
    try {
      let data = '';
      req.setEncoding('utf8');
      for await (const chunk of req) {
        data += chunk;
        if (data.length > 4096) return reply(413, { error: 'Request too large.' });
      }
      body = JSON.parse(data);
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    } catch {
      return reply(400, { error: 'Invalid request.' });
    }
    try {
      reply(200, await api(req.url, body, () => !res.destroyed));
    } catch (error) {
      reply(400, { error: error.code ? 'Check your local files and notification permissions.' : error.message });
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = 'http://127.0.0.1:' + server.address().port;
  return { url: origin + '/#' + key, server };
}
