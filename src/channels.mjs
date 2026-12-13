import { mail, validateMail } from './mail.mjs';
import { ntfy, validateNtfy } from './ntfy.mjs';
import { discord, validateDiscord } from './discord.mjs';
import { slack, validateSlack } from './slack.mjs';
import { imessage, validateIMessage } from './imessage.mjs';
import { askPhone, send, telegram } from './telegram.mjs';

export const names = { imessage: 'iMessage', slack: 'Slack', discord: 'Discord', telegram: 'Telegram', mail: 'Email', ntfy: 'ntfy' };
export const supportsReplies = phone => ['imessage', 'slack', 'discord', 'telegram'].includes(kindOf(phone));

// Existing Telegram connections have no kind field.
export const kindOf = phone => phone ? (phone.kind ?? 'telegram') : null;

export function validPhone(phone) {
  if (!phone || typeof phone !== 'object' || Array.isArray(phone)) return false;
  switch (kindOf(phone)) {
    case 'imessage': return validateIMessage(phone);
    case 'mail': return validateMail(phone);
    case 'ntfy': return validateNtfy(phone);
    case 'slack': return validateSlack(phone);
    case 'discord': return validateDiscord(phone);
    case 'telegram': return Number.isSafeInteger(phone.chatId) && phone.chatId > 0 &&
      typeof phone.token === 'string' && /^[a-zA-Z0-9_]{5,32}$/.test(phone.username);
    default: return false;
  }
}

export function channelFor(phone, { call, makeChannel } = {}) {
  if (!validPhone(phone)) throw new Error('Invalid destination. Check your settings.');
  if (makeChannel) return makeChannel(phone);
  switch (kindOf(phone)) {
    case 'imessage': return imessage(phone);
    case 'mail': return mail(phone);
    case 'ntfy': return ntfy(phone);
    case 'slack': return slack(phone);
    case 'discord': return discord(phone);
    case 'telegram': {
      call ??= telegram(phone.token);
      return {
        send: text => send(call, phone.chatId, text),
        ask: (prompt, wait, active) => askPhone(call, phone.chatId, prompt, wait, active),
      };
    }
  }
}

// Plain-text destinations use the same answer contract as inline buttons.
export async function askChannel(channel, prompt, wait, active) {
  if (channel.ask) return channel.ask(prompt, wait, active);
  const deadline = Date.now() + wait * 1000;
  const canSend = () => Date.now() < deadline && active();
  const answers = Object.create(null);
  for (const [index, q] of prompt.questions.entries()) {
    if (!active()) return;
    const remaining = Math.ceil((deadline - Date.now()) / 1000);
    if (remaining <= 0) break;
    const part = prompt.questions.length === 1 ? '' : ` (${index + 1}/${prompt.questions.length})`;
    const choices = q.choices.length ? q.choices.map((label, i) => `${i + 1} = ${label}`).join(' · ') + '\n' : '';
    const text = `${prompt.title}${part}\n\n${q.body}\n\n${choices}Answer within ${remaining}s.`;
    const id = await channel.send(text, true, canSend, { deadline, choices: q.choices });
    if (!id || !active()) return;
    const reply = await channel.reply(id, deadline, active);
    if (!active()) return;
    if (Date.now() >= deadline) break;
    const value = reply?.trim();
    if (!value || value === '!laptop' || value.length > 2000) return;
    answers[q.text] = (/^[1-8]$/.test(value) && q.choices[Number(value) - 1]) || value;
  }
  if (!active()) return;
  if (Object.keys(answers).length < prompt.questions.length) {
    await channel.send(prompt.title + '. The phone reply window closed. Check your laptop to continue.', false, active).catch(() => {});
    return;
  }
  return prompt.resolve(answers);
}
