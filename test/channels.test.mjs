import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askChannel, validPhone } from '../src/channels.mjs';
import { customPrompt, promptFor } from '../src/prompts.mjs';

test('reject invalid contacts and unsupported providers', () => {
  for (const phone of [null, [], { kind: 'other' }, { kind: 'slack' }, { kind: 'discord' },
    { kind: 'imessage', address: 'wrong' }, { kind: 'telegram' }]) assert.equal(validPhone(phone), false);
});

test('adapters can recheck the connection and deadline before disclosing a question', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  for (const disconnect of [true, false]) {
    let connected = true;
    const result = await askChannel({
      async send(text, interactive, canSend) {
        assert.equal(interactive, true);
        assert.equal(canSend(), true);
        if (disconnect) connected = false;
        else now += 61_000;
        assert.equal(canSend(), false);
      },
    }, customPrompt('Which option?'), 60, () => connected);
    assert.equal(result, undefined);
  }
});

test('multi-part replies are all-or-nothing, including a laptop handoff or interruption', async () => {
  const questions = [
    { question: 'Format?', options: ['JSON', 'CSV'] }, { question: 'Filename?' },
  ];
  const prompt = promptFor('claude', {
    hook_event_name: 'PermissionRequest', tool_name: 'AskUserQuestion', tool_input: { questions },
  });
  for (const final of ['!laptop', undefined, 'result.csv']) {
    const answers = ['2', final];
    const sent = [];
    const response = await askChannel({
      send: async (text, interactive) => { assert.ok(interactive); sent.push(text); return 'id'; },
      reply: async () => answers.shift(),
    }, prompt, 180, () => true);
    assert.equal(sent.length, 2);
    if (final === 'result.csv') {
      const data = response.hookSpecificOutput.decision.updatedInput;
      assert.deepEqual({ ...data.answers }, { 'Format?': 'CSV', 'Filename?': 'result.csv' });
    } else assert.equal(response, undefined);
  }
});

test('a late response triggers one reminder and a disconnect sends nothing further', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  for (const disconnect of [true, false]) {
    let active = true;
    const sent = [];
    const result = await askChannel({
      send: async text => { sent.push(text); return 'id'; },
      reply: async () => { now += 61_000; active = !disconnect; return 'late'; },
    }, customPrompt('What branch?'), 60, () => active);
    assert.equal(result, undefined);
    assert.equal(sent.length, disconnect ? 1 : 2);
    if (!disconnect) {
      assert.match(sent[1], /window closed/);
      assert.ok(!sent[1].includes('branch'));
    }
  }
});
