import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { defaults, save, takeInbox } from '../src/state.mjs';

const destinations = {
  imessage: { address: 'fixture@example.com' },
  mail: { address: 'fixture@example.com' },
  ntfy: { topic: 'nudge-' + 'a'.repeat(32) },
  telegram: { token: '123456:' + 'z'.repeat(30), chatId: 1234, username: 'fixture_bot' },
  slack: { token: 'xoxb-for-tests-only', userId: 'U123456' },
  discord: { token: 'test-application-token', channelId: '123', userId: '456' },
};

const tools = {
  claude: ['settings.json', 'Stop', 'last_assistant_message', 'Claude Code'],
  codex: ['hooks.json', 'Stop', 'last_assistant_message', 'Codex'],
  gemini: ['settings.json', 'AfterAgent', 'prompt_response', 'Gemini CLI'],
  cursor: ['hooks.json', 'afterAgentResponse', 'text', 'Cursor'],
};

// Preload in the child before the installed script imports its transports.
const offline = String.raw`
  import cp from 'node:child_process';
  import { appendFileSync } from 'node:fs';
  import { syncBuiltinESMExports } from 'node:module';
  import net from 'node:net';
  import { PassThrough } from 'node:stream';
  function blocked() {
    process.exitCode = 1;
    throw Error('Unexpected external I/O');
  }
  const sent = (kind, text) => appendFileSync('sent', JSON.stringify([kind, text]) + '\n');
  net.Socket.prototype.connect = blocked;
  cp.spawn = cp.spawnSync = cp.exec = cp.execSync = cp.execFileSync = cp.fork = blocked;
  cp.execFile = (program, args, opts, callback) => {
    if (program !== '/usr/bin/osascript') blocked();
    const kind = args[1].includes('com.apple.mail') ? 'mail' :
      args[1].includes('com.apple.MobileSMS') ? 'imessage' : blocked();
    const stdin = new PassThrough();
    let input = '';
    stdin.setEncoding('utf8').on('data', chunk => { input += chunk; });
    stdin.on('end', () => {
      const [recipient, text] = JSON.parse(input);
      if (recipient !== 'fixture@example.com') blocked();
      sent(kind, text);
      callback(null, '');
    });
    return { stdin };
  };
  syncBuiltinESMExports();
  globalThis.fetch = async (url, { body }) => {
    const { hostname, pathname } = new URL(url);
    const data = body && JSON.parse(body);
    if (hostname === 'slack.com' && pathname === '/api/conversations.open') {
      return Response.json({ ok: true, channel: { user: 'U123456', id: 'D123456', is_im: true } });
    }
    if (hostname === 'discord.com' && pathname === '/api/v10/channels/123') {
      return Response.json({ id: '123', guild_id: '999', type: 0,
        permission_overwrites: [{ id: '999', type: 0, deny: '1024' }] });
    }
    if (hostname === 'ntfy.sh' && data.title === 'Nudge') sent('ntfy', data.message);
    else if (hostname === 'slack.com' && pathname === '/api/chat.postMessage') sent('slack', data.text);
    else if (hostname === 'discord.com' && pathname.endsWith('/messages')) sent('discord', data.content);
    else if (hostname === 'api.telegram.org' && pathname.endsWith('/sendMessage')) sent('telegram', data.text);
    else blocked();
    return Response.json({ ok: true, result: { message_id: 1 }, ts: '1700000000.000001',
      channel: 'D123456', channel_id: '123', id: '222', author: { id: '777' }, topic: data.topic, event: 'message' });
  };
`;

test('installed commands send only reminders while another session owns the inbox',
  { skip: process.platform === 'win32' }, t => {
    const home = mkdtempSync(join(tmpdir(), "nudge O'Neil $HOME "));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const preload = join(home, 'offline.mjs');
    writeFileSync(preload, offline);
    const run = (program, args, event) => {
      const result = spawnSync(program, args, {
        cwd: home, encoding: 'utf8', input: JSON.stringify(event), timeout: 5000,
        env: { HOME: home, NODE_OPTIONS: '--import=' + pathToFileURL(preload).href },
      });
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stderr, '');
      return result.stdout;
    };
    const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
    run(process.execPath, [cli, 'enable']);
    const release = takeInbox(home);
    const sent = join(home, 'sent');
    for (const [tool, [file, event, field, title]] of Object.entries(tools)) {
      const { hooks } = JSON.parse(readFileSync(join(home, '.' + tool, file), 'utf8'));
      const group = hooks[event][0];
      const command = (group.hooks?.[0] ?? group).command;
      for (const [kind, details] of Object.entries(destinations)) {
        if (process.platform !== 'darwin' && details.address) continue;
        const mode = ['mail', 'ntfy'].includes(kind) ? 'remind' : 'reply';
        save({ ...defaults, desktop: false, mode, phone: { kind, ...details } }, home);
        writeFileSync(sent, '');
        const output = run('/bin/sh', ['-c', command], { hook_event_name: event, [field]: 'Which private branch?' });
        assert.equal(output, event === 'Stop' ? '' : '{}\n');
        const prefix = kind === 'imessage' ? '[Nudge] ' : '';
        assert.equal(readFileSync(sent, 'utf8'), JSON.stringify([kind,
          prefix + title + ' needs an answer. Check your laptop to continue.']) + '\n', tool + ' via ' + kind);
        assert.equal(takeInbox(home), undefined);
      }
    }
    release();
    run(process.execPath, [cli, 'disable']);
  });
