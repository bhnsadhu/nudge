const el = id => document.getElementById(id);
if (location.hash) {
  sessionStorage.setItem('setup', location.hash.slice(1));
  history.replaceState(null, '', '/');
}
const key = sessionStorage.getItem('setup');
let state;
let testing = false;
let pairAttempt = 0;
const switches = ['claude', 'codex', 'desktop', 'reply', 'wait'];

async function api(path, body = {}) {
  let response;
  try {
    response = await fetch('/api/' + path, {
      method: 'POST', headers: { 'X-Psst': key, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error('Setup closed. Run psst again to reopen it.');
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

function notice(text, error = false) {
  el('notice').classList.toggle('error', error);
  el('notice').textContent = text;
  el('notice').hidden = !text;
}

function display(data) {
  state = data;
  for (const id of switches) el(id).disabled = false;
  for (const [id, tool] of Object.entries(state.tools)) {
    el(id).checked = tool.installed;
    el(id + '-status').textContent = tool.installed
      ? (id === 'codex' ? 'Installed · Review Psst in /hooks.' : 'Installed · Restart after changing hooks.')
      : (tool.detected ? 'Settings found on this computer' : 'Enable to install user-level hooks.');
  }
  el('desktop').checked = state.desktop;
  el('reply').checked = state.mode === 'reply';
  el('wait').value = String(state.wait);
  el('time-row').hidden = !el('reply').checked;
  el('behavior').textContent = el('reply').checked
    ? 'Telegram receives question text and choices.' : 'Turn on to share question text and choices with Telegram.';
  el('paired').textContent = state.username ? '@' + state.username : 'Pair a free bot to get mobile alerts.';
  el('connect').textContent = state.username ? 'Disconnect' : 'Pair phone';
  el('connect').className = state.username ? 'outline' : 'primary';
  el('connect').disabled = false;
  el('test').disabled = testing || (!state.desktop && !state.username);
  el('test').querySelector('span').textContent = testing ? 'Testing…' :
    state.username ? 'Test phone' : 'Test desktop';
}

for (const id of switches) {
  el(id).addEventListener('change', async () => {
    for (const input of switches) el(input).disabled = true;
    try {
      const isTool = id in state.tools;
      const data = isTool
        ? await api('tool', { tool: id, enabled: el(id).checked })
        : await api('settings', { mode: el('reply').checked ? 'reply' : 'remind',
          desktop: el('desktop').checked, wait: Number(el('wait').value) });
      display(data);
      if (id === 'reply') preview(data.mode === 'reply');
      if (isTool) notice('Saved. Restart the tool to reload hooks.' +
        (id === 'codex' && data.tools.codex.installed ? ' Review Psst in /hooks or Settings → Hooks.' : ''));
      else if (id === 'reply' && data.mode === 'reply') notice('Questions and replies go through Telegram cloud chats. Keep sensitive work in reminders only.');
      else notice('');
    } catch (error) {
      display(state);
      notice(error.message, true);
    }
  });
}

el('guide').onclick = () => el('help').showModal();
document.querySelectorAll('.close').forEach(button => {
  button.onclick = () => button.closest('dialog').close();
});
el('connect').onclick = () => {
  if (state.username) return el('disconnect').showModal();
  el('token-form').reset();
  el('token-form').hidden = false;
  el('next').disabled = false;
  el('pair-error').hidden = el('scan').hidden = true;
  el('pair').showModal();
  el('token').focus();
};

el('pair').onclose = () => {
  pairAttempt++;
  el('token').value = '';
  el('qr').removeAttribute('src');
  el('open-bot').removeAttribute('href');
  if (!state.username) api('cancel').catch(() => {});
};

el('token-form').onsubmit = async event => {
  event.preventDefault();
  const attempt = ++pairAttempt;
  el('next').disabled = true;
  el('next').textContent = 'Checking token…';
  el('pair-error').hidden = true;
  try {
    const pairing = await api('pair', { token: el('token').value });
    if (attempt !== pairAttempt) return;
    el('token').value = '';
    el('qr').src = pairing.qr;
    el('open-bot').href = pairing.url;
    el('scan').hidden = false;
    el('token-form').hidden = true;
    while (attempt === pairAttempt) {
      const data = await api('check');
      if (attempt !== pairAttempt) return;
      if (data.username) {
        display(data);
        el('pair').close();
        preview(data.mode === 'reply');
        notice(data.mode === 'reply' ? 'Phone paired. Send a test question.' :
          'Phone paired for reminders. Turn on Answer on phone to reply in Telegram.');
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 400));
    }
  } catch (error) {
    if (attempt !== pairAttempt) return;
    el('pair-error').textContent = error.message;
    el('pair-error').hidden = el('token-form').hidden = false;
    el('scan').hidden = true;
  } finally {
    el('next').textContent = 'Get pairing code';
    el('next').disabled = false;
  }
};

el('remove').onclick = async () => {
  el('disconnect').close();
  try {
    display(await api('disconnect'));
    notice('Telegram disconnected. Phone replies are off.');
  } catch (error) { notice(error.message, true); }
};
el('test').onclick = async () => {
  testing = true;
  display(state);
  notice(state.username && state.mode === 'reply' ? 'Check Telegram and answer the test question.' : 'Sending test…');
  try { notice((await api('test')).message); }
  catch (error) { notice(error.message, true); }
  finally { testing = false; display(state); }
};

function preview(question = true, selected = '') {
  el('question').setAttribute('aria-pressed', question);
  el('reminder').setAttribute('aria-pressed', !question);
  const demo = el('demo');
  demo.replaceChildren();
  const item = (tag, text, cls, parent = demo) => {
    const node = document.createElement(tag);
    node.textContent = text;
    if (cls) node.className = cls;
    parent.append(node);
    return node;
  };
  if (!question) {
    item('div', 'Codex needs permission. Check your laptop to continue.', 'bubble');
    el('demo-note').textContent = 'A reminder keeps the command on your laptop.';
    return;
  }
  const bubble = item('div', '', 'bubble');
  item('strong', 'Claude Code needs an answer', '', bubble);
  bubble.append('Which theme should I use?\n• Dark\n• Light');
  if (!selected) {
    item('small', 'Tap a choice or use Reply on this message.', '', bubble);
    for (const choice of ['Dark', 'Light', 'Answer on laptop']) {
      item('button', choice).onclick = () => preview(true, choice);
    }
    el('demo-note').textContent = 'Try a choice to see what happens.';
  } else {
    item('div', selected, 'bubble outgoing');
    const local = selected === 'Answer on laptop';
    item('div', local ? 'Closed. Check your laptop.' : 'Reply received.', 'bubble');
    item('button', 'Try again').onclick = () => preview();
    el('demo-note').textContent = local ? 'The question stays on your laptop.' : 'Your tool gets the answer and can keep going.';
  }
}
el('question').onclick = () => preview();
el('reminder').onclick = () => preview(false);
preview();
api('status').then(data => { display(data); if (data.username) preview(data.mode === 'reply'); }).catch(error => notice(error.message, true));
