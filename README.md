# Nudge

**Get a message when your terminal needs input. Answer on your phone while your laptop keeps working.**

[**Try the interactive demo → nudge.bhanusadhu.com**](https://nudge.bhanusadhu.com) · No account needed.

Run `npx --yes github:bhnsadhu/nudge setup` on your laptop. You’ll need Node.js 20.11 or newer and Git. [Choose an app and connect it →](docs/guide.md)

![Nudge demo showing a checkout question, a phone reply that resumes the terminal, and a reminder for a permission request](docs/screenshots/preview.gif)

## The problem

You start a long task, leave your desk and come back to a question that has been waiting the whole time. A completion notification never fires because the task is still open.

**The goal is to shorten the time between a tool asking for input and the next step starting.** A quick choice can travel back through chat. If a decision needs your attention at the computer, you’ll know to go back.

## How it works

1. **Pick one destination.** Connect a messaging app, email address or push topic. Keep desktop alerts on if you want a second signal.
2. **Check delivery.** Enter the pairing code on the laptop or scan the Telegram QR code. Lock your phone and send a test reminder to check the notification.
3. **Choose how much to share.** Start with reminders. To share questions, select **Enable replies** and answer a sample question on your phone. For iMessage, leave **Reply link** selected and tap the link within three minutes.
4. **Enable your tools.** Review the installed hooks and restart each tool. Close setup when you’re done. Keep the laptop awake and online.

| Destination | What to do when your phone lights up |
| --- | --- |
| [iMessage](docs/guide.md#imessage) | Tap a private link to choose or type an answer in your browser. Requires a Mac. |
| [Slack](docs/guide.md#slack) | Reply in the bot thread or prefix your DM with the request code. |
| [Discord](docs/guide.md#discord) | Use Reply in a private channel and keep the bot mention on. |
| [Telegram](docs/guide.md#telegram) | Tap a button or reply directly to the question. |
| [Email](docs/guide.md#email) | Read a reminder sent from Apple Mail on a Mac. Answer on the laptop. |
| [ntfy](docs/guide.md#ntfy) | Get a push reminder on iPhone or Android. Answer on the laptop. |

![Local pairing dialog explaining how to send a test code to your own iMessage address](docs/screenshots/pair.png)

[See which tools can receive answers and which send reminders](docs/guide.md#enable-your-tools). Other programs can call `nudge remind` or capture the output of `nudge ask "Which theme?"`. Treat replies as untrusted text.

## Product decisions

| Decision | Trade-off |
| --- | --- |
| Run on the laptop | No Nudge account, hosting bill or inbound internet port. A sleeping computer cannot receive answers. |
| Start with reminders | A generic alert keeps question text local. Reading a question on your phone requires a separate test. |
| Keep approvals local | You can change a design choice remotely. Permission requests and plan reviews require a trip back to the computer. |
| Connect one app at a time | There’s one place to look for an answer. Switching apps requires disconnecting and pairing again. |
| Bound the wait | Choose **1, 3 or 5 minutes**. The default is **3 minutes**. Late replies cannot change a later session. |

## Architecture

```mermaid
flowchart TD
    A["Tool event or script"] --> B["Local hook or command"]
    B --> C{"Supported question and replies enabled?"}
    C -->|No| D["Generic reminder"]
    C -->|Yes| E{"Inbox available?"}
    E -->|Busy| D
    E -->|Yes| F["Send question through chosen app"]
    F --> G{"Matching reply in time?"}
    G -->|Yes| H["Return answer to waiting process"]
    G -->|No| I["Resume on the laptop"]
    D --> I
```

The browser talks to a server bound to `127.0.0.1` during setup. The installed hook runs separately and contacts the selected app directly. Credentials stay in a local settings file in plain text. The messaging provider sees the content sent through its service.

## Hard problems

**Two sessions can ask at the same time.** Two readers of one bot inbox could consume each other’s updates. [The inbox lock](src/state.mjs) publishes a directory with a unique owner ticket. In the [recovery test](test/inbox.test.mjs), **8 workers** compete for a stale lock and **1** takes ownership. The others can still send reminders.

**A reply needs a destination.** A plain “yes” in a busy chat could answer the wrong question. Each adapter checks a message reference, a request code or a one-time button value and the expected conversation. [The relay](src/channels.mjs) checks the deadline and active connection before accepting a result.

**iMessage can send a question without reading your inbox.** In the default link mode, the browser encrypts your answer and the laptop sends an encrypted receipt through ntfy.sh. [Both installed hooks](test/imessage-runtime.test.mjs) are tested with Messages access blocked. The optional **Text back** mode reads the local database and can require Full Disk Access.

## Results

- **124 automated tests passed** on macOS. They cover prompt handling, provider responses, cancellation, settings, hook installation, reply matching and timeouts.
- **24 browser pairing runs passed** across **6 destinations** and **4 viewport widths**. The checks use disposable settings and simulated deliveries. They verify that reminder-only apps cannot enable replies.
- **24 hook and destination combinations** passed with simulated transports. A second session sent a generic reminder without taking over the waiting inbox.
- **5 viewport widths** from **320 to 1440 pixels** passed the interactive demo checks.

A [WebKit test](tools/check-replies.mjs) opened the deployed reply page in an iPhone-sized browser and sent an encrypted choice through the live ntfy service. The laptop confirmed the same submission. A separate ntfy subscriber received a pairing code, a reminder and an alert from a hook. These checks used test data. Delivery to a locked phone, personal accounts and time saved remain unverified. Test your own accounts on a locked phone before you rely on them. Self-addressed iMessages can sync silently. The default iMessage link works without Full Disk Access. Keep it private. Anyone with the link can answer once while the question is open.

## How it was built

1. **Install without replacing preferences.** Merge named commands into existing user settings and remove only matching entries.
2. **Return a single answer.** Tie each question to its originating process and give control back when the reply window closes.
3. **Make pairing local.** Add a browser setup page, short-lived challenges and a real reply check.
4. **Expand delivery.** Separate the shared question flow from the rules for threads, bot chats, phone messages and one-way alerts.
5. **Make it testable before pairing.** Build a standalone demo that can run without any account or setup API.

## Tech stack

| Layer | Technology |
| --- | --- |
| Commands, hooks and setup API | Node.js built-ins |
| Browser UI | HTML, CSS, JavaScript, Inter and local QR generation with uqr |
| Delivery | HTTPS, native desktop notifications and macOS automation |
| Storage | Local JSON settings, plus read-only SQLite for optional iMessage text replies |
| Testing | Node test runner and Playwright with Chromium |

## Run it locally

```sh
# Get the source
git clone https://github.com/bhnsadhu/nudge.git
cd nudge
npm ci

# Run the demo and open setup from Get started
npm start

# In a second terminal, check the runtime and pairing flows
npm test
npx playwright install chromium
npm run check:ui

# Export the public demo to dist/
npm run build

# Compare the live site with the build and exercise desktop and mobile views
npx playwright install webkit
npm run check:replies
npm run check:site
```

No environment file is required. To use an existing Chrome installation for browser checks, set `CHROME_PATH` to its executable. The static export contains the demo and install instructions. Pairing always runs on the laptop.

## Project structure

```text
src/cli.mjs          Entry point for setup and script commands
src/server.mjs       Local setup API and verification challenges
src/install.mjs      User-level hook registration
src/prompts.mjs      Question parsing and reply formatting
src/relay.mjs        Routing and fallback behavior
src/channels.mjs     Destination selection and reply handling
public/              Setup and standalone demo
test/                Runtime, adapter and configuration tests
tools/               Browser checks and static export
docs/guide.md        Connection, privacy and removal instructions
```

## What’s next

- A silent hang can go undetected. Hooks need a supported event, and a final question mark is only a clue.
- Some tools receive an answer as feedback and decide whether to continue. Test this with your version of the tool.
- The next measurement is the delay from a real prompt to a locked-phone alert and back to a resumed session for each app.
