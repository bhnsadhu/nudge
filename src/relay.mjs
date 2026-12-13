import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { load, takeInbox } from './state.mjs';
import { askPhone, send, telegram } from './telegram.mjs';

const run = promisify(execFile);

export async function notifyDesktop(title) {
  const opts = { timeout: 4000, windowsHide: true };
  const body = 'Check the waiting session on your laptop.';
  if (process.platform === 'darwin') {
    await run('/usr/bin/osascript', ['-e', 'on run argv', '-e',
      'display notification (item 2 of argv) with title (item 1 of argv)', '-e', 'end run',
      'Psst · ' + title, body], opts);
  } else if (process.platform === 'win32') {
    const script = `Add-Type -AssemblyName System.Windows.Forms
      $n = New-Object System.Windows.Forms.NotifyIcon
      $n.Icon = [System.Drawing.SystemIcons]::Information
      $n.Visible = $true
      $n.ShowBalloonTip(3000, $env:PSST_TITLE, $env:PSST_BODY, 'Info')
      Start-Sleep -Seconds 2
      $n.Dispose()`;
    await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      ...opts, env: { ...process.env, PSST_TITLE: title, PSST_BODY: body },
    });
  } else {
    await run('notify-send', ['--app-name=Psst', '--', title, body], opts);
  }
}

export async function route(prompt, { home, call, notify = notifyDesktop } = {}) {
  const { desktop, mode, wait, phone } = load(home);
  const local = desktop ? notify(prompt.title).catch(() => {}) : null;
  if (!phone) return local;
  call ??= telegram(phone.token);
  const release = mode === 'reply' && prompt.questions && takeInbox(home);
  if (!release) {
    await send(call, phone.chatId, prompt.title + '. Check your laptop to continue.');
    await local;
    return;
  }
  const active = () => {
    const settings = load(home);
    return settings.mode === 'reply' && settings.phone?.token === phone.token &&
      settings.phone.chatId === phone.chatId;
  };
  try {
    const result = await askPhone(call, phone.chatId, prompt, wait, active);
    await local;
    return active() ? result : undefined;
  } finally {
    release();
  }
}
