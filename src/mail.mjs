import { execFile } from 'node:child_process';

export function validEmailAddress(address) {
  if (typeof address !== 'string' || address.length > 254 || address.includes('..')) return false;
  const [local, domain, extra] = address.split('@');
  return extra === undefined && local.length <= 64 && /^[a-z0-9_+%-][a-z0-9._+%-]*$/i.test(local) &&
    !local.endsWith('.') && typeof domain === 'string' && /\.[a-z]{2,63}$/i.test(domain) &&
    domain.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}

export function validateMail(phone) {
  return phone?.kind === 'mail' && validEmailAddress(phone.address);
}

// The subject is fixed. Only the recipient and body come from stdin.
const sendScript = `use framework "Foundation"
use scripting additions
set inputData to current application's NSFileHandle's fileHandleWithStandardInput()'s readDataToEndOfFile()
set payload to current application's NSJSONSerialization's JSONObjectWithData:inputData options:0 |error|:(missing value)
set addressText to (payload's objectAtIndex:0) as text
set bodyText to (payload's objectAtIndex:1) as text
tell application id "com.apple.mail"
    set outgoingNote to make new outgoing message with properties {visible:false, subject:"Nudge reminder", content:bodyText}
    tell outgoingNote
        make new to recipient at end of to recipients with properties {address:addressText}
    end tell
    if (send outgoingNote) is not true then error "Mail could not send the reminder."
end tell
return ""`;

function sendViaMail(script, payload) {
  return new Promise((resolve, reject) => {
    const child = execFile('/usr/bin/osascript', ['-e', script], { timeout: 15000 }, error => {
      if (error) reject(error);
      else resolve();
    });
    child.stdin.on('error', reject);
    child.stdin.end(payload);
  });
}

export function mail(phone, { platform = process.platform, deliver = sendViaMail } = {}) {
  const destination = { kind: phone?.kind, address: phone?.address };

  async function verify() {
    if (platform !== 'darwin') throw new Error('Apple Mail requires a Mac with a signed-in email account.');
    if (!validateMail(destination)) throw new Error('Enter one email address.');
  }

  async function send(text, interactive = false, active = () => true) {
    if (interactive !== false) throw new Error('Apple Mail supports reminders only. Answer on your laptop.');
    await verify();
    if (typeof text !== 'string' || !text.trim() || text.includes('\0')) throw new Error('Invalid reminder.');
    if (!active()) return;
    try {
      await deliver(sendScript, JSON.stringify([destination.address, text]));
    } catch {
      throw new Error('Cannot send email. Check your Mail account and allow Automation for the app running Nudge.');
    }
  }

  return { verify, send };
}
