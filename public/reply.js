(() => {
  const byId = id => document.getElementById(id);
  const panel = byId('panel'), controls = byId('controls'), clock = byId('clock');
  const answer = byId('answer'), choices = byId('choices'), feedback = byId('feedback');
  const utf8 = new TextEncoder();
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const relay = 'https://ntfy.sh/';
  let timer;

  function display(state, title, intro) {
    panel.dataset.state = state;
    byId('title').textContent = title;
    byId('intro').textContent = intro;
    feedback.textContent = '';
    clock.hidden = controls.hidden = state !== 'ready';
    if (controls.hidden) {
      clearInterval(timer);
      answer.value = '';
      choices.replaceChildren();
    }
  }

  function expired() {
    display('expired', 'This link expired', 'Continue on your laptop or open a newer question.');
  }

  function encode(bytes) {
    return btoa(String.fromCharCode(...new Uint8Array(bytes)))
      .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  }

  function decode(value) {
    const raw = atob(value.replaceAll('-', '+').replaceAll('_', '/'));
    const bytes = Uint8Array.from(raw, char => char.charCodeAt(0));
    if (encode(bytes) !== value) throw new Error();
    return bytes;
  }

  async function topicFor(kind, secret) {
    const bytes = await crypto.subtle.digest('SHA-256', utf8.encode('v1.' + kind + '.' + secret));
    return 'nudge-' + Array.from(new Uint8Array(bytes, 0, 16), b => b.toString(16).padStart(2, '0')).join('');
  }

  async function readLink() {
    const fragment = location.hash;
    history.replaceState(null, '', location.pathname);
    const match = /^#v1\.([\w-]{43})\.(\d{1,10})\.([\w~-]{1,3200})$/.exec(fragment);
    if (!match) throw new Error();
    const [, secret, seconds, options] = match;
    const labels = JSON.parse(decoder.decode(decode(options.replaceAll('~', ''))));
    if (!Array.isArray(labels) || labels.length > 8 || labels.some(label =>
      typeof label !== 'string' || !label.trim() || label.length > 48 ||
      /[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(label))) throw new Error();
    const [key, reply, ack] = await Promise.all([
      crypto.subtle.importKey('raw', decode(secret), 'AES-GCM', false, ['encrypt', 'decrypt']),
      topicFor('reply', secret), topicFor('ack', secret),
    ]);
    return { key, reply, ack, labels, expires: Number(seconds) * 1000 };
  }

  const cipher = (topic, iv) => ({ name: 'AES-GCM', iv, additionalData: utf8.encode(topic) });

  async function seal({ key, reply }, bytes) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt(cipher(reply, iv), key, bytes);
    return 'v1.' + encode(iv) + '.' + encode(data);
  }

  async function acknowledged({ key, ack }, text, replyIV) {
    for (const line of text.split('\n')) {
      if (!line || line.length > 4096) continue;
      try {
        const event = JSON.parse(line);
        if (event.event !== 'message' || event.topic !== ack || typeof event.message !== 'string') continue;
        // The receipt binds this exact submission to the link, even if it was opened twice.
        const match = /^v1\.([\w-]{16})\.([\w-]{55})$/.exec(event.message);
        if (!match) continue;
        const data = await crypto.subtle.decrypt(cipher(ack, decode(match[1])), key, decode(match[2]));
        if (decoder.decode(data) === 'received.' + replyIV) return true;
      } catch { /* Ignore untrusted messages and keep checking the stream. */ }
    }
    return false;
  }

  async function request(path, timeout, body) {
    const controller = new AbortController();
    const cancel = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(relay + path, {
        method: body ? 'POST' : 'GET', body, signal: controller.signal,
        credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', redirect: 'error',
      });
      if (response.ok) return await response.text();
    } catch { /* A lost response does not rule out delivery. */ }
    finally { clearTimeout(cancel); }
    return '';
  }

  async function send(link, text) {
    if (panel.dataset.state !== 'ready') return;
    if (Date.now() >= link.expires) return expired();
    const bytes = utf8.encode(text);
    if (!text || text.length > 2000 || bytes.length > 2500) {
      feedback.textContent = text ? 'Shorten your answer and try again.' : 'Type an answer first.';
      return;
    }
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) {
      feedback.textContent = 'Remove control characters from your answer and try again.';
      return;
    }
    display('waiting', 'Sending reply…', 'Keep this page open for confirmation.');
    let message;
    try {
      message = await seal(link, bytes);
    } catch {
      return display('invalid', 'Couldn’t encrypt reply', 'Nothing was sent. Continue on your laptop.');
    }
    if (Date.now() >= link.expires) return expired();
    // Send once. A string body keeps this a simple cross-origin POST.
    const body = JSON.stringify({ topic: link.reply, message });
    const replyIV = message.split('.')[1];
    const result = await request('', Math.min(4000, link.expires - Date.now()), body);
    let sent = false;
    try {
      const event = JSON.parse(result);
      sent = event.event === 'message' && event.topic === link.reply && Boolean(event.id);
    } catch { /* We can still receive an authenticated confirmation. */ }
    display('waiting', sent ? 'Reply sent' : 'Checking delivery…', 'Waiting for your laptop to confirm.');
    const until = Date.now() + 11000;
    while (Date.now() < until) {
      const messages = await request(link.ack + '/json?poll=1&since=all', Math.min(2500, until - Date.now()));
      if (await acknowledged(link, messages, replyIV)) {
        return display('received', 'Reply received', text === '!laptop'
          ? 'Continue on your laptop when you’re ready.'
          : 'Your laptop received your answer. You can close this page.');
      }
      await new Promise(resolve => setTimeout(resolve, Math.min(1400, until - Date.now())));
    }
    if (Date.now() >= link.expires) {
      return display('expired', 'This link expired', sent
        ? 'Your reply was sent, but your laptop didn’t confirm it. Check your laptop to continue.'
        : 'Delivery is uncertain. Check your laptop to continue.');
    }
    display('unconfirmed', sent ? 'Sent, unconfirmed' : 'Delivery unconfirmed',
      'Your laptop didn’t confirm receipt. Check your laptop before answering again.');
  }

  function ready(link) {
    if (Date.now() >= link.expires) return expired();
    for (const [i, label] of link.labels.entries()) {
      const button = document.createElement('button');
      const number = document.createElement('span');
      button.type = 'button';
      number.textContent = String(i + 1);
      button.append(number, label);
      button.addEventListener('click', () => send(link, String(i + 1)));
      choices.append(button);
    }
    byId('answer-form').addEventListener('submit', event => {
      event.preventDefault();
      send(link, answer.value.trim());
    });
    byId('laptop').addEventListener('click', () => send(link, '!laptop'));
    answer.addEventListener('input', () => { feedback.textContent = ''; });
    display('ready', 'Reply to your laptop', link.labels.length
      ? 'Tap a choice to send it, or type your own answer.'
      : 'Answer the question in your notification.');
    function tick() {
      const seconds = Math.ceil((link.expires - Date.now()) / 1000);
      if (seconds <= 0) return expired();
      clock.textContent = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') + ' left';
    }
    timer = setInterval(tick, 1000);
    tick();
  }

  // A second link can open in the same tab with only the fragment changed.
  window.addEventListener('hashchange', () => {
    if (location.hash) location.reload();
  });
  readLink().then(ready).catch(() => {
    display('invalid', 'Invalid reply link', 'Open the original link from your notification or continue on your laptop.');
  });
})();
