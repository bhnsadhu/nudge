import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

export function validateSlack(phone) {
  return phone?.kind === 'slack' && typeof phone.token === 'string' && /^xoxb-[\w-]{10,400}$/.test(phone.token) &&
    typeof phone.userId === 'string' && /^[UW][A-Z0-9]{5,31}$/.test(phone.userId);
}

const scopes = ['im:write', 'chat:write', 'im:history'];
const scopeError = 'Give the Slack bot im:write, chat:write and im:history, then reinstall it.';
const timestamp = value => typeof value === 'string' && /^\d{10}\.\d{6}$/.test(value);

function readAnswer(message, channel, userId, id, code) {
  if (message?.type !== 'message' || message.subtype || message.bot_id || message.app_id || message.edited ||
      message.user !== userId || (message.channel && message.channel !== channel) ||
      !timestamp(message.ts) || message.ts <= id || typeof message.text !== 'string' ||
      (message.thread_ts && message.thread_ts !== id)) return;
  let text = message.text.trim();
  const prefix = /^P-[0-9A-F]{6}(?=\s|$)/i.exec(text)?.[0];
  if (prefix) {
    if (prefix.toUpperCase() !== code) return;
    text = text.slice(prefix.length).trim();
  } else if (message.thread_ts !== id) return;
  if (text && text.length <= 2000) return text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
}

export function slack(phone, request = fetch) {
  if (!validateSlack(phone)) throw new Error('Check your Slack bot token and member ID.');
  const { token, userId } = phone;
  let channel, pending;
  let nextPost = 0;

  async function call(method, body, query, timeout = 6000) {
    const suffix = query ? '?' + new URLSearchParams(query) : '';
    let response, result;
    try {
      response = await request('https://slack.com/api/' + method + suffix, {
        method: body ? 'POST' : 'GET', body: JSON.stringify(body),
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json; charset=utf-8' },
        redirect: 'error', signal: AbortSignal.timeout(timeout),
      });
      if (response.status !== 429) result = await response.json();
    } catch {
      if (response?.status >= 400 && response.status < 500 && response.status !== 408) {
        throw new Error('Slack rejected the request. Check your bot token and app installation.');
      }
      throw Object.assign(new Error('Cannot reach Slack. Check your connection and retry.'), { retryAfter: 2000 });
    }
    if (response.status === 408 || response.status >= 500 ||
        ['internal_error', 'fatal_error', 'request_timeout'].includes(result?.error)) {
      throw Object.assign(new Error('Slack is temporarily unavailable. Try again later.'), { retryAfter: 2000 });
    }
    if (response.status === 429 || result?.error === 'ratelimited') {
      const seconds = Number(response.headers?.get('retry-after'));
      const error = new Error('Slack is rate limiting the app. Try again later.');
      error.retryAfter = Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds * 1000) : 60_000;
      throw error;
    }
    if (result?.error === 'missing_scope') throw new Error(scopeError);
    if (response.ok === false || result?.ok !== true) {
      throw new Error('Slack rejected the request. Check your bot token, member ID and app installation.');
    }
    if (method === 'conversations.open') {
      const granted = response.headers?.get('x-oauth-scopes')?.split(/,\s*/);
      if (granted && scopes.some(scope => !granted.includes(scope))) throw new Error(scopeError);
    }
    return result;
  }

  async function verify() {
    const { channel: dm } = await call('conversations.open', { users: userId, return_im: true });
    if (!/^D[A-Z0-9]+$/.test(dm?.id) || dm.is_im !== true || dm.user !== userId) {
      throw new Error('Slack could not verify a direct message with that member.');
    }
    channel = dm.id;
  }

  async function send(text, interactive = false, active = () => true) {
    if (!channel) await verify();
    const code = interactive ? 'P-' + randomBytes(3).toString('hex').toUpperCase() : undefined;
    if (code) text += `\n\nReply in this thread or send ${code} followed by your answer in this DM. ` +
      `To switch to your laptop, reply !laptop in this thread or send ${code} !laptop.`;
    const tooLong = text.length > 4000;
    if (Date.now() < nextPost) await sleep(nextPost - Date.now());
    if (!active()) return;
    nextPost = Date.now() + 1000;
    const posted = await call('chat.postMessage', {
      channel, text: tooLong ? 'Nudge · This question is too long for Slack. Check your laptop.' : text,
      mrkdwn: false, parse: 'none', unfurl_links: false, unfurl_media: false,
    });
    if (posted.channel !== channel || !timestamp(posted.ts)) {
      throw new Error('Slack did not confirm delivery to this DM.');
    }
    pending = code && !tooLong ? { id: posted.ts, code } : undefined;
    if (!tooLong) return posted.ts;
  }

  async function reply(id, deadline, active = () => true) {
    if (!pending || pending.id !== id) return;
    const { code } = pending;
    pending = undefined;
    const open = () => Date.now() < deadline && active();
    // Each API has its own rate limit and can see new messages at different times.
    const feeds = [
      { method: 'conversations.history', query: { channel, oldest: id, limit: 15 } },
      { method: 'conversations.replies', query: { channel, oldest: id, limit: 15, ts: id } },
    ];
    async function poll(feed) {
      if (Date.now() < feed.retryAt) return [];
      const timeout = Math.max(1, Math.min(6000, deadline - Date.now()));
      try {
        const { messages } = await call(feed.method, undefined, feed.query, timeout);
        if (!Array.isArray(messages)) throw new Error('Slack returned an unexpected message list.');
        const fresh = messages.filter(m => timestamp(m?.ts) && m.ts > feed.query.oldest);
        for (const { ts } of fresh) if (ts > feed.query.oldest) feed.query.oldest = ts;
        return fresh;
      } catch (error) {
        if (!open()) return [];
        feed.retryAt = error.retryAfter ? Date.now() + error.retryAfter : Infinity;
        if (!error.retryAfter) throw error;
        return [];
      }
    }
    while (open()) {
      // A thread lookup can fail while a coded DM is still readable, or vice versa.
      const results = await Promise.allSettled(feeds.map(poll));
      if (!open()) return;
      if (results.every(result => result.status === 'rejected')) throw results[0].reason;
      const messages = results.flatMap(result => result.value ?? []);
      messages.sort((a, b) => a.ts.localeCompare(b.ts));
      for (const message of messages) {
        const answer = readAnswer(message, channel, userId, id, code);
        if (answer) return answer;
      }
      if (feeds.every(feed => feed.retryAt >= deadline)) return;
      await sleep(Math.min(2000, deadline - Date.now()));
    }
  }

  return { verify, send, reply };
}
