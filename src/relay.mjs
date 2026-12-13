import { execFile } from 'node:child_process';
import { promisify, isDeepStrictEqual } from 'node:util';
import { load, takeInbox } from './state.mjs';
import { askChannel, channelFor, kindOf } from './channels.mjs';

const run = promisify(execFile);

export async function notifyDesktop(title) {
  const opts = { timeout: 4000, windowsHide: true };
  const body = 'Check the waiting session on your laptop.';
  if (process.platform === 'darwin') {
    await run('/usr/bin/osascript', ['-e', 'on run argv', '-e',
      'display notification (item 2 of argv) with title (item 1 of argv)', '-e', 'end run',
      'Nudge · ' + title, body], opts);
  } else if (process.platform === 'win32') {
    const script = `Add-Type -AssemblyName System.Windows.Forms
      $n = New-Object System.Windows.Forms.NotifyIcon
      $n.Icon = [System.Drawing.SystemIcons]::Information
      $n.Visible = $true
      $n.ShowBalloonTip(3000, $env:NUDGE_TITLE, $env:NUDGE_BODY, 'Info')
      Start-Sleep -Seconds 2
      $n.Dispose()`;
    await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      ...opts, env: { ...process.env, NUDGE_TITLE: title, NUDGE_BODY: body },
    });
  } else {
    await run('notify-send', ['--app-name=Nudge', '--', title, body], opts);
  }
}

export async function route(prompt, { home, notify = notifyDesktop, ...options } = {}) {
  const { desktop, mode, wait, phone } = load(home);
  const local = desktop ? notify(prompt.title).catch(() => {}) : null;
  if (!phone) return local;
  const channel = channelFor(phone, options);
  const reminder = prompt.title + '. Check your laptop to continue.';
  const release = mode === 'reply' && prompt.questions && takeInbox(home);
  if (!release) {
    await channel.send(reminder, false, () => isDeepStrictEqual(load(home).phone, phone));
    await local;
    return;
  }
  const active = () => {
    const settings = load(home);
    return settings.mode === 'reply' && isDeepStrictEqual(settings.phone, phone);
  };
  try {
    const result = await askChannel(channel, prompt, wait, active);
    await local;
    return active() ? result : undefined;
  } catch (error) {
    // A process can have permission to send Messages but lack access to replies.
    if (kindOf(phone) === 'imessage' && active()) await channel.send(reminder, false, active).catch(() => {});
    throw error;
  } finally {
    release();
  }
}
