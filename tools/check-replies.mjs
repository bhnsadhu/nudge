import { webkit, devices } from 'playwright';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { imessage } from '../src/imessage.mjs';
import { createLink } from '../src/link-reply.mjs';
import { startServer } from '../src/server.mjs';
import { save, load, defaults } from '../src/state.mjs';

// Only --live contacts the public site and publishes a synthetic encrypted test reply.
// No Apple events, personal accounts or local Messages data are used in either mode.
const live = process.argv.includes('--live');
const origin = 'https://nudge.bhanusadhu.com';
const home = mkdtempSync(join(tmpdir(), 'nudge-web-reply-'));
const db = join(home, 'missing.db');
const account = { kind: 'imessage', address: 'test@example.org' };
save({ ...defaults, desktop: false, phone: account }, home);
const events = new Map();
function fakeRelay(url, options) {
  const path = new URL(url).pathname;
  if (options.method === 'POST') {
    const packet = JSON.parse(options.body);
    assert.match(packet.topic, /^nudge-[a-f0-9]{32}$/);
    assert.match(packet.message, /^v1\.[\w-]{16}\.[\w-]+$/);
    const data = { ...packet, event: 'message', id: 'fixture' };
    events.set(data.topic, JSON.stringify(data) + '\n');
    return Response.json(data);
  }
  return new Response(events.get(path.split('/')[1]) || '');
}
const request = live ? fetch : fakeRelay;
let capture;
const { url, server } = await startServer({
  home,
  makeChannel: phone => imessage(phone, {
    platform: 'darwin', database: db,
    makeLink: context => createLink(context, request),
    deliver: async (_, payload) => {
      const [, body] = JSON.parse(payload);
      const link = body.split('\n').at(-1);
      assert.ok(link.startsWith(origin + '/reply#v1.'));
      capture(link);
    },
  }),
});
let browser;
try {
  browser = await webkit.launch();
  const mac = await browser.newPage({ reducedMotion: 'reduce' });
  const phone = await browser.newPage({ ...devices['iPhone 13'], reducedMotion: 'reduce' });
  const errors = [];
  for (const page of [mac, phone]) {
    page.setDefaultTimeout(18000);
    page.on('pageerror', error => errors.push(error.name));
  }
  let requests = 0;
  phone.on('request', r => {
    if (r.url().startsWith('https://ntfy.sh/')) requests++;
    if (r.url().includes('#v1.')) errors.push('fragment in request');
  });
  if (!live) {
    await phone.route('**/*', async route => {
      const r = route.request();
      const target = new URL(r.url());
      if (target.origin === origin) {
        const name = target.pathname === '/reply' ? 'reply.html' : target.pathname.slice(1);
        assert.ok(['reply.html', 'reply.js', 'reply.css', 'mark.svg', 'inter.woff2'].includes(name));
        return route.fulfill({ path: fileURLToPath(new URL('../dist/' + name, import.meta.url)) });
      }
      if (target.origin !== 'https://ntfy.sh') return route.abort();
      const result = fakeRelay(r.url(), { method: r.method(), body: r.postData() });
      return route.fulfill({ body: await result.text(), headers: { 'Access-Control-Allow-Origin': '*' } });
    });
  }
  await mac.goto(url.replace('/#', '/setup#'));
  await mac.click('#reply');
  assert.ok(await mac.isChecked('#link-mode'));
  await mac.click('#direct-mode');
  await mac.click('#verify-start');
  await mac.waitForSelector('#verify-status.error');
  assert.equal(load(home).mode, 'remind');
  await mac.click('#link-mode');
  assert.equal(await mac.isVisible('#verify-status.error'), false);
  const sent = new Promise(resolve => { capture = resolve; });
  await mac.click('#verify-start');
  const link = await Promise.race([sent, new Promise((_, reject) => {
    setTimeout(() => reject(new Error('No test link was delivered')), 5000).unref();
  })]);
  assert.equal(load(home).mode, 'remind');
  await phone.goto(link);
  await phone.waitForSelector('[data-state=ready]');
  assert.equal(requests, 0);
  assert.ok(!new URL(phone.url()).hash);
  assert.equal(await phone.locator('#choices button').count(), 2);
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (process.env.NUDGE_SHOT_DIR) {
    await phone.screenshot({ path: join(process.env.NUDGE_SHOT_DIR, 'phone.png') });
    await mac.locator('#verify').screenshot({ path: join(process.env.NUDGE_SHOT_DIR, 'laptop.png') });
  }
  await phone.locator('#choices button').last().tap();
  await phone.waitForSelector('[data-state=received]');
  await mac.waitForSelector('#reply:checked');
  assert.deepEqual(load(home).phone, { ...account, replyMethod: 'link' });
  assert.equal(load(home).mode, 'reply');
  assert.equal(existsSync(db), false);
  const choices = Array.from({ length: 8 }, (_, i) => i + '藍'.repeat(47));
  const long = createLink({ deadline: Date.now() + 60000, choices });
  const initial = requests;
  await phone.goto(long.url);
  await phone.waitForSelector('[data-state=ready]');
  await phone.waitForSelector('#choices button:nth-child(8)');
  assert.ok((await phone.locator('#choices button').last().textContent()).endsWith(choices[7]));
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.equal(initial, requests);
  if (!live) {
    // Simulate a delayed laptop fetching a typed reply or a handoff from the relay cache.
    for (const value of ['Use the blue theme 🔵', '!laptop']) {
      const next = createLink({ deadline: Date.now() + 16000 }, request);
      const before = requests;
      await phone.goto(next.url);
      await phone.waitForSelector('[data-state=ready]');
      assert.equal(await phone.locator('#choices button').count(), 0);
      assert.equal(requests, before);
      if (value === '!laptop') await phone.tap('#laptop');
      else {
        await phone.fill('#answer', value);
        await phone.tap('#submit');
      }
      await phone.waitForSelector('[data-state=waiting]');
      assert.equal(await next.wait(), value);
      await phone.waitForSelector('[data-state=received]');
      assert.equal(await next.wait(), undefined);
    }
  }
  const before = requests;
  await phone.goto(origin + '/reply#bad');
  await phone.waitForSelector('[data-state=invalid]');
  const expired = createLink({ deadline: Date.now() - 10000 });
  await phone.goto(expired.url);
  await phone.waitForSelector('[data-state=expired]');
  assert.equal(before, requests);
  assert.deepEqual(errors, []);
  console.log(live ? 'Live relay' : 'Local relay', 'passed on iPhone WebKit. Direct access unavailable, link verified and receipt confirmed.');
} finally {
  await browser?.close();
  server.close();
  rmSync(home, { recursive: true, force: true });
}
