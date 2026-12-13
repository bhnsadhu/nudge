import { validEmailAddress } from './mail.mjs';
import { createLink } from './link-reply.mjs';
import { access, constants } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export function validateIMessage(phone) {
  if (phone?.kind !== 'imessage' || typeof phone.address !== 'string') return false;
  if (phone.replyMethod !== undefined && !['link', 'direct'].includes(phone.replyMethod)) return false;
  const address = phone.address;
  if (/^\+[1-9]\d{7,14}$/.test(address)) return true;
  return validEmailAddress(address);
}

// Keep both the destination and the prompt out of the script source and process arguments.
const sendScript = `use framework "Foundation"
use scripting additions
set inputData to current application's NSFileHandle's fileHandleWithStandardInput()'s readDataToEndOfFile()
set payload to current application's NSJSONSerialization's JSONObjectWithData:inputData options:0 |error|:(missing value)
set addressText to (payload's objectAtIndex:0) as text
set bodyText to (payload's objectAtIndex:1) as text
tell application id "com.apple.MobileSMS"
    set senderAccount to first account whose service type is iMessage and enabled is true
    set destination to participant addressText of senderAccount
    send bodyText to destination
end tell
return ""`;

function run(program, args, input, timeout) {
  return new Promise((resolve, reject) => {
    const child = execFile(program, args, { timeout, maxBuffer: 512 * 1024 }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
    child.stdin.on('error', reject);
    child.stdin.end(input);
  });
}

async function checkReadAccess(database) {
  try {
    await access(database, constants.R_OK);
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('Messages data is missing on this Mac. Open Messages and sign in, or use a reply link.');
    const hosts = new Map([
      ['com.microsoft.VSCode', 'Visual Studio Code'], ['com.apple.Terminal', 'Terminal'],
      ['com.googlecode.iterm2', 'iTerm'], ['com.openai.codex', 'Codex'],
    ]);
    const host = hosts.get(process.env.__CFBundleIdentifier) ?? 'the app running Nudge';
    throw new Error('macOS blocked ' + host + ' from reading Messages. Choose Reply link to skip Full Disk Access.');
  }
}

async function query(database, sql) {
  try {
    const rows = await run('/usr/bin/sqlite3', [
      '-init', '/dev/null', '-batch', '-bail', '-readonly', '-json', database,
    ], sql + ';\n', 3000);
    return rows.trim() ? JSON.parse(rows) : [];
  } catch {
    throw new Error('Cannot query the Messages database. Choose Reply link to continue without reading Messages.');
  }
}

// Some macOS versions keep the text only in a typedstream NSString. Decode just
// its length-delimited UTF-8 bytes and reject unfamiliar or truncated data.
function attributedText(hex) {
  const body = Buffer.from(hex, 'hex');
  const name = body.indexOf('NSString');
  if (name < 0 || !body.subarray(2, 13).equals(Buffer.from('streamtyped'))) return;
  const marker = body.indexOf(Buffer.from([0x01, 0x2b]), name);
  if (marker < 0 || marker + 3 > body.length) return;
  let offset = marker + 2;
  let length = body[offset++];
  if (length === 0x81 || length === 0x82) {
    const width = length === 0x81 ? 2 : 4;
    if (offset + width > body.length) return;
    length = body.readUIntLE(offset, width);
    offset += width;
  } else if (length > 0x7f) return;
  if (!length || length > 8192 || offset + length > body.length) return;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(body.subarray(offset, offset + length));
  } catch { return; }
}

function replySQL(address, code, cursor) {
  // A synchronized self-reply can be marked outgoing. Inbound rows also
  // require a matching sender. Only candidate bodies leave the SQL process.
  const target = `CAST(X'${Buffer.from(address).toString('hex')}' AS TEXT) COLLATE NOCASE`;
  return `SELECT m.ROWID AS row_id, m.text, CASE WHEN COALESCE(m.text,'')='' THEN hex(m.attributedBody) END AS body
    FROM message AS m
    JOIN chat_message_join AS j ON j.message_id=m.ROWID
    JOIN chat AS c ON c.ROWID=j.chat_id
    LEFT JOIN handle AS h ON h.ROWID=m.handle_id
    WHERE m.ROWID > ${cursor} AND c.style=45 AND c.chat_identifier=${target}
      AND m.service='iMessage' AND COALESCE(m.associated_message_type,0)=0
      AND (m.is_from_me=1 OR (m.is_from_me=0 AND h.id=${target}))
      AND ((length(m.text)<=2048 AND substr(m.text,1,7)='${code} ')
        OR (COALESCE(m.text,'')='' AND length(m.attributedBody)<=32768
            AND instr(m.attributedBody,CAST('${code} ' AS BLOB))>0))
    ORDER BY m.ROWID LIMIT 5`;
}

export function imessage(phone, {
  platform = process.platform, database = join(homedir(), 'Library', 'Messages', 'chat.db'),
  deliver = (script, payload) => run('/usr/bin/osascript', ['-e', script], payload, 15000),
  makeLink = createLink,
} = {}) {
  let pending;

  async function verify() {
    if (platform !== 'darwin') throw new Error('iMessage requires a Mac with Messages signed in.');
    if (!validateIMessage(phone)) throw new Error('Enter your iMessage email address or international phone number starting with +.');
  }

  async function send(text, interactive = false, active = () => true, context) {
    await verify();
    let body = text.startsWith('[Nudge] ') ? text : '[Nudge] ' + text;
    const id = randomUUID();
    let request;
    if (interactive === true && phone.replyMethod === 'link') {
      const { url, wait } = makeLink(context);
      request = { id, wait };
      body += '\n\nTap to answer. Keep this link private.\n' + url;
    } else if (interactive === true) {
      // Only direct text replies use the local database.
      await checkReadAccess(database);
      const [{ cursor }] = await query(database, 'SELECT COALESCE(MAX(ROWID),0) AS cursor FROM message');
      if (!Number.isSafeInteger(cursor) || cursor < 0) throw new Error('Cannot start an iMessage reply window.');
      const code = String(randomInt(100000, 1000000));
      body += `\n\nReply with ${code}, a space, then your answer. Send ${code} !laptop to switch to your laptop.`;
      request = { id, code, cursor };
    }
    if (!active()) return;
    try {
      await deliver(sendScript, JSON.stringify([phone.address, body]));
    } catch {
      throw new Error('Cannot send iMessage. Check your iMessage address, sign in to Messages and allow Automation for the app running Nudge.');
    }
    if (request) pending = request;
    return id;
  }

  async function reply(id, deadline, active) {
    if (!pending || id !== pending.id) return;
    if (pending.wait) {
      const { wait } = pending;
      pending = undefined;
      if (active() && Date.now() < deadline) return wait(active);
      return;
    }
    const { code } = pending;
    let cursor = pending.cursor;
    pending = undefined;
    while (Date.now() < deadline && active()) {
      const rows = await query(database, replySQL(phone.address, code, cursor));
      if (Date.now() >= deadline || !active()) return;
      for (const row of rows) {
        if (!Number.isSafeInteger(row.row_id)) return;
        cursor = row.row_id;
        const text = row.text || attributedText(row.body);
        if (!text?.startsWith(code + ' ')) continue;
        const answer = text.slice(7).trim();
        if (answer && answer.length <= 2000 && !/[\u0000-\u0008\u000b-\u001f\u007f\ufffc]/u.test(answer)) return answer;
      }
      if (rows.length < 5) await sleep(Math.min(1500, deadline - Date.now()));
    }
  }

  return { verify, send, reply };
}
