import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { configureTool } from '../src/install.mjs';
import { defaults, installRuntime, save, settingsDir } from '../src/state.mjs';

const sqlite = '/usr/bin/sqlite3';
const mac = { skip: process.platform !== 'darwin' || !existsSync(sqlite) };
const phone = { kind: 'imessage', address: 'me@example.com' };
const questions = [{ question: 'Which theme?', options: [{ label: 'Light' }, { label: 'Dark' }] }];

// Only allow SQLite on the fixture. Simulate Messages receiving a self-reply
// through the actual JSON stdin bridge without ever running AppleScript.
const preloadSource = String.raw`
  import { appendFileSync, promises as fs } from 'node:fs';
  import { createHash, webcrypto } from 'node:crypto';
  import { join } from 'node:path';
  import { PassThrough } from 'node:stream';
  import net from 'node:net';
  import cp from 'node:child_process';
  import { syncBuiltinESMExports } from 'node:module';
  const home = process.env.HOME;
  const link = process.env.REPLY_METHOD === 'link';
  const db = join(home, 'Library', 'Messages', 'chat.db');
  const sqlite = '/usr/bin/sqlite3';
  const { execFile, execFileSync } = cp;
  function blocked() {
    process.exitCode = 1;
    throw new Error('Unexpected external I/O');
  }
  // Act as the phone using only the link handed to the mocked Messages app.
  let sentBody;
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  async function relay(url, { method, body }) {
    if (!sentBody) blocked();
    const [, secret, , options] = new URL(sentBody.split('\n').at(-1)).hash.split('.');
    const labels = JSON.parse(Buffer.from(options, 'base64url'));
    const topicFor = kind => 'nudge-' + createHash('sha256').update('v1.' + kind + '.' + secret)
      .digest('hex').slice(0, 32);
    const reply = topicFor('reply'), ack = topicFor('ack');
    const key = await webcrypto.subtle.importKey('raw', Buffer.from(secret, 'base64url'),
      'AES-GCM', false, ['encrypt', 'decrypt']);
    if (method === 'GET' && url === 'https://ntfy.sh/' + reply + '/json?since=all') {
      const answer = String(labels.indexOf('Dark') + 1);
      const data = await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: Buffer.from(reply) },
        key, Buffer.from(answer));
      const message = 'v1.' + Buffer.from(iv).toString('base64url') + '.' + Buffer.from(data).toString('base64url');
      return new Response(JSON.stringify({ topic: reply, event: 'message', message }) + '\n');
    }
    if (method === 'POST' && url === 'https://ntfy.sh/') {
      const { topic, message } = JSON.parse(body);
      const [version, nonce, data] = message.split('.');
      if (topic !== ack || version !== 'v1') blocked();
      const receipt = await webcrypto.subtle.decrypt({
        name: 'AES-GCM', iv: Buffer.from(nonce, 'base64url'), additionalData: Buffer.from(ack),
      }, key, Buffer.from(data, 'base64url'));
      if (Buffer.from(receipt).toString() !== 'received.' + Buffer.from(iv).toString('base64url')) blocked();
      appendFileSync(join(home, 'receipt'), 'ok');
      return new Response();
    }
    blocked();
  }
  net.Socket.prototype.connect = blocked;
  globalThis.fetch = link ? relay : blocked;
  if (link) fs.access = blocked;
  cp.spawn = cp.spawnSync = cp.exec = cp.execSync = cp.execFileSync = cp.fork = blocked;
  cp.execFile = (program, args, options, callback) => {
    if (program === sqlite) {
      if (link) blocked();
      const expected = ['-init', '/dev/null', '-batch', '-bail', '-readonly', '-json', db];
      if (JSON.stringify(args) !== JSON.stringify(expected)) blocked();
      return execFile(sqlite, ['-safe', ...expected], { timeout: 2000 }, callback);
    }
    if (program !== '/usr/bin/osascript' || !args[1]?.includes('com.apple.MobileSMS')) blocked();
    const stdin = new PassThrough();
    let json = '';
    stdin.setEncoding('utf8');
    stdin.on('data', chunk => { json += chunk; });
    stdin.on('end', () => {
      const [address, body] = JSON.parse(json);
      sentBody = body;
      appendFileSync(join(home, 'sent.jsonl'), JSON.stringify({ address, body }) + '\n');
      const code = body.match(/Reply with (\d{6}),/)?.[1];
      if (code) {
        if (link) blocked();
        const sql = "INSERT INTO message VALUES('" + code + " 2',NULL,'iMessage',0,1,0);" +
          "INSERT INTO chat_message_join VALUES(1,last_insert_rowid());";
        execFileSync(sqlite, ['-safe', '-init', '/dev/null', '-batch', '-bail', db], { input: sql, timeout: 2000 });
      }
      callback(null, '');
    });
    return { stdin };
  };
  syncBuiltinESMExports();
`;

function fixture(t, tool, { link = false, createDb = !link } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'nudge-imessage-runtime-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const database = join(home, 'Library', 'Messages', 'chat.db');
  if (createDb) {
    mkdirSync(dirname(database), { recursive: true });
    execFileSync(sqlite, ['-safe', '-init', '/dev/null', '-batch', '-bail', database], {
      env: { HOME: home }, input: `
        CREATE TABLE message(text TEXT, attributedBody BLOB, service TEXT, handle_id INTEGER,
          is_from_me INTEGER, associated_message_type INTEGER);
        CREATE TABLE chat(chat_identifier TEXT, style INTEGER);
        CREATE TABLE chat_message_join(chat_id INTEGER, message_id INTEGER);
        CREATE TABLE handle(id TEXT);
        INSERT INTO chat VALUES('me@example.com',45);
      `,
    });
  }
  installRuntime(home);
  const destination = link ? { ...phone, replyMethod: 'link' } : phone;
  save({ ...defaults, phone: destination, desktop: false, mode: 'reply' }, home);
  configureTool(tool, true, home);
  const form = tool === 'claude';
  const event = form ? 'PermissionRequest' : 'PreToolUse';
  const file = join(home, '.' + tool, form ? 'settings.json' : 'hooks.json');
  const command = JSON.parse(readFileSync(file, 'utf8')).hooks[event][0].hooks[0].command;
  const script = join(home, '.local', 'share', 'nudge', 'src', 'hook.mjs');
  assert.ok(command.includes(script) && command.endsWith(' ' + tool));

  const preload = join(home, 'offline.mjs');
  writeFileSync(preload, preloadSource);
  const result = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, script, tool], {
    cwd: home, env: { HOME: home, REPLY_METHOD: link ? 'link' : 'direct' }, encoding: 'utf8', timeout: 6000,
    input: JSON.stringify({ hook_event_name: event, tool_name: form ? 'AskUserQuestion' : 'request_user_input',
      tool_input: { questions } }),
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.equal(existsSync(join(settingsDir(home), 'inbox.lock')), false);
  if (link) assert.equal(readFileSync(join(home, 'receipt'), 'utf8'), 'ok');
  const sent = JSON.parse(readFileSync(join(home, 'sent.jsonl'), 'utf8'));
  assert.equal(sent.address, phone.address);
  return { body: sent.body, stdout: result.stdout, database };
}

for (const tool of ['claude', 'codex']) {
  function assertAnswer(stdout) {
    const { hookSpecificOutput: output } = JSON.parse(stdout);
    const answers = { 'Which theme?': 'Dark' };
    if (tool === 'claude') {
      assert.equal(output.hookEventName, 'PermissionRequest');
      assert.deepEqual(output.decision, { behavior: 'allow', updatedInput: { questions, answers } });
    } else {
      assert.equal(output.hookEventName, 'PreToolUse');
      assert.equal(output.permissionDecision, 'deny');
      assert.deepEqual(JSON.parse(output.permissionDecisionReason.split('\n').at(-1)), answers);
    }
  }

  test('installed ' + tool + ' hook delivers a numbered iMessage reply over stdio', mac, t => {
    const { body, stdout } = fixture(t, tool);
    assert.match(body, /^\[Nudge\] .*needs an answer/);
    assert.match(body, /Which theme\?/);
    assert.match(body, /2 = Dark/);
    assert.match(body, /Reply with \d{6},/);
    assertAnswer(stdout);
  });

  test('installed ' + tool + ' hook handles an encrypted reply link without Messages storage',
    { skip: process.platform !== 'darwin' }, t => {
      const { body, stdout, database } = fixture(t, tool, { link: true });
      assert.equal(existsSync(dirname(database)), false);
      assert.match(body, /Which theme\?/);
      assert.doesNotMatch(body, /Reply with \d{6},/);
      const url = new URL(body.split('\n').at(-1));
      assert.equal(url.origin + url.pathname + url.search, 'https://nudge.bhanusadhu.com/reply');
      assert.match(url.hash, /^#v1\.[\w-]{43}\.\d+\.[\w-]+$/);
      assert.deepEqual(JSON.parse(Buffer.from(url.hash.split('.')[3], 'base64url')), ['Light', 'Dark']);
      assert.ok(!stdout.includes(url.hash.split('.')[1]));
      assertAnswer(stdout);
    });
}

test('installed hook sends only a generic reminder when Messages storage is unavailable', mac, t => {
  const { body, stdout, database } = fixture(t, 'codex', { createDb: false });
  assert.equal(body, '[Nudge] Codex needs an answer. Check your laptop to continue.');
  assert.equal(stdout, '');
  assert.equal(existsSync(database), false);
});
