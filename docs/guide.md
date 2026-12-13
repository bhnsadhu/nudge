# Using Psst

The setup page runs on the laptop. The phone uses Telegram. Here the interactive preview shows a choice, a reminder and the pairing form in dark mode. This recording uses sample questions and sends no messages.

![Psst's local preview shows a phone answer, the laptop handoff, and how to open pairing](screenshots/preview.gif)

## Start setup

Install Node.js 20.11 or newer and Git. Run `npx --yes github:bhnsadhu/auto` for one-time setup.

To keep the command available, use `npm install --global github:bhnsadhu/auto` with a user-owned npm prefix. Run `psst` to reopen setup. On macOS and Linux you can choose `npm install --global --prefix "$HOME/.local" github:bhnsadhu/auto` and put `~/.local/bin` on your PATH.

The printed URL includes a private setup key. Open it on the same computer. To skip automatic browser launch, use `psst --no-open`.

## Pair a phone

1. Open [@BotFather](https://t.me/BotFather) in Telegram, send `/newbot`, then choose the bot's name and username. Use one dedicated bot per computer. An existing webhook or another app polling the bot will interfere with replies.
2. Choose **Pair phone** and paste the token only into the local setup form. Never put it in a repository, a shell command or a support request.
3. Scan the QR code or click **Open in Telegram**. Press **Start** in a private chat before the code expires in five minutes. Anyone who gets that link could try to pair first.
4. Turn on **Answer on phone** if you want to send question text and choices to Telegram. Choose a reply window and click **Test phone**.
5. Tap a button or use Telegram's **Reply** gesture on that message. Sending a new unrelated message won't answer the question. The browser should report that a reply was received.

If the question has multiple parts, answer each in turn within the same deadline. For multiple selections, use a text reply with comma-separated choices. Tap **Answer on laptop** to return control without submitting any partial answers.

## Connect your tools

Enable the switches you want. Restart the tools to load the new settings. The installed label only confirms that Psst found the expected hook definitions.

| Local integration | What happens |
| --- | --- |
| [Claude Code](https://code.claude.com/docs/en/hooks#permissionrequest) | Interactive `AskUserQuestion` requests can accept answers directly through a permission hook. The local prompt may also appear. Headless sessions can skip this hook. |
| [Codex](https://learn.chatgpt.com/docs/hooks) | Review the Psst commands under `/hooks` or **Settings → Hooks** and trust them before use. A phone answer intercepts `request_user_input` or its async variant. The original call can say “Blocked by hook.” The answer is returned as feedback for the model, which decides how to proceed. |
| Both tools | If a turn ends in a question mark, Psst can offer the last paragraph and ask the tool to continue with your answer. A continued turn won't recursively trigger this same fallback. |
| Scripts | `psst remind` sends an alert. `psst ask` prints a phone answer to standard output and exits nonzero if no answer is available. |

The interactive checks used Claude Code 2.1.185 and Codex CLI 0.177.4 on macOS, with local simulated model responses. The async question variant was tested with fixtures. Hosted sessions, disabled hooks and older clients can skip events.

Psst never grants command or plan approval. Permissions, external forms, oversized questions and some sensitive-looking prompts produce a generic reminder. In reply mode a synchronous hook can hold the local prompt until you answer or the timer expires. Switch to reminders if you want to answer locally right away.

## Use another tool

Have a script call Psst before the part that needs an answer. Treat the reply as untrusted text. Pick from known values before using it.

```sh
if theme=$(psst ask "Choose light or dark"); then
  case "$theme" in
    light|dark) printf 'Selected theme %s\n' "$theme" ;;
    *) printf 'Unknown theme. Choose on the laptop.\n' ;;
  esac
else
  printf 'No phone reply. Choose on the laptop.\n'
fi
```

Never pass answers to a shell for execution. The script decides what to do when no answer arrives.

## Privacy and storage

- Reminder mode sends a fixed message identifying the tool and kind of request. Desktop notifications also use generic text.
- Reply mode sends question text, choices and option descriptions to Telegram. The [secret checks](../src/prompts.mjs) are best effort. Avoid reply mode for private work. Telegram [cloud chats](https://telegram.org/faq#q-so-how-do-you-encrypt-data) lack end-to-end encryption. Replies may appear in the original tool's history.
- The bot token and chat ID live in `~/.config/psst/settings.json` as plain text. Psst sets the directory to `0700` and file to `0600` on Unix. Processes running as you can read them. Protect your Telegram account and computer.
- Enabling tools copies the runtime into `~/.local/share/psst/src/` and updates the selected user's `~/.claude/settings.json` or `~/.codex/hooks.json`. Custom `CLAUDE_CONFIG_DIR` and `CODEX_HOME` locations are honored when set during installation.
- Psst ignores unthreaded messages, group messages, replies from other accounts and expired requests. It doesn't read transcripts or keep a separate message archive.

## Troubleshooting and removal

Run `psst status` to check hook definitions and `psst test` to request a test notification from each enabled destination. The macOS notifier uses AppleScript, Linux requires `notify-send`, and Windows uses PowerShell. Desktop display depends on the notification settings of the current session. Linux and Windows delivery have not been tested on native machines.

If a tool misses questions after an update, run `psst enable` to refresh the runtime and hook commands, restart the tools and check hook trust again. When using npx, run `npx --yes github:bhnsadhu/auto enable`. Select a single tool by appending `claude` or `codex`.

To remove Psst, choose **Disconnect** in setup, run `psst disable`, then restart the tools. Run `npm uninstall --global psst-relay` with the same npm prefix if you installed it globally. You can now remove the Psst configuration and runtime directories above. Disconnecting leaves old messages in Telegram. If the token leaked, revoke it with BotFather.
