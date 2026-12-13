import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { mail, validateMail } from '../src/mail.mjs';

const phone = { kind: 'mail', address: 'person+phone@example.com' };

function setup(destination = phone, platform = 'darwin') {
  const sent = [];
  const deliver = async (script, payload) => sent.push({ script, data: JSON.parse(payload) });
  return { channel: mail(destination, { platform, deliver }), sent };
}

test('Apple Mail accepts a single email address and rejects header injection before delivery', async () => {
  assert.equal(validateMail(phone), true);
  assert.equal(validateMail({ ...phone, address: 'name.first@Example.co.uk' }), true);
  assert.equal(validateMail(null), false);
  assert.equal(validateMail({ ...phone, kind: 'imessage' }), false);
  for (const address of [undefined, 1, '+15555555555', 'invalid', 'one@a.org,two@b.org',
    'test <test@example.com>', 'a@example.org\r\nBcc: hidden@example.org', 'a@b.org\n',
    'a@b.org\0', 'a..a@b.org', 'a@-b.org', 'a'.repeat(65) + '@example.com']) {
    const destination = { ...phone, address };
    assert.equal(validateMail(destination), false);
    const { channel, sent } = setup(destination);
    await assert.rejects(channel.send('Test'), /email address/);
    assert.deepEqual(sent, []);
  }
});

test('verification is local and only active Mac reminders can send', async () => {
  const unsupported = setup(phone, 'linux');
  await assert.rejects(unsupported.channel.send('Reminder'), /requires a Mac/);
  assert.deepEqual(unsupported.sent, []);
  const { channel, sent } = setup();
  await channel.verify();
  assert.equal(channel.reply, undefined);
  await assert.rejects(channel.send('Private question', true), /reminders only/);
  await assert.rejects(channel.send('Invalid\0text'), /Invalid/);
  await channel.send('Cancelled reminder', false, () => false);
  assert.deepEqual(sent, []);
});

test('a static compose-only script keeps the recipient and reminder in stdin', async () => {
  const { channel, sent } = setup();
  const body = 'Quotes 🦋 " & do shell script "example"\nSecond line';
  await channel.send(body);
  assert.equal(sent.length, 1);
  const [{ script, data }] = sent;
  assert.deepEqual(data, [phone.address, body]);
  assert.match(script, /tell application id "com\.apple\.mail"/);
  assert.match(script, /subject:"Nudge reminder", content:bodyText/);
  assert.match(script, /new to recipient .*address:addressText/);
  assert.match(script, /if \(send outgoingNote\) is not true then error/);
  assert.doesNotMatch(script, /person\+phone|do shell script|mailbox|inbox|account|bcc recipient/i);
});

test('Mail errors reveal neither the address nor the reminder', async () => {
  const channel = mail(phone, { platform: 'darwin', deliver: async (_, payload) => { throw Error(payload); } });
  await assert.rejects(channel.send('Private'), error =>
    /Automation/.test(error.message) && !/Private|person\+phone/.test(error.message));
});

test('compile the Mail script without executing it', { skip: process.platform !== 'darwin' }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'nudge-mail-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { channel, sent } = setup();
  await channel.send('Test');
  execFileSync('/usr/bin/osacompile', ['-o', join(dir, 'send.scpt')], { input: sent[0].script, timeout: 10000 });
});
