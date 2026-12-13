const el = id => document.getElementById(id);
if (/^#[\w-]{24}$/.test(location.hash)) {
  sessionStorage.setItem('setup', location.hash.slice(1));
  history.replaceState(null, '', location.pathname);
}
const key = sessionStorage.getItem('setup');
const apps = {
  mail: { name: 'Email', detail: 'Reminders from Apple Mail on this Mac.', reminders: true },
  ntfy: { name: 'ntfy', detail: 'Push reminders on iPhone and Android.', reminders: true },
  imessage: {
    name: 'iMessage', detail: 'Send through Messages on this Mac.',
    tip: 'Start your reply with the six-digit code and a space. Self-messages can arrive silently. Check Messages on your iPhone.',
    example: 'Send 482135 followed by your answer.', prefix: '482135 ',
  },
  slack: {
    name: 'Slack', detail: 'Get a direct message from a bot in your workspace.',
    tip: 'Reply in the thread, or start your DM with the request code and a space. For timely alerts, set Notify Me on Mobile to Immediately in Slack.',
    example: 'Reply in the thread or use code P-D5B701.', prefix: 'P-D5B701 ',
  },
  discord: {
    name: 'Discord', detail: 'Use a private text channel on your server.',
    tip: 'Choose Reply on the message and leave the bot mention on. Enable mobile push for All Messages in this channel.',
    example: 'Use Reply and leave the bot mention on.', prefix: '',
  },
  telegram: {
    name: 'Telegram', detail: 'Pair a personal bot with a QR code.',
    tip: 'Tap a choice or use Reply on the question in your bot chat.',
    example: 'Tap a choice or use Reply.', prefix: '',
  },
};
let state, selected, busy = false, attempt = 0;
const tools = ['claude', 'codex', 'gemini', 'cursor'];
const controls = [...tools, 'desktop', 'reply', 'wait', 'connect', 'test'];
const tabs = [...document.querySelectorAll('#apps button')];

async function api(path, body = {}) {
  let response;
  try {
    response = await fetch('/api/' + path, {
      method: 'POST', headers: { 'X-Nudge': key, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error('Setup closed. Run nudge setup again to reopen it.');
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

function notice(text = '', error = false) {
  el('notice').classList.toggle('error', error);
  el('notice').textContent = text;
  el('notice').hidden = !text;
}

function display(data) {
  state = data;
  selected = state.kind ?? selected ?? (state.mac ? 'imessage' : 'telegram');
  const app = apps[selected];
  const unsupported = ['imessage', 'mail'].includes(selected) && !state.mac;
  for (const id of controls) el(id).disabled = busy;
  for (const tab of tabs) {
    tab.setAttribute('aria-pressed', tab.dataset.kind === selected);
    tab.disabled = busy || Boolean(state.kind);
  }
  for (const [id, tool] of Object.entries(state.tools)) {
    el(id).checked = tool.installed;
    if (['cursor', 'gemini'].includes(id)) {
      el(id + '-status').textContent = (tool.installed ? 'Installed' : 'Off') +
        (id === 'gemini' ? ' · Question and permission reminders' : ' · Question reminders');
      continue;
    }
    el(id + '-status').textContent = tool.installed
      ? (id === 'codex' ? 'Installed · Review Nudge in /hooks.' : 'Installed · Restart after changing hooks.')
      : (tool.detected ? 'Settings found on this computer.' : 'Enable to install user-level hooks.');
  }
  el('destination').textContent = app.name;
  el('destination-icon').firstElementChild.setAttribute('href', selected === 'telegram' ? '#plane' : '#message');
  el('paired').textContent = state.kind ? (state.username ? 'Connected to @' + state.username : 'Connected · Disconnect to switch apps.')
    : unsupported ? app.name + ' requires a Mac.' : app.detail;
  el('connect').textContent = state.kind ? 'Disconnect' : 'Connect';
  el('connect').disabled = busy || (!state.kind && unsupported);
  el('connect').className = state.kind ? 'outline' : 'primary';
  el('desktop').checked = state.desktop;
  el('test').disabled = busy || !(state.kind || state.desktop);
  el('test').querySelector('span').textContent = state.kind ? 'Test ' + app.name : 'Test desktop';
  el('reply').disabled = busy || !state.kind || Boolean(app.reminders);
  el('reply').checked = state.mode === 'reply';
  el('time-row').hidden = state.mode !== 'reply';
  el('wait').value = state.wait;
  el('behavior').textContent = app.reminders ? app.name + ' sends reminders only.' : !state.kind ? 'Connect an app to test replies.' :
    state.mode === 'reply' ? 'Supported questions go to ' + app.name + '.' : 'Reminders only. Enable replies with a test.';
  if (state.replyMethod) el('behavior').textContent = state.replyMethod === 'link' ?
    'Tap the link in each iMessage to reply.' : 'Text the code and your answer in Messages.';
}

async function change(path, body, message) {
  if (busy) return;
  busy = true;
  controls.forEach(id => { el(id).disabled = true; });
  tabs.forEach(tab => { tab.disabled = true; });
  notice();
  try {
    const result = await api(path, body);
    if (!result.message) state = result;
    notice(result.message || message);
  } catch (error) {
    notice(error.message, true);
  } finally {
    busy = false;
    display(state);
  }
}

for (const id of tools) {
  el(id).onchange = () => change('tool', { tool: id, enabled: el(id).checked },
    'Restart your tool to reload hooks.' + (id === 'codex' && el(id).checked ? ' Review Nudge in /hooks.' : ''));
}
for (const id of ['desktop', 'wait', 'reply']) {
  el(id).onchange = () => {
    if (id === 'reply' && el(id).checked) {
      el(id).checked = false;
      return verify();
    }
    change('settings', { desktop: el('desktop').checked, wait: Number(el('wait').value),
      mode: el('reply').checked ? 'reply' : 'remind' }, 'Settings saved.');
  };
}
tabs.forEach(tab => {
  tab.onclick = () => {
    selected = tab.dataset.kind;
    notice();
    display(state);
    preview(Boolean(apps[selected].reminders));
  };
});
el('guide').onclick = () => el('help').showModal();
document.querySelectorAll('dialog .close').forEach(btn => { btn.onclick = () => btn.closest('dialog').close(); });
el('test').onclick = () => {
  if (state.mode === 'reply' && state.kind) return verify(true);
  change('test');
};
el('remove').onclick = () => {
  el('disconnect').close();
  change('disconnect', {}, 'Phone disconnected. Saved connection removed.');
};

const pair = el('pair');
function pairError(message) {
  el('pair-error').textContent = message;
  el('pair-error').hidden = !message;
}
el('connect').onclick = () => {
  if (state.kind) return el('disconnect').showModal();
  attempt++;
  pairError('');
  el('pair-title').textContent = 'Connect ' + apps[selected].name;
  el('token-form').hidden = false;
  el('scan').hidden = el('code-form').hidden = true;
  el('next').textContent = selected === 'telegram' ? 'Create QR code' : 'Send pairing code';
  el('next').disabled = el('confirm-code').disabled = false;
  el('user-label').textContent = selected === 'discord' ? 'Your user ID' : 'Your member ID';
  el('manifest').textContent = 'Copy Slack manifest';
  el('manifest-json').hidden = true;
  el('copy-topic').textContent = 'Copy topic';
  if (selected === 'ntfy') {
    const random = crypto.getRandomValues(new Uint8Array(16));
    el('topic').value = 'nudge-' + Array.from(random, byte => byte.toString(16).padStart(2, '0')).join('');
  }
  el('address-label').textContent = selected === 'mail' ? 'Your email address' : 'iMessage email or phone number';
  el('address').placeholder = selected === 'mail' ? 'you@example.com' : 'you@example.com or +14155550123';
  for (const group of pair.querySelectorAll('[data-for]')) {
    group.hidden = !group.dataset.for.split(' ').includes(selected);
    for (const input of group.querySelectorAll('input')) {
      input.disabled = group.hidden;
      input.required = !group.hidden;
    }
  }
  pair.showModal();
};
pair.onclose = () => {
  attempt++;
  el('token-form').reset();
  el('code-form').reset();
  el('qr').removeAttribute('src');
  el('open-bot').removeAttribute('href');
  if (!state.kind) api('cancel').then(display).catch(error => notice(error.message, true));
};
el('copy-topic').onclick = async () => {
  try {
    await navigator.clipboard.writeText(el('topic').value);
    el('copy-topic').textContent = 'Copied';
  } catch { el('topic').select(); }
};
el('manifest').onclick = async () => {
  const manifest = {
    display_information: { name: 'Nudge' },
    features: { bot_user: { display_name: 'Nudge' },
      app_home: { messages_tab_enabled: true, messages_tab_read_only_enabled: false } },
    oauth_config: { scopes: { bot: ['im:write', 'im:history', 'chat:write'] } },
  };
  try {
    await navigator.clipboard.writeText(JSON.stringify(manifest, null, 2));
    el('manifest').textContent = 'Copied';
  } catch {
    el('manifest-json').hidden = false;
    el('manifest-json').value = JSON.stringify(manifest, null, 2);
    el('manifest-json').select();
  }
};
async function checkPairing(id, code) {
  while (id === attempt && pair.open) {
    const data = await api('check', { code });
    if (id !== attempt || !pair.open) return;
    if (data.kind) {
      display(data);
      pair.close();
      notice(apps[selected].name + (apps[selected].reminders ? ' connected for reminders.' : ' connected. Use Enable replies to test a phone answer.'));
      return;
    }
    if (code) throw new Error('Try a new pairing code.');
    await new Promise(resolve => setTimeout(resolve, 450));
  }
}
el('token-form').onsubmit = async event => {
  event.preventDefault();
  const id = attempt;
  const label = el('next').textContent;
  el('next').disabled = true;
  el('next').textContent = 'Connecting…';
  pairError('');
  try {
    const data = await api('pair', { kind: selected, topic: el('topic').value, token: el('token').value, address: el('address').value,
      userId: el('user-id').value, channelId: el('channel-id').value });
    if (id !== attempt || !pair.open) return;
    el('token-form').reset();
    el('token-form').hidden = true;
    if (data.needsCode) {
      el('code-tip').textContent = 'Open ' + apps[selected].name + ' on your phone and enter the code here. ' + (
        selected === 'imessage' ? 'Check the conversation even if you didn’t get a banner.' : '');
      el('code-form').hidden = false;
      el('code').focus();
    } else {
      el('qr').src = data.qr;
      el('open-bot').href = data.url;
      el('scan').hidden = false;
      await checkPairing(id);
    }
  } catch (error) {
    if (id === attempt) {
      el('scan').hidden = true;
      el('token-form').hidden = false;
      pairError(error.message);
    }
  } finally {
    if (id === attempt) {
      el('next').textContent = label;
      el('next').disabled = false;
    }
  }
};
el('code-form').onsubmit = async event => {
  event.preventDefault();
  const id = attempt;
  el('confirm-code').disabled = true;
  pairError('');
  try { await checkPairing(id, el('code').value); }
  catch (error) { if (id === attempt) pairError(error.message); }
  finally { if (id === attempt) el('confirm-code').disabled = false; }
};

let runningTest = false;
function verify(retest = false) {
  const dialog = el('verify');
  const start = el('verify-start');
  const status = el('verify-status');
  const label = 'Send test question';
  el('verify-title').textContent = retest ? 'Test phone replies' : 'Enable replies in ' + apps[selected].name;
  const isMessages = selected === 'imessage';
  const methods = el('methods');
  methods.hidden = !isMessages || retest;
  methods.disabled = false;
  el('link-mode').checked = true;
  const method = () => isMessages ? (retest ? state.replyMethod : methods.querySelector(':checked').value) : undefined;
  function describe() {
    const link = method() === 'link';
    const minutes = retest ? state.wait / 60 : link ? 3 : 1;
    el('privacy').textContent = link ?
      'Questions appear in Messages. Tap the link on your phone to answer in your browser. Nudge won’t read your message history.' :
      isMessages ? 'To read text replies, Nudge checks your Messages database. This requires Full Disk Access for the app running Nudge, which gives it broad access to your private files.' :
      'Questions and choices will be visible in the conversation. Only use a private account you control.';
    el('reply-tip').textContent = link ?
      'Anyone with the link can answer once. Keep it private. Your browser encrypts your reply before sending it through ntfy.sh.' :
      apps[selected].tip;
    status.textContent = 'Send a test, then choose Dark or Light on your phone within ' + minutes + (minutes === 1 ? ' minute.' : ' minutes.');
    status.classList.remove('error');
  }
  methods.onchange = describe;
  describe();
  start.disabled = false;
  start.textContent = label;
  dialog.showModal();
  dialog.onclose = () => {
    if (runningTest) {
      runningTest = false;
      attempt++;
      api('cancel-test').then(display).catch(error => notice(error.message, true));
    }
  };
  start.onclick = async () => {
    const id = ++attempt;
    const replyMethod = method();
    methods.disabled = true;
    runningTest = start.disabled = true;
    start.textContent = 'Waiting…';
    status.classList.remove('error');
    status.textContent = replyMethod === 'link' ?
      'Open Messages on your iPhone. Tap the newest Nudge link and choose Dark or Light. Check the chat even if you don’t get a banner.' :
      'Choose Dark or Light in ' + apps[selected].name + '.';
    try {
      const data = await api(retest ? 'test' : 'enable-replies', { confirm: selected, replyMethod });
      if (id !== attempt || !dialog.open) return;
      runningTest = false;
      if (!retest) { display(data); preview(); }
      dialog.close();
      notice(data.message ?? 'Test reply received. Phone replies are on.');
    } catch (error) {
      if (id !== attempt) return;
      methods.disabled = false;
      runningTest = start.disabled = false;
      start.textContent = label;
      status.textContent = error.message;
      if (retest && replyMethod === 'direct' && /reply link/i.test(error.message)) {
        status.textContent += ' To switch, turn Enable replies off and back on.';
      }
      status.classList.add('error');
    }
  };
}

function preview(reminder = false, answer) {
  const app = apps[selected];
  el('question').disabled = Boolean(app.reminders);
  if (app.reminders) reminder = true;
  el('preview-app').textContent = app.name;
  el('question').setAttribute('aria-pressed', !reminder);
  el('reminder').setAttribute('aria-pressed', reminder);
  const demo = el('demo');
  demo.replaceChildren();
  const add = (tag, cls, text, parent = demo) => {
    const node = document.createElement(tag);
    node.className = cls;
    node.textContent = text;
    parent.append(node);
    return node;
  };
  const bubble = add('div', 'bubble', '');
  add('strong', '', reminder ? 'Your tool needs permission' : 'Input needed', bubble);
  bubble.append(reminder ? 'Check your laptop to continue.' : 'Which theme should I use?');
  if (reminder) {
    el('demo-note').textContent = 'Permissions stay on your laptop.';
    return;
  }
  const link = selected === 'imessage' && state.replyMethod !== 'direct';
  const buttons = link || selected === 'telegram';
  if (!buttons) add('div', 'numbers', '1 = Dark · 2 = Light', bubble);
  add('small', '', link ? 'Tap your reply link to choose.' : app.example, bubble);
  if (answer) {
    add('div', 'outgoing', answer);
    add('small', '', 'Reply received. Your tool can continue.');
    add('button', '', 'Try again').onclick = () => preview();
  } else {
    for (const [index, choice] of ['Dark', 'Light'].entries()) {
      const reply = buttons ? choice : app.prefix + (index + 1);
      add('button', '', buttons ? reply : 'Send “' + reply + '”').onclick = () => preview(false, reply);
    }
  }
  el('demo-note').textContent = 'Interactive example · No messages sent';
}
el('question').onclick = () => preview();
el('reminder').onclick = () => preview(true);
try {
  display(await api('status'));
  preview();
} catch (error) { notice(error.message, true); }
