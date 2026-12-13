export function validateNtfy(phone) {
  return phone?.kind === 'ntfy' && typeof phone.topic === 'string' && /^nudge-[a-f0-9]{32}$/.test(phone.topic);
}

// Anyone who knows the topic can read it. Limit outgoing text to known reminder formats.
const reminder = /^(?:Claude Code|Codex|Gemini CLI|Cursor|Your terminal) needs (?:input|your input|an answer|permission|a plan review)\.(?: The phone reply window closed\.)? Check your laptop to continue\.$/;
const test = /^Nudge test\. Your (?:reminders are connected|phone can receive reminders)\.$/;

function notice(text) {
  const code = /^Your Nudge pairing code is (\d{6})\.(?: |$)/.exec(text)?.[1];
  if (code) return `Your Nudge pairing code is ${code}. Enter it on your laptop within five minutes. Keep this code private.`;
  if (reminder.test(text) || test.test(text)) return text;
  return 'Your terminal needs input. Check your laptop to continue.';
}

export function ntfy(phone, request = fetch) {
  const { kind, topic } = phone ?? {};

  // A generated topic needs no registration. The pairing code confirms delivery.
  async function verify() {
    if (!validateNtfy({ kind, topic })) throw new Error('Generate a new ntfy topic in setup.');
  }

  async function send(text, interactive = false, active = () => true) {
    if (interactive !== false) throw new Error('ntfy supports reminders only.');
    await verify();
    const message = notice(typeof text === 'string' ? text : '');
    const headers = { 'Content-Type': 'application/json' };
    if (message.startsWith('Your Nudge pairing code')) headers['X-Cache'] = 'no';
    if (!active()) return;
    let response, result;
    try {
      response = await request('https://ntfy.sh/', {
        method: 'POST', headers, body: JSON.stringify({ topic, title: 'Nudge', message }),
        redirect: 'error', signal: AbortSignal.timeout(6000),
      });
      if (response.ok) result = await response.json();
    } catch {
      throw new Error('Cannot reach ntfy. Check your connection and retry.');
    }
    if (response.status === 429) throw new Error('ntfy is rate limiting notifications. Try again later.');
    if (result?.event !== 'message' || result.topic !== topic || !result.id) {
      throw new Error('ntfy did not confirm the notification. Check your subscription and retry.');
    }
  }

  return { verify, send };
}
