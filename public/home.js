const el = id => document.getElementById(id);
const local = document.documentElement.hasAttribute('data-local');
if (local && /^#[\w-]{24}$/.test(location.hash)) {
  sessionStorage.setItem('setup', location.hash.slice(1));
  history.replaceState(null, '', location.pathname);
}
for (const start of document.querySelectorAll('[data-start]')) {
  start.onclick = () => {
    if (local && sessionStorage.getItem('setup')) return location.assign('/setup');
    el('copy').textContent = 'Copy command';
    el('install').showModal();
  };
}
el('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(document.querySelector('pre').textContent);
    el('copy').textContent = 'Copied';
  } catch {
    getSelection().selectAllChildren(document.querySelector('pre'));
    el('copy').textContent = 'Copy the selected command';
  }
};

function menu(open) {
  el('nav').classList.toggle('open', open);
  el('menu').setAttribute('aria-expanded', open);
}
el('menu').onclick = () => menu(!el('nav').classList.contains('open'));
document.addEventListener('click', e => { if (!e.target.closest('#menu')) menu(false); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') menu(false); });

const apps = {
  imessage: ['iMessage', '482135 ', 'Reply with 482135, a space, then 1 or 2.'],
  slack: ['Slack', 'P-D5B701 ', 'Reply in the thread or start a DM with P-D5B701.'],
  discord: ['Discord', '', 'Use Reply and keep the bot mention on.'],
  telegram: ['Telegram', '', 'Tap a choice to send your answer.'],
};
let current = 'imessage';
let reminder = false;
const board = document.querySelector('.board');
const choices = [...document.querySelectorAll('[data-answer]')];
const buttons = [...document.querySelectorAll('[data-app]')];

function render(answer) {
  const [name, prefix, tip] = apps[current];
  const done = Boolean(answer);
  board.classList.toggle('done', done);
  el('demo').dataset.kind = current;
  for (const button of buttons) button.setAttribute('aria-pressed', button.dataset.app === current);
  el('channel-name').textContent = name;
  document.querySelector('.channel use').setAttribute('href', '#' + current);
  el('question').setAttribute('aria-pressed', !reminder);
  el('reminder').setAttribute('aria-pressed', reminder);
  el('prompt').textContent = reminder ? 'Your tool needs permission.' : 'Which payment method should appear first?';
  el('hint').textContent = reminder ? 'Check your laptop to continue.' : tip;
  el('answers').hidden = reminder || done;
  el('replay').hidden = !done;
  el('receipt').hidden = !done;
  el('progress').textContent = done ? 'Working again' : reminder ? 'Waiting for permission' : 'Waiting for input';
  el('work').querySelector('use').setAttribute('href', done ? '#check' : '#dot');
  el('work').lastChild.textContent = done ? ' Set ' + answer + ' as default' : reminder ? ' Waiting on laptop' : ' Choose a default payment method';
  if (done) {
    const index = choices.findIndex(c => c.dataset.answer === answer) + 1;
    const text = current === 'telegram' ? answer : prefix + index;
    el('receipt').textContent = '“' + text + '” received. Continuing with ' + answer + '.';
    el('replay').focus({ preventScroll: true });
  } else {
    el('receipt').textContent = '';
  }
  choices.forEach((button, index) => {
    button.textContent = (current === 'telegram' ? '' : (index + 1) + ' · ') + button.dataset.answer;
  });
}
function select(app) {
  current = app;
  render();
}
buttons.forEach(button => { button.onclick = () => select(button.dataset.app); });
for (const logo of document.querySelectorAll('[data-preview]')) {
  logo.onclick = () => {
    reminder = false;
    select(logo.dataset.preview);
    el('demo').scrollIntoView();
  };
}
el('question').onclick = el('try').onclick = el('restart').onclick = el('replay').onclick = () => {
  reminder = false;
  render();
};
el('reminder').onclick = () => { reminder = true; render(); };
choices.forEach(choice => { choice.onclick = () => render(choice.dataset.answer); });
render();
