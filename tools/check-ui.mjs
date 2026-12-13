import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { kindOf } from '../src/channels.mjs';
import { startServer } from '../src/server.mjs';
import { load } from '../src/state.mjs';

const forms = {
  ntfy: {},
  mail: { address: 'reader@example.com' },
  imessage: { address: 'phone@example.com' },
  slack: { token: 'xoxb-' + 's'.repeat(32), 'user-id': 'U123ABC456' },
  discord: { token: 'd'.repeat(60), 'user-id': '111111111111111111', 'channel-id': '222222222222222222' },
  telegram: { token: '123456:' + 't'.repeat(32) },
};

// Only the local setup API runs for real. Pair Telegram using the link shown in the browser.
let telegramStart, pairingCode;
const deliveries = [];
const connect = () => async method => {
  if (method === 'getMe') return { is_bot: true, username: 'nudge_demo_bot' };
  if (method === 'getWebhookInfo') return { url: '' };
  assert.equal(method, 'getUpdates');
  if (!telegramStart) return [];
  const text = '/start ' + telegramStart;
  telegramStart = null;
  return [{ update_id: 1, message: { text, chat: { id: 101, type: 'private' }, from: { id: 101, is_bot: false } } }];
};

function makeChannel(phone) {
  return {
    async verify() {},
    async send(text, interactive = false) {
      const match = text.match(/\b\d{6}\b/);
      if (match) pairingCode = match[0];
      else deliveries.push([kindOf(phone), interactive]);
      return 'question';
    },
    async reply(id) {
      assert.equal(id, 'question');
      return 'Dark';
    },
  };
}

async function check(browser, url, home) {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const { origin } = new URL(url);
  await page.route('**/*', async route => {
    const target = new URL(route.request().url());
    if (target.origin !== origin) {
      errors.push('Unexpected request to ' + target.origin);
      return route.abort();
    }
    // Exercise the Mac-only form on other development platforms as well.
    if (process.platform !== 'darwin' && target.pathname.startsWith('/api/')) {
      const response = await route.fetch();
      const data = await response.json();
      if ('mac' in data) data.mac = true;
      return route.fulfill({ response, json: data });
    }
    return route.continue();
  });

  async function request(endpoint, action) {
    const [response] = await Promise.all([page.waitForResponse(origin + '/api/' + endpoint), action()]);
    const data = await response.json();
    assert.ok(response.ok(), endpoint + ' ' + data.error);
    return data;
  }

  async function layout(stage) {
    const overflow = await page.evaluate(async () => {
      await document.fonts.ready;
      return [...document.querySelectorAll('html, body, dialog[open]')]
        .filter(node => node.scrollWidth > node.clientWidth)
        .map(node => [node.id || node.tagName, node.scrollWidth, node.clientWidth]);
    });
    assert.deepEqual(overflow, [], 'Horizontal overflow at ' + stage + ' on ' + page.viewportSize().width + 'px');
    assert.deepEqual(errors, []);
  }

  await page.goto(url);
  assert.equal(new URL(page.url()).hash, '');
  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await layout('home');
    assert.equal(await page.evaluate(() => {
      const x = selector => document.querySelector(selector).getBoundingClientRect().x;
      return Math.abs(x('h1') - x('.brand')) < 1 && Math.abs(x('h1') - x('.apps h2')) < 1;
    }), true);
    await page.click('#try');
    for (const kind of Object.keys(forms)) {
      await page.click('[data-app="' + kind + '"]');
      if (['ntfy', 'mail'].includes(kind)) {
        assert.equal(await page.isVisible('#answers'), false);
        assert.equal(await page.isDisabled('#question'), true);
        assert.match(await page.innerText('#delivery'), /Reminder sent/);
        continue;
      }
      await page.click('[data-answer="Card"]');
      await page.waitForSelector('#replay');
      assert.match(await page.innerText('#receipt'), /Continuing with Card/);
      assert.equal(await page.innerText('#progress'), 'Working again');
      assert.ok(await page.evaluate(() => {
        const reply = document.querySelector('#replay').getBoundingClientRect();
        const apps = document.querySelector('.pick').getBoundingClientRect();
        return reply.right < innerWidth && (reply.bottom < apps.y || reply.x > apps.right);
      }), 'Demo controls overlap at ' + width);
      await page.click('#replay');
    }
    await page.click('#reminder');
    assert.equal(await page.isVisible('#answers'), false);
    await page.click('#question');
    await layout('demo');
  }
  await request('status', () => page.click('header [data-start]'));
  assert.equal(new URL(page.url()).pathname, '/setup');
  await request('tool', () => page.click('#codex'));
  await request('tool', () => page.click('#claude'));
  await request('tool', () => page.click('#gemini'));
  await request('tool', () => page.click('#cursor'));
  await page.reload();
  await page.waitForSelector('#cursor:checked');
  assert.ok(await page.isChecked('#gemini'));
  await page.waitForSelector('#claude:checked');
  assert.ok(await page.isChecked('#codex'));
  console.log('Passed local setup navigation, tool switches and demo at five widths');
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 900 });
    await page.click('#guide');
    await layout('guide');
    await page.click('#help .close');
    for (const [kind, fields] of Object.entries(forms)) {
      pairingCode = undefined;
      deliveries.length = 0;
      await page.click(`#apps [data-kind="${kind}"]`);
      await layout(kind);
      await page.click('#connect');
      await page.waitForSelector('#token-form');
      await layout(kind + ' form');
      if (kind === 'slack') {
        // Capture the actual manifest without touching the system clipboard.
        await page.evaluate(() => {
          Object.defineProperty(navigator, 'clipboard', {
            configurable: true, value: { writeText: async value => { window.manifest = value; } },
          });
        });
        await page.click('#manifest');
        const manifest = JSON.parse(await page.evaluate(() => window.manifest));
        assert.deepEqual(manifest.features.app_home, {
          messages_tab_enabled: true, messages_tab_read_only_enabled: false,
        });
        assert.deepEqual(manifest.oauth_config.scopes.bot.sort(), ['chat:write', 'im:history', 'im:write']);
      }
      for (const [name, value] of Object.entries(fields)) await page.fill('#' + name, value);
      await request('pair', () => page.click('#next'));
      if (kind === 'telegram') {
        await page.waitForSelector('#scan');
        await layout('Telegram QR code');
        const link = new URL(await page.getAttribute('#open-bot', 'href'));
        assert.equal(link.origin + link.pathname, 'https://t.me/nudge_demo_bot');
        telegramStart = link.searchParams.get('start');
        assert.ok(telegramStart);
      } else {
        await page.waitForSelector('#code-form');
        await layout(kind + ' pairing code');
        assert.ok(pairingCode);
        await page.fill('#code', pairingCode);
        await request('check', () => page.click('#confirm-code'));
      }
      await page.waitForSelector('#pair', { state: 'hidden' });
      assert.equal(kindOf(load(home).phone), kind);
      assert.equal(load(home).mode, 'remind');
      await request('test', () => page.click('#test'));
      if (kind === 'ntfy' || kind === 'mail') {
        assert.deepEqual(deliveries, [[kind, false]]);
        assert.ok(await page.isDisabled('#reply'));
        await page.click('#connect');
        await request('disconnect', () => page.click('#remove'));
        await page.waitForSelector('#connect:enabled');
        assert.equal(load(home).phone, null);
        continue;
      }
      await page.click('#reply');
      await page.waitForSelector('#verify');
      assert.equal(await page.isVisible('#methods'), kind === 'imessage');
      if (kind === 'imessage') assert.ok(await page.isChecked('#link-mode'));
      await layout(kind + ' confirmation');
      await request('enable-replies', () => page.click('#verify-start'));
      await page.waitForSelector('#wait');
      const wait = (await page.inputValue('#wait')) === '60' ? '300' : '60';
      await request('settings', () => page.selectOption('#wait', wait));
      const desktop = !await page.isChecked('#desktop');
      await request('settings', () => page.click('#desktop'));
      const status = await request('status', () => page.reload());
      assert.equal(status.kind, kind);
      assert.equal(status.replyMethod, kind === 'imessage' ? 'link' : undefined);
      await page.waitForSelector('#reply:checked');
      assert.equal(await page.inputValue('#wait'), wait);
      assert.equal(await page.isChecked('#desktop'), desktop);
      await page.click('#test');
      await request('test', () => page.click('#verify-start'));
      assert.deepEqual(deliveries, [[kind, false], [kind, true], [kind, true]]);
      await layout(kind + ' connected');
      await page.click('#connect');
      await page.waitForSelector('#disconnect');
      await layout(kind + ' disconnect');
      await request('disconnect', () => page.click('#remove'));
      await page.waitForSelector('#reply:not(:checked)');
      assert.equal(load(home).phone, null);
    }
    await layout('disconnected');
    console.log(`Passed all six pairing flows at ${width}px`);
  }
}

const home = mkdtempSync(join(tmpdir(), 'nudge-ui-'));
let server, browser;
try {
  const setup = await startServer({ home, connect, notify: async () => {}, makeChannel });
  server = setup.server;
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
  await check(browser, setup.url, home);
} finally {
  await browser?.close();
  server?.close();
  rmSync(home, { recursive: true, force: true });
}
