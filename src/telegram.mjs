import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

export const challenge = () => randomBytes(18).toString('base64url');

export function telegram(token, request = fetch) {
  if (!/^\d{5,16}:[\w-]{25,100}$/.test(token)) throw new Error('Check the token from BotFather.');
  return async function call(method, body = {}, timeout = 6000) {
    let response, result;
    try {
      response = await request(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, redirect: 'error',
        body: JSON.stringify(body), signal: AbortSignal.timeout(timeout),
      });
      result = await response.json().catch(() => null);
    } catch {
      throw Object.assign(new Error('Could not reach Telegram. Check the connection and try again.'), { retryAfter: 2000 });
    }
    if (result?.ok) return result.result;
    const errors = {
      401: 'Telegram rejected the bot token. Check it with BotFather.',
      403: 'Open your bot in Telegram and unblock it.',
      409: 'Another service is using this bot. Create a dedicated bot for Nudge.',
      429: 'Telegram is rate limiting this bot. Try again later.',
    };
    const status = result?.error_code ?? response.status;
    const error = new Error(errors[status] || 'Telegram rejected the request. Check your bot and retry.');
    if (status === 429) {
      const seconds = result?.parameters?.retry_after;
      error.retryAfter = Number.isSafeInteger(seconds) && seconds > 0 ? seconds * 1000 : 5000;
    } else if (status === 408 || status >= 500 || (!result && response.ok)) error.retryAfter = 2000;
    throw error;
  };
}

export function inbox(call) {
  let offset;
  return async function poll(seconds, deadline = Infinity) {
    const updates = await call('getUpdates', {
      offset, timeout: seconds, allowed_updates: ['message', 'callback_query'],
    }, Math.max(1, Math.min(deadline - Date.now(), seconds * 1000 + 4000)));
    if (updates.length) offset = updates.at(-1).update_id + 1;
    return updates;
  };
}

function privateSender(chat, from) {
  return chat?.type === 'private' && Number.isSafeInteger(chat.id) && chat.id > 0 &&
    from?.is_bot === false && chat.id === from.id;
}

export async function beginPairing(token, call = telegram(token)) {
  const user = await call('getMe');
  if (!user?.is_bot || !/^[a-zA-Z0-9_]{5,32}$/.test(user.username)) throw new Error('Invalid bot.');
  if ((await call('getWebhookInfo')).url) throw new Error('This bot already uses a webhook. Create a new bot.');
  const code = challenge();
  const poll = inbox(call);
  const expires = Date.now() + 300_000;
  let retryAt = 0;
  return {
    url: `https://t.me/${user.username}?start=${code}`,
    async check() {
      if (Date.now() >= expires) throw new Error('Pairing expired. Start again for a fresh code.');
      if (Date.now() < retryAt) return null;
      let updates;
      try { updates = await poll(3, expires); }
      catch (error) {
        if (!error.retryAfter || Date.now() + error.retryAfter >= expires) throw error;
        retryAt = Date.now() + error.retryAfter;
        return null;
      }
      if (Date.now() >= expires) throw new Error('Pairing expired. Start again for a fresh code.');
      for (const { message } of updates) {
        if (message?.text === '/start ' + code && privateSender(message.chat, message.from) && !message.forward_origin) {
          return { token, chatId: message.chat.id, username: user.username };
        }
      }
      return null;
    },
  };
}

export function send(call, chatId, text, keyboard) {
  return call('sendMessage', {
    chat_id: chatId, text, protect_content: true, link_preview_options: { is_disabled: true },
    reply_markup: keyboard ? { inline_keyboard: keyboard } : undefined,
  });
}

function readReply(update, chatId, messageId, nonce, choices) {
  const { message, callback_query: tap } = update;
  if (tap) {
    if (!privateSender(tap.message?.chat, tap.from) || tap.from.id !== chatId ||
        tap.message.message_id !== messageId) return;
    if (tap.data === nonce + ':local') return { local: true };
    const choice = choices.find((_, i) => tap.data === nonce + ':' + i);
    if (choice) return { answer: choice };
  } else if (message && privateSender(message.chat, message.from) && message.from.id === chatId &&
             message.reply_to_message?.message_id === messageId && !message.forward_origin &&
             typeof message.text === 'string' && message.text.trim() && message.text.length <= 2000) {
    return { answer: message.text.trim() };
  }
}

// A reply can affect only the hook that sent the original question, while it is still alive.
export async function askPhone(call, chatId, prompt, seconds, active = () => true) {
  const poll = inbox(call);
  const deadline = Date.now() + seconds * 1000;
  const answers = Object.create(null);
  const expired = async () => {
    if (!active()) return;
    await send(call, chatId, prompt.title + '. The phone reply window closed. Check your laptop to continue.')
      .catch(() => {});
  };
  for (const [i, question] of prompt.questions.entries()) {
    if (!active()) return;
    if (Date.now() >= deadline) return expired();
    const nonce = challenge();
    const keyboard = question.choices.map((text, index) => [{ text, callback_data: nonce + ':' + index }]);
    keyboard.push([{ text: 'Answer on laptop', callback_data: nonce + ':local' }]);
    const position = prompt.questions.length > 1 ? ` (${i + 1}/${prompt.questions.length})` : '';
    const body = prompt.title + position + '\n\n' + question.body;
    const secondsLeft = Math.max(1, Math.ceil((deadline - Date.now()) / 1000));
    const hint = `\n\n${question.choices.length ? 'Tap a choice or use' : 'Use'} Reply on this message within ${secondsLeft}s.`;
    const { message_id } = await send(call, chatId, body + hint, keyboard);
    if (!Number.isSafeInteger(message_id) || message_id < 1) return;
    let reply;
    try {
      while (!reply && active() && Date.now() < deadline) {
        let updates;
        try {
          updates = await poll(Math.min(8, Math.ceil((deadline - Date.now()) / 1000)), deadline);
        } catch (error) {
          if (!active() || Date.now() >= deadline) break;
          if (!error.retryAfter) throw error;
          const resume = Date.now() + error.retryAfter;
          if (resume >= deadline) break;
          while (Date.now() < resume && active()) await sleep(Math.min(1000, resume - Date.now()));
          continue;
        }
        if (Date.now() >= deadline || !active()) break;
        for (const update of updates) {
          reply = readReply(update, chatId, message_id, nonce, question.choices);
          if (!reply) continue;
          if (update.callback_query) {
            await call('answerCallbackQuery', { callback_query_id: update.callback_query.id }, 1200).catch(() => {});
          }
          break;
        }
      }
    } finally {
      const status = reply?.answer ? 'Reply received.' : 'Closed. Check your laptop.';
      await call('editMessageText', {
        chat_id: chatId, message_id, text: body + '\n\n' + status, link_preview_options: { is_disabled: true },
        reply_markup: { inline_keyboard: [] },
      }, 2000).catch(() => {});
    }
    if (!reply && Date.now() >= deadline) return expired();
    if (!reply?.answer || !active()) return;
    answers[question.text] = reply.answer;
  }
  return prompt.resolve(answers);
}
