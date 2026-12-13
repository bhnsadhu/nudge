import test from 'node:test';
import assert from 'node:assert/strict';
import { askPhone, beginPairing, telegram } from '../src/telegram.mjs';
import { customPrompt, promptFor } from '../src/prompts.mjs';

const chatId = 437;
const token = '123456:' + 'x'.repeat(30);
const chat = { id: chatId, type: 'private' };
const from = { id: chatId, is_bot: false };
const bot = { is_bot: true, username: 'TestNudgeBot' };

function pairingBot(incoming) {
  return async method => {
    if (method === 'getMe') return bot;
    if (method === 'getWebhookInfo') return { url: '' };
    assert.equal(method, 'getUpdates');
    return incoming.splice(0).map((message, i) => ({ update_id: i, message }));
  };
}

test('pairing requires a fresh challenge and a direct message from the private chat owner', async () => {
  const incoming = [];
  const pairing = await beginPairing(token, pairingBot(incoming));
  const url = new URL(pairing.url);
  assert.equal(url.origin + url.pathname, 'https://t.me/' + bot.username);
  const code = url.searchParams.get('start');
  assert.match(code, /^[a-zA-Z0-9_-]{24}$/);
  assert.ok(!pairing.url.includes(token));
  const start = { from, chat, text: '/start ' + code };
  incoming.push(
    { ...start, text: '/start wrong' },
    { ...start, chat: { ...chat, type: 'group' } },
    { ...start, from: { ...from, id: 87 } },
    { ...start, from: { ...from, is_bot: true } },
    { ...start, from: { ...from, id: -1 }, chat: { ...chat, id: -1 } },
    { ...start, forward_origin: {} },
  );
  assert.equal(await pairing.check(), null);
  incoming.push(start);
  assert.deepEqual(await pairing.check(), { token, chatId, username: bot.username });
});

test('pairing rejects an occupied bot and an expired challenge', async t => {
  await assert.rejects(beginPairing(token, async method =>
    method === 'getMe' ? bot : { url: 'https://example.org' }), /webhook/);
  let now = 0;
  t.mock.method(Date, 'now', () => now);
  const incoming = [];
  const pairing = await beginPairing(token, pairingBot(incoming));
  const code = new URL(pairing.url).searchParams.get('start');
  incoming.push({ chat, from, text: '/start ' + code });
  now += 301_000;
  await assert.rejects(pairing.check(), /expired/);
});

test('transport errors never echo bot credentials or server error text', async () => {
  assert.throws(() => telegram('oops'), /BotFather/);
  const failure = telegram(token, async url => { throw new Error(url); });
  await assert.rejects(failure('getMe'), e => !e.message.includes(token) && /reach Telegram/.test(e.message));
  const busy = telegram(token, async () => ({
    json: async () => ({ ok: false, error_code: 409, description: token }),
  }));
  await assert.rejects(busy('getUpdates'), e => !e.message.includes(token) && /Another service/.test(e.message));
});

// Drive the real reply parser with the IDs and random callback data Nudge just sent.
function phone(...steps) {
  const sent = [], edited = [], acknowledged = [], offsets = [];
  let update = 100;
  async function call(method, body) {
    if (method === 'sendMessage') {
      sent.push(body);
      return { message_id: sent.length };
    }
    if (method === 'editMessageText') return edited.push(body);
    if (method === 'answerCallbackQuery') return acknowledged.push(body.callback_query_id);
    assert.equal(method, 'getUpdates');
    offsets.push(body.offset);
    const next = steps.shift();
    assert.ok(next, 'Unexpected extra poll');
    const message_id = sent.length;
    const buttons = sent.at(-1).reply_markup.inline_keyboard.flat();
    const tap = (index, override) => ({
      callback_query: {
        id: 'tap-' + message_id, from, message: { chat, message_id },
        data: buttons.at(index).callback_data, ...override,
      },
    });
    const reply = (text, override) => ({
      message: { chat, from, text, reply_to_message: { message_id }, ...override },
    });
    return next({ reply, tap, buttons }).map(item => ({ update_id: update++, ...item }));
  }
  return { call, sent, edited, acknowledged, offsets };
}

test('wrong chat, sender, message, nonce and choice cannot answer a waiting prompt', async () => {
  const prompt = promptFor('codex', {
    hook_event_name: 'PreToolUse', tool_name: 'request_user_input_async',
    tool_input: { questions: [{ title: 'Which branch?', options: ['main', 'dev'] }] },
  });
  const fake = phone(
    ({ tap, reply, buttons }) => [
      tap(0, { from: { ...from, id: 999 }, message: { chat: { ...chat, id: 999 }, message_id: 1 } }),
      tap(0, { message: { chat, message_id: 88 } }),
      tap(0, { data: 'other:0' }),
      tap(0, { data: buttons[0].callback_data.replace(/:0$/, ':9') }),
      tap(0, { from: { ...from, is_bot: true } }),
      reply('forwarded', { forward_origin: {} }),
      reply('wrong owner', { from: { ...from, id: 999 } }),
      reply('wrong chat', { chat: { ...chat, type: 'group' } }),
      reply('stale', { reply_to_message: { message_id: 88 } }),
      reply('unthreaded', { reply_to_message: undefined }),
      reply('   '), reply('x'.repeat(2001)),
    ],
    ({ reply }) => [reply('  release  ')],
  );
  const result = await askPhone(fake.call, chatId, prompt, 30);
  assert.deepEqual(fake.offsets, [undefined, 112]);
  assert.deepEqual(fake.acknowledged, []);
  assert.deepEqual(JSON.parse(result.hookSpecificOutput.permissionDecisionReason.split('\n').at(-1)), {
    'Which branch?': 'release',
  });
});

function form(tool, questions) {
  const claude = tool === 'claude';
  return promptFor(tool, {
    hook_event_name: claude ? 'PermissionRequest' : 'PreToolUse',
    tool_name: claude ? 'AskUserQuestion' : 'request_user_input',
    tool_input: { questions },
  });
}

for (const tool of ['claude', 'codex']) {
  for (const count of [1, 2]) {
    test(tool + ' returns ' + count + ' answer(s) with the matching hook contract', async () => {
      const questions = [
        { question: 'Theme?', options: [{ label: 'Day', description: 'Light' }, { label: 'Night' }] },
        { question: 'Pages?', multiSelect: true, options: ['Home', 'Profile'] },
      ].slice(0, count);
      const expected = { 'Theme?': 'Night' };
      if (count === 2) expected['Pages?'] = 'Home, Profile';
      const fake = phone(
        ({ tap }) => [tap(1)],
        ({ reply, buttons }) => {
          assert.deepEqual(buttons.map(button => button.text), ['Answer on laptop']);
          return [reply('obsolete', { reply_to_message: { message_id: 1 } }), reply('Home, Profile')];
        },
      );
      const { hookSpecificOutput: output } = await askPhone(fake.call, chatId, form(tool, questions), 30);
      assert.equal(fake.sent.length, count);
      assert.equal(fake.edited.length, count);
      assert.deepEqual(fake.acknowledged, ['tap-1']);
      assert.match(fake.sent[0].text, /Day.*Light/);
      for (const message of fake.sent) {
        assert.equal(message.chat_id, chatId);
        assert.ok(message.protect_content && message.link_preview_options.is_disabled);
      }
      for (const edited of fake.edited) assert.deepEqual(edited.reply_markup.inline_keyboard, []);
      if (tool === 'claude') {
        assert.equal(output.hookEventName, 'PermissionRequest');
        assert.equal(output.decision.behavior, 'allow');
        assert.deepEqual(output.decision.updatedInput.questions, questions);
        assert.deepEqual({ ...output.decision.updatedInput.answers }, expected);
        assert.equal(output.decision.updatedPermissions, undefined);
      } else {
        assert.equal(output.hookEventName, 'PreToolUse');
        assert.equal(output.permissionDecision, 'deny');
        assert.deepEqual(JSON.parse(output.permissionDecisionReason.split('\n').at(-1)), expected);
      }
    });
  }
}

test('laptop handoff drops partial results and closes the remaining keyboard', async () => {
  const prompt = form('claude', [{ question: 'Color?' }, { question: 'Style?' }]);
  const fake = phone(({ reply }) => [reply('Blue')], ({ tap }) => [tap(-1)]);
  assert.equal(await askPhone(fake.call, chatId, prompt, 30), undefined);
  assert.match(fake.edited.at(-1).text, /laptop/);
  assert.deepEqual(fake.edited.at(-1).reply_markup.inline_keyboard, []);
});

test('late replies and replies after a disconnect cannot resume a session', async t => {
  let now = 0;
  t.mock.method(Date, 'now', () => now);
  for (const disconnect of [true, false]) {
    let active = true;
    const fake = phone(({ reply }) => {
      if (disconnect) active = false;
      else now += 30_000;
      return [reply('stale')];
    });
    assert.equal(await askPhone(fake.call, chatId, customPrompt('Color?'), 30, () => active), undefined);
    assert.match(fake.edited[0].text, /laptop/);
    assert.equal(fake.sent.length, disconnect ? 1 : 2);
    if (!disconnect) {
      assert.match(fake.sent[1].text, /window closed.*laptop/);
      assert.doesNotMatch(fake.sent[1].text, /Color/);
      assert.equal(fake.sent[1].reply_markup, undefined);
    }
  }
});

test('Stop skips ordinary completions and recursive hooks, sharing only the last question paragraph', async () => {
  const stop = { hook_event_name: 'Stop', last_assistant_message: 'Build succeeded.\n\nContinue?' };
  assert.equal(promptFor('codex', { ...stop, stop_hook_active: true }), null);
  assert.equal(promptFor('claude', { ...stop, last_assistant_message: 'Ready.' }), null);
  const fake = phone(({ reply }) => [reply('Continue tests')]);
  const result = await askPhone(fake.call, chatId, promptFor('codex', stop), 30);
  assert.equal(result.decision, 'block');
  assert.match(result.reason, /Continue tests/);
  assert.match(fake.sent[0].text, /Continue\?/);
  assert.doesNotMatch(fake.sent[0].text, /Build succeeded/);
});

test('local-only permission requests never become approval buttons or leak command text', () => {
  for (const tool of ['claude', 'codex']) {
    for (const action of ['Bash', 'ExitPlanMode', 'apply_patch', 'mcp__service__update']) {
      const prompt = promptFor(tool, {
        hook_event_name: 'PermissionRequest', tool_name: action, tool_input: { command: token },
      });
      assert.deepEqual(Object.keys(prompt), ['title']);
      assert.ok(!prompt.title.includes(token));
    }
    assert.equal(promptFor(tool, { hook_event_name: 'PreToolUse', tool_name: 'Bash' }), null);
  }
  assert.equal(promptFor('claude', { hook_event_name: 'Notification', notification_type: 'idle_prompt' }), null);
  assert.deepEqual(Object.keys(promptFor('claude', { hook_event_name: 'Elicitation' })), ['title']);
});

test('sensitive, ambiguous or oversized forms fall back to a generic reminder in full', () => {
  for (const question of [
    { question: 'Access token?' }, { question: token }, { question: 'Color?', isSecret: true },
    { title: 'Color?', is_secret: true }, { question: 'x'.repeat(2701) }, { question: 'hidden\u202e?' },
    { question: 'Color?', options: [{ label: 'A', description: 'password' }] },
    { question: 'First?' },
  ]) {
    assert.deepEqual(Object.keys(form('codex', [{ question: 'First?' }, question])), ['title']);
  }
  assert.throws(() => customPrompt('Paste API_KEY'), /secrets/);
  const stop = promptFor('claude', { hook_event_name: 'Stop', last_assistant_message: token + '\n\nContinue?' });
  assert.deepEqual(Object.keys(stop), ['title']);
});
