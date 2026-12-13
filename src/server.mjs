import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { renderSVG } from 'uqr';
import { configureTool, inspectTools } from './install.mjs';
import { notifyDesktop, route } from './relay.mjs';
import { load, save, installRuntime } from './state.mjs';
import { telegram, challenge, beginPairing, send } from './telegram.mjs';

function staticFiles() {
  const files = new Map();
  for (const [name, type] of Object.entries({
    'index.html': 'text/html', 'style.css': 'text/css', 'app.js': 'text/javascript',
    'mark.svg': 'image/svg+xml', 'robots.txt': 'text/plain',
  })) {
    const body = readFileSync(new URL('../public/' + name, import.meta.url));
    files.set(name === 'index.html' ? '/' : '/' + name, [type + '; charset=utf-8', body]);
  }
  const font = import.meta.resolve('@fontsource-variable/public-sans/files/public-sans-latin-wght-normal.woff2');
  files.set('/public.woff2', ['font/woff2', readFileSync(new URL(font))]);
  return files;
}

const sample = {
  title: 'Psst test',
  questions: [{ text: 'color', body: 'Which theme should I use?', choices: ['Dark', 'Light'] }],
  resolve: answers => answers.color,
};

function setupAPI({ home = homedir(), connect = telegram, notify = notifyDesktop }) {
  let pairing;
  let generation = 0;
  let checking;
  let testing = false;
  const status = () => {
    const { phone, desktop, mode, wait } = load(home);
    return { desktop, mode, wait, username: phone?.username ?? null, tools: inspectTools(home) };
  };

  return async (path, body) => {
    const current = load(home);
    switch (path) {
      case '/api/status':
        break;
      case '/api/tool':
        if (!['claude', 'codex'].includes(body.tool)) throw new Error('Unknown tool.');
        if (body.enabled === true) installRuntime(home);
        configureTool(body.tool, body.enabled, home);
        break;
      case '/api/settings':
        save({ ...current, desktop: body.desktop, mode: body.mode, wait: body.wait }, home);
        break;
      case '/api/pair': {
        if (current.phone) throw new Error('Disconnect the current phone first.');
        if (typeof body.token !== 'string') throw new Error('Paste a bot token to continue.');
        const attempt = ++generation;
        pairing = null;
        const token = body.token.trim();
        const pending = await beginPairing(token, connect(token));
        if (attempt !== generation || load(home).phone) throw new Error('Pairing cancelled.');
        pairing = pending;
        const qr = renderSVG(pending.url, { border: 4, ecc: 'M' });
        return { url: pending.url, qr: 'data:image/svg+xml;base64,' + Buffer.from(qr).toString('base64') };
      }
      case '/api/check': {
        const pending = pairing;
        if (!pending || checking === pending) throw new Error('Restart pairing to get a fresh code.');
        checking = pending;
        try {
          const phone = await pending.check();
          if (phone && pending === pairing && !load(home).phone) {
            save({ ...load(home), phone }, home);
            pairing = null;
          }
        } finally { if (checking === pending) checking = null; }
        break;
      }
      case '/api/cancel':
        generation++;
        pairing = null;
        break;
      case '/api/disconnect':
        generation++;
        pairing = null;
        save({ ...current, phone: null, mode: 'remind' }, home);
        break;
      case '/api/test': {
        if (testing) throw new Error('A test is already running.');
        testing = true;
        try {
          const { phone, mode, desktop } = current;
          if (!phone) {
            if (!desktop) throw new Error('Turn on desktop alerts or connect Telegram first.');
            await notify('Test notification');
            return { message: 'Desktop alert requested. Check your notification settings if it did not appear.' };
          }
          const call = connect(phone.token);
          if (mode === 'remind') {
            await send(call, phone.chatId, 'Psst test. Your reminders are connected.');
            return { message: 'Telegram accepted the test reminder.' };
          }
          const answer = await route(sample, { home, call, notify });
          return { message: answer ? 'Phone reply received.' : 'No reply received. Check your laptop.' };
        } finally { testing = false; }
      }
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
    if (req.headers.origin !== origin || req.headers['x-psst'] !== key ||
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
      reply(200, await api(req.url, body));
    } catch (error) {
      reply(400, { error: error.code ? 'Check your local files and notification permissions.' : error.message });
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = 'http://127.0.0.1:' + server.address().port;
  return { url: origin + '/#' + key, server };
}
