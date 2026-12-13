import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const relay = 'https://ntfy.sh/';
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const topicFor = (direction, secret) =>
  'nudge-' + createHash('sha256').update(`v1.${direction}.${secret}`).digest('hex').slice(0, 32);

function receipt(key, topic, replyIv) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(topic));
  const data = Buffer.concat([cipher.update('received.' + replyIv), cipher.final(), cipher.getAuthTag()]);
  return `v1.${iv.toString('base64url')}.${data.toString('base64url')}`;
}

function answer(line, key, topic) {
  if (!line || line.length > 8192) return;
  try {
    const event = JSON.parse(line);
    if (event?.event !== 'message' || event.topic !== topic || typeof event.message !== 'string') return;
    const parts = /^v1\.([\w-]{16})\.([\w-]{23,3355})$/.exec(event.message);
    if (!parts) return;
    const data = Buffer.from(parts[2], 'base64url');
    if (data.toString('base64url') !== parts[2] || data.length > 2500 + 16) return;
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(parts[1], 'base64url'), { authTagLength: 16 });
    decipher.setAAD(Buffer.from(topic));
    decipher.setAuthTag(data.subarray(-16));
    const text = utf8.decode(Buffer.concat([decipher.update(data.subarray(0, -16)), decipher.final()]));
    if (text.length <= 2000 && text.trim() && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) {
      return { value: text.trim(), replyIv: parts[1] };
    }
  } catch {
    // The public stream may contain malformed JSON, invalid UTF-8 or unauthenticated messages.
  }
}

// Subscribe once and replay the cache in case the answer beat the laptop to the relay.
// If a proxy buffers the stream or the connection drops, fall back to short polls.
async function read(request, key, topic, polling, session) {
  const connection = new AbortController();
  const signal = AbortSignal.any([session, connection.signal]);
  let timer = setTimeout(() => connection.abort(), 6000);
  try {
    const url = relay + topic + '/json?' + (polling ? 'poll=1&' : '') + 'since=all';
    const response = await request(url, { method: 'GET', redirect: 'error', cache: 'no-store', signal });
    if (response.status === 429) {
      const seconds = Number(response.headers.get('retry-after'));
      return { delay: seconds > 0 ? Math.ceil(seconds * 1000) : 5000 };
    }
    if (!response.ok || !response.body) return {};
    const decoder = new TextDecoder();
    let pending = '', size = 0;
    for await (const chunk of response.body) {
      if (signal.aborted || (size += chunk.length) > 65536) return {};
      if (!polling) {
        clearTimeout(timer);
        timer = setTimeout(() => connection.abort(), 60_000);
      }
      const lines = (pending + decoder.decode(chunk, { stream: true })).split('\n');
      pending = lines.pop();
      for (const line of lines) {
        const reply = answer(line, key, topic);
        if (reply) return reply;
      }
    }
    return answer(pending + decoder.decode(), key, topic) ?? {};
  } catch {
    return {};
  } finally {
    clearTimeout(timer);
    connection.abort();
  }
}

export function createLink({ deadline, choices = [] }, request = fetch) {
  if (!Number.isSafeInteger(deadline) || deadline <= 0 || !Array.isArray(choices) || choices.length > 8 ||
      ![...choices].every(label => typeof label === 'string' && label.trim() && label.length <= 48 &&
        label.isWellFormed() && !/[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(label))) {
    throw new Error('Invalid phone reply settings.');
  }
  const key = randomBytes(32);
  const secret = key.toString('base64url');
  const topic = topicFor('reply', secret);
  const ack = topicFor('ack', secret);
  // Apple's link detector can truncate a long, unbroken run of encoded labels.
  const labels = Buffer.from(JSON.stringify([...choices])).toString('base64url').match(/.{1,192}/g).join('~');
  const url = `https://nudge.bhanusadhu.com/reply#v1.${secret}.${Math.floor(deadline / 1000)}.${labels}`;
  let used = false;

  // A fresh key and topic belong to exactly one question and one waiting process.
  async function wait(active = () => true) {
    if (used) return;
    used = true;
    const session = new AbortController();
    const remaining = () => deadline - Date.now();
    function open() {
      if (session.signal.aborted || remaining() <= 0) return false;
      try { return active() === true; } catch { return false; }
    }
    if (!open()) return;
    const expiry = setTimeout(() => session.abort(), Math.min(remaining(), 2_147_483_647));
    const check = setInterval(() => { if (!open()) session.abort(); }, 500);
    try {
      for (let polling = false; open(); polling = true) {
        const { value, replyIv, delay } = await read(request, key, topic, polling, session.signal);
        if (!open()) return;
        if (value) {
          const timeout = Math.min(1500, remaining() - 100);
          if (timeout > 0) {
            try {
              const response = await request(relay, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, redirect: 'error',
                body: JSON.stringify({ topic: ack, message: receipt(key, ack, replyIv) }),
                signal: AbortSignal.any([session.signal, AbortSignal.timeout(timeout)]),
              });
              await response.body?.cancel();
            } catch { /* A receipt failure must not lose an authenticated answer. */ }
          }
          return open() ? value : undefined;
        }
        const pause = delay ?? (polling ? 2500 : 0);
        if (pause >= remaining()) return;
        if (pause) await sleep(pause, undefined, { signal: session.signal }).catch(() => {});
      }
    } finally {
      clearTimeout(expiry);
      clearInterval(check);
      session.abort();
    }
  }

  return { url, wait };
}
