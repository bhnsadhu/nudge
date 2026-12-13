import { setTimeout as sleep } from 'node:timers/promises';

const snowflake = value => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value) &&
  BigInt(value) < (1n << 64n);

export function validateDiscord(phone) {
  return phone?.kind === 'discord' && typeof phone.token === 'string' &&
    /^[\w.-]{20,256}$/.test(phone.token) && snowflake(phone.channelId) && snowflake(phone.userId);
}

const VIEW = 1n << 10n;
const REQUIRED = VIEW | (1n << 11n) | (1n << 16n); // Send Messages and Read Message History
const flags = value => typeof value === 'string' && /^\d+$/.test(value) ? BigInt(value) : 0n;

export function discord(phone, request = fetch) {
  if (!validateDiscord(phone)) throw new Error('Check your Discord bot token, channel ID and user ID.');
  const { token, userId, channelId } = phone;
  const channel = '/channels/' + channelId;
  let pending;

  async function call(path, body, timeout = 6000) {
    let response;
    try {
      response = await request('https://discord.com/api/v10' + path, {
        method: body ? 'POST' : 'GET', body: JSON.stringify(body),
        headers: {
          Authorization: 'Bot ' + token, 'Content-Type': 'application/json',
          'User-Agent': 'DiscordBot (https://github.com/bhnsadhu/nudge, 0.2)',
        },
        redirect: 'error', signal: AbortSignal.timeout(timeout),
      });
      if (response.ok) return await response.json();
    } catch {
      throw Object.assign(new Error('Cannot reach Discord. Check your connection and retry.'), { retryAfter: 2000 });
    }
    if (response.status === 408 || response.status >= 500) {
      throw Object.assign(new Error('Discord is temporarily unavailable. Try again later.'), { retryAfter: 2000 });
    }
    if (response?.status === 429) {
      const delay = Number(response.headers?.get('Retry-After'));
      const error = new Error('Discord is rate limiting the bot. Try again later.');
      error.retryAfter = Number.isFinite(delay) && delay > 0 ? Math.ceil(delay * 1000) : 5000;
      throw error;
    }
    if (response?.status === 401) throw new Error('Discord rejected the bot token.');
    throw new Error('Check your Discord IDs and the bot’s access to the channel.');
  }

  // Recheck before every send in case the private channel became public after pairing.
  async function checkChannel() {
    const info = await call(channel);
    if (info?.id !== channelId || info.type !== 0 || !snowflake(info.guild_id) ||
        !info.permission_overwrites?.some(rule =>
          rule.type === 0 && rule.id === info.guild_id && (flags(rule.deny) & VIEW))) {
      throw new Error('Choose a private server text channel that denies View Channel to @everyone.');
    }
  }

  async function verify() {
    const me = await call('/users/@me');
    if (!me?.bot || !snowflake(me.id) || me.id === userId) {
      throw new Error('Use a bot token and your own Discord user ID.');
    }
    await checkChannel();
    for (const id of [me.id, userId]) {
      const member = await call(channel + '/permissions/member/' + id);
      if ((flags(member?.permissions) & REQUIRED) !== REQUIRED) {
        throw new Error('Give yourself and the bot View Channel, Send Messages and Read Message History.');
      }
    }
  }

  async function send(text, interactive = false, active = () => true) {
    const instructions = 'Use Reply on this message and keep the bot mention on. Reply with !laptop to switch to your laptop.';
    const content = interactive ? text + '\n\n' + instructions : text;
    const tooLong = content.length > 2000;
    await checkChannel();
    if (!active()) return;
    const message = await call(channel + '/messages', {
      content: tooLong ? 'Nudge · This question is too long for Discord. Check your laptop.' : content,
      allowed_mentions: { parse: [] }, flags: 4,
    });
    if (message?.channel_id !== channelId || !snowflake(message.id) || !snowflake(message.author?.id)) {
      throw new Error('Discord did not confirm delivery to this channel.');
    }
    pending = interactive && !tooLong ? { id: message.id, botId: message.author.id } : undefined;
    if (!tooLong) return message.id;
  }

  async function reply(id, deadline, active = () => true) {
    if (!pending || pending.id !== id) return;
    const { botId } = pending;
    pending = undefined;
    let cursor = id;
    while (Date.now() < deadline && active()) {
      let messages;
      try {
        messages = await call(channel + '/messages?after=' + cursor + '&limit=50', undefined,
          Math.max(1, Math.min(6000, deadline - Date.now())));
      } catch (error) {
        if (!active() || Date.now() >= deadline) return;
        if (!error.retryAfter) throw error;
        const resume = Date.now() + error.retryAfter;
        if (resume >= deadline) return;
        while (Date.now() < resume && active()) await sleep(Math.min(2000, resume - Date.now()));
        continue;
      }
      if (!active() || Date.now() >= deadline) return;
      if (!Array.isArray(messages)) throw new Error('Discord returned an unexpected message list.');
      for (const message of messages.toReversed()) {
        if (message?.channel_id !== channelId || !snowflake(message.id) || BigInt(message.id) <= BigInt(cursor)) continue;
        cursor = message.id;
        const ref = message.message_reference;
        if (message.type !== 19 || message.webhook_id || message.author?.id !== userId || message.author.bot ||
            ref?.message_id !== id || ref.channel_id !== channelId || (ref.type ?? 0) !== 0 ||
            typeof message.content !== 'string') continue;
        const answer = message.content.trim().replace(new RegExp('^<@!?' + botId + '>\\s*'), '');
        if (answer && answer.length <= 2000) return answer;
      }
      await sleep(Math.min(2000, deadline - Date.now()));
    }
  }

  return { verify, send, reply };
}
