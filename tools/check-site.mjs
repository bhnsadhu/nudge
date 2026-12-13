import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium, devices, webkit } from 'playwright';

const site = 'https://nudge.bhanusadhu.com';
const command = 'npx --yes github:bhnsadhu/nudge setup';

async function verifyExport() {
  const names = ['index.html', 'home.css', 'home.js', 'mark.svg', 'wave.svg', 'robots.txt', 'inter.woff2', 'inter-license.txt', 'reply.html', 'reply.css', 'reply.js'];
  for (const name of names) {
    const response = await fetch(site + '/' + (name === 'index.html' ? '' : name === 'reply.html' ? 'reply' : name));
    assert.equal(response.status, 200, name);
    assert.ok(Buffer.from(await response.arrayBuffer()).equals(readFileSync(new URL('../dist/' + name, import.meta.url))),
      'Live asset differs from build: ' + name);
  }
  for (const path of ['/setup', '/app.js', '/api/status', '/src/server.mjs']) {
    const response = await fetch(site + path);
    assert.equal(response.status, 404, path);
  }
  console.log('Production matches the static export. Setup and the local API are absent.');
}

async function check(browserType, options) {
  const browser = await browserType.launch(browserType === chromium ?
    { executablePath: process.env.CHROME_PATH || undefined } : {});
  try {
    const page = await browser.newPage({ ...options, reducedMotion: 'reduce' });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('requestfailed', request => errors.push(request.url()));
    page.on('response', response => { if (response.status() >= 400) errors.push(response.url()); });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: {
        writeText: async value => { window.copied = value; },
      } });
    });
    await page.goto(site);
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.locator('[data-local], input[type=password]').count(), 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    for (const button of await page.locator('[data-start]').all()) {
      await button.click();
      await page.locator('#copy').click();
      assert.equal(await page.evaluate(() => window.copied), command);
      await page.locator('button[aria-label="Close"]').click();
      await page.waitForSelector('dialog', { state: 'hidden' });
    }
    if (options.isMobile) {
      await page.click('#menu');
      await page.click('nav a[href="#apps"]');
      assert.equal(await page.isVisible('nav'), false);
    }
    await page.click('#try');
    for (const kind of ['imessage', 'slack', 'discord', 'telegram', 'mail', 'ntfy']) {
      await page.click('[data-app="' + kind + '"]');
      assert.equal(await page.getAttribute('#demo', 'data-kind'), kind);
      if (kind === 'mail' || kind === 'ntfy') {
        assert.equal(await page.isVisible('#answers'), false);
        assert.match(await page.innerText('#delivery'), /Reminder sent/);
      } else {
        await page.click('[data-answer="Apple Pay"]');
        assert.match(await page.innerText('#receipt'), /Continuing with Apple Pay/);
        await page.click('#replay');
        await page.click('#reminder');
        assert.equal(await page.isVisible('#answers'), false);
      }
    }
    for (const item of await page.locator('details').all()) {
      if (!(await item.locator('p').isVisible())) await item.locator('summary').click();
    }
    assert.equal(await page.locator('details:not([open])').count(), 0);
    assert.deepEqual(errors, []);
    console.log(browserType.name(), options.viewport.width, 'passed install, demo, FAQ and navigation checks');
  } finally {
    await browser.close();
  }
}

await verifyExport();
await check(chromium, { viewport: { width: 1440, height: 900 } });
await check(webkit, devices['iPhone 13']);
