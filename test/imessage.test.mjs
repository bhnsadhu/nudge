import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { imessage, validateIMessage } from '../src/imessage.mjs';

const phone = { kind: 'imessage', address: 'person@example.com' };
const sqlite = '/usr/bin/sqlite3';
const dbTest = { skip: !existsSync(sqlite) };
const active = () => true;

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "nudge user's test "));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const database = join(dir, 'synthetic.db');
  const sent = [];
  const deliver = async (script, payload) => sent.push({ script, data: JSON.parse(payload) });
  const messages = imessage(phone, { database, platform: 'darwin', deliver });
  const execute = sql => execFileSync(sqlite, ['-init', '/dev/null', '-batch', '-bail', database], { input: sql });
  const code = () => sent.at(-1).data[1].match(/Reply with (\d{6}),/)[1];
  const read = (id, check = active) => messages.reply(id, Date.now() + 2000, check);
  return { dir, database, sent, execute, messages, code, read };
}

function fixture(t) {
  const context = setup(t);
  const { execute } = context;
  execute(`
    CREATE TABLE message(text TEXT, attributedBody BLOB, service TEXT, handle_id INTEGER,
        is_from_me INTEGER, associated_message_type INTEGER);
    CREATE TABLE chat(chat_identifier TEXT, style INTEGER);
    CREATE TABLE chat_message_join(chat_id INTEGER, message_id INTEGER);
    CREATE TABLE handle(id TEXT);
    INSERT INTO handle VALUES ('PERSON@example.com'), ('stranger@example.com');
    INSERT INTO chat VALUES ('person@example.com',45), ('other@example.com',45), ('person@example.com',43);
  `);
  const insert = (text, { chat = 1, service = 'iMessage', handle = 1, me = 0, type = 0, blob } = {}) => {
    const asBlob = value => "X'" + Buffer.from(value).toString('hex') + "'";
    execute(`INSERT INTO message VALUES(
      ${text ? 'CAST(' + asBlob(text) + ' AS TEXT)' : 'NULL'}, ${blob ? asBlob(blob) : 'NULL'},
      '${service}', ${handle}, ${me}, ${type});
      INSERT INTO chat_message_join VALUES(${chat},last_insert_rowid());`);
  };
  return { ...context, insert };
}

test('accept only one well-formed iMessage destination and require macOS', async () => {
  for (const address of ['+14155550120', 'user.name+tag@Example.co.uk']) {
    assert.equal(validateIMessage({ ...phone, address }), true);
  }
  for (const address of [null, 123, '+0123456789', '4155550120', '+1 415 555 0120', '+1234567890123456',
    'a@b', '@example.com', 'p..p@ex.com', 'bad@-example.com', 'a@example.com\n', 'a@a.org,b@b.org', '";tell']) {
    assert.equal(validateIMessage({ ...phone, address }), false);
  }
  assert.equal(validateIMessage({ ...phone, kind: 'sms' }), false);
  assert.equal(validateIMessage(null), false);
  await assert.rejects(imessage(phone, { platform: 'linux' }).verify(), /requires a Mac/);
  await assert.rejects(imessage(null, { platform: 'darwin' }).verify(), /address/);
});

test('verification and reminders never open the reply database and keep prompt data out of script source', async t => {
  const { messages, sent, database } = setup(t);
  const body = '[Nudge] Quote “test” \n" & do shell script "example"';
  await messages.verify();
  assert.equal(sent.length, 0);
  const id = await messages.send(body);
  assert.equal(await messages.reply(id, Date.now() + 1000, active), undefined);
  assert.equal(existsSync(database), false);
  assert.deepEqual(sent[0].data, [phone.address, body]);
  assert.match(sent[0].script, /service type is iMessage/);
  assert.doesNotMatch(sent[0].script, /SMS account|person@example|do shell script/);
});

test('compile the static Messages AppleScript without sending', { skip: process.platform !== 'darwin' }, async t => {
  const { dir, messages, sent } = setup(t);
  await messages.send('Test');
  execFileSync('/usr/bin/osacompile', ['-o', join(dir, 'send.scpt')], { input: sent[0].script });
});

test('pass a synthetic question through the Foundation stdin bridge alone', { skip: process.platform !== 'darwin' }, async t => {
  const { messages, sent } = setup(t);
  await messages.send('Quotes " and Unicode 🦋\nsecond line');
  const { script, data } = sent[0];
  const bridge = script.split('tell application id')[0] + 'return bodyText';
  assert.doesNotMatch(bridge, /\b(?:tell|send|Messages|MobileSMS)\b/i);
  const text = execFileSync('/usr/bin/osascript', ['-e', bridge], {
    input: JSON.stringify(data), encoding: 'utf8', timeout: 5000,
  });
  assert.equal(text, data[1] + '\n');
});

test('database and send failures are sanitized, with no question sent when reply access fails', async t => {
  const { messages, database, sent } = setup(t);
  await assert.rejects(messages.send('Private', true), e => /Messages data is missing/.test(e.message) && !e.message.includes(database));
  assert.deepEqual(sent, []);
  assert.equal(existsSync(database), false);
  const fail = imessage(phone, { platform: 'darwin', database, deliver: async (_, data) => { throw Error(data); } });
  await assert.rejects(fail.send('Private'), e => /Automation/.test(e.message) && !/Private|person@/.test(e.message));
});

test('only a fresh direct iMessage from the expected sender with the exact prefix can answer', dbTest, async t => {
  const { insert, messages, code, read, sent, database } = fixture(t);
  insert('old message');
  const id = await messages.send('Choose?', true);
  const prefix = code() + ' ';
  assert.ok(sent[0].data[1].startsWith('[Nudge] Choose?'));
  assert.ok(sent[0].data[1].includes(prefix + '!laptop'));
  assert.equal(await read('wrong id'), undefined);
  insert(sent[0].data[1], { me: 1, handle: 0 });
  insert(prefix + 'wrong chat', { chat: 2 });
  insert(prefix + 'group', { chat: 3 });
  insert(prefix + 'wrong service', { service: 'SMS' });
  insert(prefix + 'wrong sender', { handle: 2 });
  insert(prefix + 'reaction', { type: 2001 });
  insert('question ' + prefix + 'embedded');
  insert('000000 wrong code');
  insert(prefix + 'Blue 🦋');
  const before = readFileSync(database);
  assert.equal(await read(id), 'Blue 🦋');
  assert.equal(await read(id), undefined);
  assert.deepEqual(readFileSync(database), before);
});

test('iMessage rechecks the connection after preparing the reply cursor', dbTest, async t => {
  const { messages, sent } = fixture(t);
  let active = true;
  const result = messages.send('Question?', true, () => active);
  active = false;
  assert.equal(await result, undefined);
  assert.deepEqual(sent, []);
});

test('self-chat accepts synchronized outgoing text and skips older rows even with the matching code', dbTest, async t => {
  const { messages, code, read, execute, insert } = fixture(t);
  insert('earlier');
  const id = await messages.send('Which option?', true);
  execute(`UPDATE message SET text='${code()} old' WHERE ROWID=1`);
  insert(code() + ' 2', { me: 1, handle: 0 });
  assert.equal(await read(id), '2');
});

test('typedstream replies accept UTF-8 byte lengths and reject partial, malformed and unanchored text', dbTest, async t => {
  const { messages, code, read, insert } = fixture(t);
  for (const answer of ['short', 'é'.repeat(140), '🏝️'.repeat(40)]) {
    const id = await messages.send('Which option?', true);
    const prefix = code() + ' ';
    const header = Buffer.from('\x04\x0bstreamtyped\x00NSString\x00\x01+');
    const data = Buffer.from(prefix + answer);
    const bytes = data.length <= 127 ? [data.length] : [0x81, data.length & 255, data.length >> 8];
    const blob = Buffer.concat([header, Buffer.from(bytes), data]);
    insert(null, { blob: Buffer.from(prefix + 'bogus') });
    insert(null, { blob: Buffer.from(prefix + 'another malformed candidate') });
    insert(null, { blob: blob.subarray(0, -1) });
    insert(null, { blob: Buffer.concat([header, Buffer.from([8]), Buffer.from(prefix), Buffer.from([0xff])]) });
    const other = Buffer.from('x' + prefix + 'wrong');
    insert(null, { blob: Buffer.concat([header, Buffer.from([other.length]), other]) });
    insert(null, { blob });
    assert.equal(await read(id), answer);
  }
});

test('deadline expiry and disconnect discard an otherwise valid response', dbTest, async t => {
  const { messages, code, read, insert } = fixture(t);
  const first = await messages.send('Question?', true);
  insert(code() + ' late');
  assert.equal(await messages.reply(first, Date.now() - 1, active), undefined);
  const second = await messages.send('Next?', true);
  insert(code() + ' revoked');
  let count = 0;
  assert.equal(await read(second, () => ++count === 1), undefined);
  assert.equal(count, 2);
});

test('a reply link skips the Messages database and expires with its original question', async t => {
  const { database } = setup(t);
  const details = { deadline: Date.now() + 60_000, choices: ['Dark', 'Light'] };
  const url = 'https://nudge.bhanusadhu.com/reply#test';
  let waits = 0, body;
  const provider = imessage({ ...phone, replyMethod: 'link' }, {
    database, platform: 'darwin',
    deliver: async (_, payload) => { body = JSON.parse(payload)[1]; },
    makeLink: input => {
      assert.deepEqual(input, details);
      return { url, wait: async live => { waits++; return live() ? '2' : undefined; } };
    },
  });
  const id = await provider.send('Which?', true, active, details);
  assert.ok(body.endsWith('\n' + url));
  assert.doesNotMatch(body, /Reply with|!laptop/);
  assert.equal(await provider.reply('wrong', details.deadline, active), undefined);
  assert.equal(await provider.reply(id, details.deadline, active), '2');
  assert.equal(await provider.reply(id, details.deadline, active), undefined);
  const cancelled = await provider.send('Which?', true, active, details);
  assert.equal(await provider.reply(cancelled, details.deadline, () => false), undefined);
  await provider.send('Reminder');
  assert.equal(body, '[Nudge] Reminder');
  assert.equal(waits, 1);
  assert.equal(existsSync(database), false);
  assert.equal(validateIMessage({ ...phone, replyMethod: 'unexpected' }), false);
});
