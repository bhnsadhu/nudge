import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { configureTool } from '../src/install.mjs';
import { defaults, installRuntime, save, settingsDir } from '../src/state.mjs';

// Runs in the disposable child before it imports any runtime files.
function mockTransport() {
  let sent = false;
  const ts = '1700000000.000001';
  const channelId = '100000000000000001', userId = '200000000000000002', question = '300000000000000003';
  const ok = payload => ({ ok: true, status: 200, json: async () => payload });
  globalThis.fetch = async (url, { body, method }) => {
    const { hostname, pathname, searchParams } = new URL(url);
    const data = body ? JSON.parse(body) : {};
    if (method === 'POST' && (data.text || data.content)?.includes('Which theme?')) sent = true;

    if (hostname === 'slack.com') {
      const dm = { is_im: true, user: 'U123456', id: 'D123456' };
      if (pathname === '/api/conversations.open') return ok({ ok: true, channel: dm });
      if (pathname === '/api/chat.postMessage') return ok({ ok: true, channel: dm.id, ts });
      if (sent && pathname === '/api/conversations.history') return ok({ ok: true, messages: [] });
      if (sent && pathname === '/api/conversations.replies' && searchParams.get('ts') === ts) {
        return ok({ ok: true, messages: [{ type: 'message', channel: dm.id, user: dm.user,
          ts: '1700000001.000002', thread_ts: ts, text: '2' }] });
      }
    }
    if (hostname === 'discord.com') {
      const channel = '/api/v10/channels/' + channelId;
      if (pathname === channel) return ok({ id: channelId, guild_id: '999', type: 0,
        permission_overwrites: [{ id: '999', type: 0, deny: '1024' }] });
      if (pathname === channel + '/messages' && method === 'POST') {
        return ok({ channel_id: channelId, id: question, author: { id: '500', bot: true } });
      }
      if (sent && pathname === channel + '/messages' && searchParams.get('after') === question) {
        return ok([{ id: '300000000000000004', channel_id: channelId, author: { id: userId },
          type: 19, content: '<@500> 2', message_reference: { channel_id: channelId, message_id: question } }]);
      }
    }
    if (hostname === 'api.telegram.org') {
      if (pathname.endsWith('/sendMessage')) return ok({ ok: true, result: { message_id: 11 } });
      if (sent && pathname.endsWith('/getUpdates')) return ok({ ok: true, result: [{ update_id: 67,
        message: { chat: { type: 'private', id: 1234 }, from: { id: 1234, is_bot: false },
          reply_to_message: { message_id: 11 }, text: 'Dark' } }] });
      if (pathname.endsWith('/editMessageText')) return ok({ ok: true, result: true });
    }
    throw new Error('Unexpected API call');
  };
}

const providers = {
  slack: { kind: 'slack', token: 'xoxb-for-tests-only', userId: 'U123456' },
  discord: { kind: 'discord', token: 'test-application-token', channelId: '100000000000000001', userId: '200000000000000002' },
  telegram: { token: '123456:' + 'z'.repeat(30), chatId: 1234, username: 'fixture_bot' },
};
const questions = [{ question: 'Which theme?', options: [{ label: 'Light' }, { label: 'Dark' }] }];

for (const [name, phone] of Object.entries(providers)) {
  test('installed ' + name + ' relay returns a form answer and hook feedback through stdio', t => {
    const home = mkdtempSync(join(tmpdir(), 'nudge-runtime-'));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    installRuntime(home);
    save({ ...defaults, phone, mode: 'reply', desktop: false }, home);

    const preload = join(home, 'offline.mjs');
    writeFileSync(preload, `
      import net from 'node:net';
      import childProcess from 'node:child_process';
      import { syncBuiltinESMExports } from 'node:module';
      net.Socket.prototype.connect = childProcess.execFile = () => {
        throw new Error('External I/O disabled');
      };
      syncBuiltinESMExports();
      (${mockTransport.toString()})();
    `);
    for (const tool of ['claude', 'codex']) {
      const form = tool === 'claude';
      const event = form ? 'PermissionRequest' : 'PreToolUse';
      configureTool(tool, true, home);
      const config = join(home, '.' + tool, form ? 'settings.json' : 'hooks.json');
      const command = JSON.parse(readFileSync(config, 'utf8')).hooks[event][0].hooks[0].command;
      const script = join(home, '.local', 'share', 'nudge', 'src', 'hook.mjs');
      assert.ok(command.includes(script) && command.endsWith(' ' + tool));

      const result = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, script, tool], {
        cwd: home, env: { HOME: home, USERPROFILE: home }, encoding: 'utf8', timeout: 4000,
        input: JSON.stringify({ hook_event_name: event, tool_name: form ? 'AskUserQuestion' : 'request_user_input',
          tool_input: { questions } }),
      });
      assert.ifError(result.error);
      assert.equal(result.status, 0);
      assert.equal(result.stderr, '');
      assert.ok(!result.stdout.includes(phone.token));
      assert.ok(!existsSync(join(settingsDir(home), 'inbox.lock')));
      const { hookSpecificOutput: output } = JSON.parse(result.stdout);
      assert.equal(output.hookEventName, event);
      if (form) {
        assert.deepEqual(output.decision, { behavior: 'allow', updatedInput: {
          questions, answers: { 'Which theme?': 'Dark' },
        } });
      } else {
        assert.equal(output.permissionDecision, 'deny');
        assert.deepEqual(JSON.parse(output.permissionDecisionReason.split('\n').at(-1)), { 'Which theme?': 'Dark' });
      }
    }
  });
}
