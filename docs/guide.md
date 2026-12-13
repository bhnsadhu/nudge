# Set up Nudge

Keep the computer running your tools awake, online and signed in. Your phone can be on a different network. You can close the laptop setup page after testing.

## Start on your laptop

Install [Node.js](https://nodejs.org/en/download) 20.11 or newer and Git. Run these commands in your terminal.

```sh
npm install --global github:bhnsadhu/nudge
nudge setup
```

If you ran `nudge` without `setup`, choose **Get started**. Keep the private setup link on this computer.

1. Choose **Connect** for one app and follow its instructions below. You can keep desktop alerts on too.
2. Lock your iPhone, choose **Test** and look for a reminder. If it appears only inside the app, check [iPhone notifications](https://support.apple.com/en-us/120681), Focus and the app settings below.
3. For two-way messaging in iMessage, Slack, Discord or Telegram, choose **Enable replies** and **Send test question**. Keep setup open and choose **Dark** or **Light** on your phone. You have three minutes for the iMessage link test and one minute for other tests. Once the test passes, you can set a 1, 3 or 5 minute reply window. The default is 3 minutes.
4. [Enable your tools](#enable-your-tools), then close the setup tab and press `Ctrl+C` in the setup terminal. Installed hooks keep working.

For [iMessage](#imessage), [Slack](#slack), [Discord](#discord), [Email](#email) and [ntfy](#ntfy), enter the six-digit pairing code **on your laptop** within five minutes. [Telegram](#telegram) uses a QR code. For later questions, use the code in your current message wherever you see an example below.

## iMessage

Messages you send yourself can sync silently. If you need an audible alert, check the locked-phone test before relying on iMessage.

1. [Set up Messages](https://support.apple.com/en-us/108758) on both devices with the same Apple Account. In **Settings → Apps → Messages → Send & Receive** on iPhone, find a checked address. On the Mac, check **Messages → Settings → iMessage**.
2. In Nudge, enter your iMessage email or phone number with country code and no spaces, such as `+14155550123`. An iMessage email avoids carrier text fallback. Send the pairing code.
3. When macOS asks, allow the app running Nudge to control Messages. For a previous denial, check **System Settings → Privacy & Security → Automation**. Open the conversation on your iPhone to find the pairing code.
4. In **Phone behavior**, turn on **Enable replies**, leave **Reply link** selected and choose **Send test question**. On your iPhone, open the latest Nudge message and tap the link. Choose **Dark** or **Light** within three minutes. Wait for **Reply received** on the phone and check that **Enable replies** stays on.

**If macOS blocked Messages access**, you can keep your existing pairing. Close the old setup page and rerun `nudge setup` after updating. Go straight to step 4. To switch from an existing text reply setup, turn **Enable replies** off and back on. Reply links and reminders work without Full Disk Access.

**Reply link** opens a page in your phone browser. Tap a choice to send it immediately, type an answer and tap **Send answer**, or choose **Answer on my laptop**. A link works for one question. Anyone with the full link can answer while the laptop is waiting. Keep it private. If you reload the page, reopen the original link in Messages. If the laptop didn’t confirm your answer, check the waiting session before trying again.

**Text back** is optional. It checks new replies in the local Messages database and may require [Full Disk Access](https://support.apple.com/en-us/149699) for the app running Nudge. This grants broad access to private files. Send the six digits from the question, a space and your answer in the same conversation. For example, send `483261 2` for Light or `483261 !laptop` to finish locally. The app running setup and the app running your tools may have different permissions.

## Slack

1. In Nudge, choose **Copy Slack manifest**. Open [Your Apps](https://api.slack.com/apps), select **Create New App → From a manifest**, choose your workspace and paste the JSON. Review and create the app, then install it in that workspace. An admin may need to approve installation.
2. The [manifest](https://docs.slack.dev/reference/app-manifest/) requests `im:write` to open your direct message, `chat:write` to send and `im:history` to read replies. Reinstall the app if you change scopes. Slack allows internal apps to [check for replies more frequently](https://docs.slack.dev/apis/web-api/rate-limits/).
3. Copy the **Bot User OAuth Token** starting with `xoxb-` from **OAuth & Permissions**. In Slack, open your own profile and choose **More → Copy member ID**. Enter both values in Nudge and send the pairing code.
4. On iPhone, tap your profile picture and open [Notifications](https://slack.com/help/articles/201355156-Configure-your-Slack-notifications). Enable mobile notifications for direct messages. Set **Notify Me on Mobile → Immediately, even if I’m active**.

**Answer** with **Reply in thread** on the question and type `2` or `Light`. For a new message in the bot DM, include the displayed code, such as `P-D5B701 2`. To finish locally, reply `!laptop` in the thread or send `P-D5B701 !laptop`. If the composer is disabled, enable the Messages tab and allow messages under **App Home**.

## Discord

1. Create an app in the [Developer Portal](https://discord.com/developers/applications). Under **Bot**, choose **Reset Token** for the new bot and copy the token. Under **Installation**, enable **Guild Install** with the `bot` scope. Use the [install link](https://docs.discord.com/developers/quick-start/getting-started) to add it to a server you control.
2. Create a private **text channel**. Explicitly deny **View Channel** to `@everyone`. Give yourself and the bot **View Channel**, **Send Messages** and **Read Message History** in that channel. Leave Administrator and privileged intents off. Check who else has access. Server administrators can read private channels.
3. Enable [Developer Mode](https://support.discord.com/hc/en-us/articles/206346498-Where-can-I-find-my-User-Server-Message-ID) in user settings. Right-click your own profile for **Copy User ID** and the private channel for **Copy Channel ID**. Enter both IDs and the bot token in Nudge and send the pairing code.
4. On iPhone, unmute the server and enable [Mobile Push Notifications](https://support.discord.com/hc/en-us/articles/218892547--Mobile-Notifications-Settings-101). Set a **Notification Override** for the private channel to **All Messages**. Nudge sends without pinging you.

**Answer** by pressing and holding the question and choosing **Reply**. Keep the bot mention on so [Discord includes your message text](https://docs.discord.com/developers/events/gateway#message-content-intent). Send `2`, `Light` or `!laptop`. A separate channel message cannot answer a question.

## Telegram

1. Open [@BotFather](https://t.me/BotFather) and send `/newbot`. Follow the [bot setup steps](https://core.telegram.org/bots/tutorial) to choose a name and username. Paste the token into Nudge.
2. Scan the private QR code with your phone, open Telegram and tap **Start** within five minutes. This links your private chat. Typing a bare `/start` skips the pairing code.
3. Use a dedicated bot for each computer. An existing webhook or another program [polling the same bot](https://core.telegram.org/bots/api#getupdates) can prevent pairing or consume replies.

**Answer** by tapping **Light** or another choice. For free text, use **Reply** on the exact question. Tap **Answer on laptop** to finish locally. Check that the bot is unblocked and the chat is unmuted if messages are missing.

## Email

On a Mac with Apple Mail configured, you can send reminders to an inbox you check on any phone. Mail uses your [default sending account](https://support.apple.com/guide/mail/cpmlprefcomp/mac). Check it first, enter your receiving address and choose **Send pairing code**. Allow [Automation](https://support.apple.com/guide/mac-help/mchl07817563/mac) if macOS prompts you. Nudge never reads the inbox. Check spam folders and push settings if alerts are late.

## ntfy

For push reminders on iPhone or Android, install [ntfy](https://ntfy.sh/), allow notifications and select **ntfy → Connect** on your laptop. Use the **+** in ntfy to subscribe to the generated topic on ntfy.sh. Subscribe before sending the pairing code. The code skips the server cache, so request another if you missed it.

Anyone with your topic name can publish and read messages. Keep it private. The public service has [usage limits](https://docs.ntfy.sh/publish/#limitations) and [uses push providers](https://docs.ntfy.sh/privacy/). Your push topic receives generic reminders, tests and pairing codes. Answer on your computer.

## Enable your tools

Turn on each tool in setup and restart it. Changes apply to your user account across local projects. A remote session can only use hooks installed where that session runs.

- **[Claude Code](https://code.claude.com/docs/en/hooks)** loads hooks from `~/.claude/settings.json`. Supported question forms can receive answers directly.
- **[Codex](https://developers.openai.com/codex/hooks/)** loads hooks from `~/.codex/hooks.json`. Open `/hooks`, inspect the Nudge commands and trust the ones you recognize. Review changed commands again after updates. A question can show “Blocked by hook” because Nudge returns your answer as feedback. The tool decides how to proceed.
- **[Gemini CLI](https://geminicli.com/docs/hooks/reference/)** uses user hooks in `~/.gemini/settings.json`. Permission notifications and responses ending in a question mark trigger reminders.
- **[Cursor](https://cursor.com/docs/agent/hooks)** uses `~/.cursor/hooks.json`. A response ending in a question mark triggers a reminder. Other pauses may be silent.

Try asking the tool to offer a choice between two themes. A short final paragraph ending in a question mark can also trigger a phone question. Nudge relies on tool events. A silent stall or a prompt from an unrelated program won’t automatically trigger it.

## Terminal commands

| Command | What it does |
| --- | --- |
| `nudge setup --no-open` | Prints the local setup link for manual opening. |
| `nudge status` | Shows installed hooks, destinations and reply settings. |
| `nudge enable claude` or `nudge enable codex` | Installs or refreshes one tool’s hooks. Use `gemini` or `cursor` for reminder hooks. Omit the tool for all four. Restart afterward. |
| `nudge disable all` | Removes Nudge’s hooks for all tools. Substitute a tool name to remove one. |
| `nudge test` | Sends a test alert to each enabled destination. Use **Test** in setup to check two-way delivery when replies are on. |
| `nudge remind` | Sends a generic reminder from any script. |
| `nudge ask "Which theme?"` | Waits for a phone reply and prints the answer. Exits unsuccessfully if no answer arrives. |
| `nudge --help` | Lists the commands. |

## If a question stays on the laptop

Permissions and plan approvals always stay local. Long questions and possible secrets can produce a generic reminder. Only one question session can wait for replies at a time. Other sessions send reminders. A multi-part question shares one time limit. Once it expires, continue on the laptop.

If `nudge ask` works but hooks do not, check `nudge status`, restart the tool and review hook trust. If you use `CLAUDE_CONFIG_DIR`, `CODEX_HOME` or `GEMINI_CLI_HOME`, run setup with the same absolute paths. After a Node or Nudge update, rerun `nudge enable` for the tools you use. This refreshes the executable path and the hook files in `~/.local/share/nudge/src/`.

## Privacy and disconnecting

Reminder mode keeps question text and choices on your laptop. Reply mode sends them through the connected app. Secret detection can miss sensitive text. Keep private work in reminder mode, avoid secrets in command arguments and treat replies as data. Never execute a reply as a shell command.

An iMessage reply link contains a random key, expiry time and choice labels in its URL fragment. Your phone loads the reply page from `nudge.bhanusadhu.com`. The page removes the fragment from the address bar and encrypts the answer before sending it. The laptop sends an encrypted receipt for that submission. Both use temporary random topics on `ntfy.sh`. The relay can cache the encrypted messages and see metadata such as IP addresses and timing. This works without an ntfy account or app. Use **Text back** or reminders to skip this relay.

Nudge stores connection details, including bot tokens, in `~/.config/nudge/settings.json` in plain text. Keep the file private. Choose **Disconnect** to remove the saved connection or switch apps. Existing chat messages remain. Revoke exposed tokens with the provider and remove any macOS permissions you no longer use.

To uninstall, disconnect first, run `nudge disable all`, restart your tools, then run `npm uninstall --global nudge-relay`. The user settings and hook files stay in the two directories listed above.
