# Psst

**Answer a waiting terminal from Telegram, or get a reminder to check your laptop.**

Run this on the computer doing the work with Node.js 20.11+ and Git installed.

```sh
npx --yes github:bhnsadhu/auto
```

Try the **Question** and **Reminder** previews before connecting anything. [Watch the demo and check tool support →](docs/guide.md)

## The problem

You start a long job, put the laptop down and come back to a question that appeared a minute after you left. The process was running the whole time. The work was waiting for you.

**The goal is to get the right question to you while there's still time to answer it.**

## How it works

1. **Pair once.** Choose **Pair phone** in the local setup page. Create a dedicated Telegram bot through [BotFather](https://t.me/BotFather), paste its token into the local form, scan the code and tap **Start**.
2. **Choose your tools.** Enable the integrations you use, restart those tools and [review any new hooks](docs/guide.md#connect-your-tools). Changes apply across projects.
3. **Choose what leaves the laptop.** Reminders include the tool name and type of request. Turn on **Answer on phone** to share question text and choices with Telegram.
4. **Test the connection.** Click **Test phone**. In reply mode, tap a choice or use Telegram's **Reply** on that specific message. Wait for the confirmation in setup.
5. **Close setup.** Press Ctrl+C in the setup terminal. Leave the laptop awake, online and running the original session. The next question can reach you on another network.

<img src="docs/screenshots/pair.png" width="420" alt="Psst’s dark pairing dialog with BotFather instructions, an empty token field and a Get pairing code button">

Never share your token, setup link or pairing code. Bot messages travel through Telegram's [cloud chats](https://telegram.org/faq#q-so-how-do-you-encrypt-data). Keep sensitive projects in reminder mode.

## Product decisions

| Decision | Trade-off |
| --- | --- |
| Use a personal bot | Each person sets up a bot once. Nobody has to host an inbox or pay for SMS. |
| Start with reminders | You get a heads-up without forwarding the question. Reply mode needs a separate opt-in. |
| Keep permissions local | A command, plan review or permission request means a trip to the laptop. A chat message cannot approve one through Psst. |
| Give each question a deadline | Choose 1, 3 or 5 minutes. A missed window triggers one more reminder and gives control back to the original tool. |
| Handle one interactive request at a time | If another session asks while you're answering, it sends a reminder. The two sessions can't compete for the same inbox. |

## Architecture

```mermaid
flowchart TD
  hook["Local hook or script"] --> route["Psst checks the request"]
  route -->|Question| bot["Telegram chat"]
  route -->|Reminder| local["Check the laptop"]
  bot -->|Matching reply| tool["Return answer to tool"]
  bot -->|Timeout| local
```

The browser only configures the relay. A hook starts a short-lived process on your computer, makes outbound HTTPS requests to Telegram and exits. Desktop alerts use the operating system. No public endpoint or always-on browser is required.

## Hard problems

**Which question did you mean?** A chat can contain yesterday's question and today's. [The reply handler](src/telegram.mjs) checks the sender, private chat and message ID. Buttons also carry a random value specific to that question. In [one test](test/phone.test.mjs), **12 invalid updates** arrive before the valid answer. Only the matching one gets through.

**What happens if you walk back to the laptop?** Selecting **Answer on laptop**, disconnecting or reaching the deadline returns no decision. A form with several questions returns answers only once all its fields are complete. The [routing tests](test/relay.test.mjs) disconnect the phone during a pending reply and verify it has no effect.

**What survives an update?** Package caches can disappear. [The installer](src/install.mjs) points each tool to a stable user-level copy of the hook. Tests enable it twice, remove it twice and compare the remaining settings with the originals.

## Results

**36 automated tests** pass with local fixtures. They cover the command line, configuration changes, pairing, reply matching, expiry, cancellation and the setup server.

**2 interactive tools** were checked on macOS using simulated model responses. One accepted a form answer directly. The other received feedback and continued. [The guide](docs/guide.md#connect-your-tools) explains the difference.

The browser flow was exercised with a simulated Telegram bot. Real phone delivery, mobile latency and time saved haven't been measured.

## How it was built

1. **Install cleanly.** Preserve existing hook groups and make removal repeatable.
2. **Return a reply.** Map each event to an answerable question or a reminder. Match the reply to its original message.
3. **Make pairing visible.** Add a local QR code, an interactive preview and a test button.
4. **Handle a missed alert.** Send a separate reminder when a phone question expires.

## Tech stack

| Layer | Technology |
| --- | --- |
| Hook runtime | Node.js built-ins, including fetch and file operations |
| Setup | Loopback HTTP, HTML, CSS, JavaScript, Public Sans and uqr |
| Messaging | [Telegram Bot API](https://core.telegram.org/bots/api) with outbound long polling |
| Testing | Node's test runner, temporary home directories and simulated bot updates |
| Delivery cost | **$0** for the relay using the [free bot platform](https://core.telegram.org/bots/). Existing tools and connectivity keep their usual costs. |

## Run it locally

```sh
# Install the setup dependencies in a checkout
git clone https://github.com/bhnsadhu/auto.git
cd auto
npm ci

# Open setup in a browser on this computer
npm start

# Run offline checks
npm test

# Inspect the current user's configuration
node src/cli.mjs status

# Ask a question from another program after enabling phone replies
node src/cli.mjs ask "Which branch should I use?"

# Remove only the hooks installed by Psst
node src/cli.mjs disable
```

No environment variables or deployment are required. Pairing saves a token in your home directory. [Installation, script examples and removal](docs/guide.md) cover the details.

## Project structure

```text
public/            Setup controls and interactive phone preview
src/cli.mjs        Commands for setup, testing and scripts
src/server.mjs     Local API and pairing session
src/install.mjs    Merge and remove hook definitions
src/hook.mjs       Read an event and return a decision
src/prompts.mjs    Identify questions and format replies
src/relay.mjs      Select the destination
src/telegram.mjs   Pair the chat and validate answers
src/state.mjs      Store preferences and coordinate the inbox
test/              Offline checks
```

## What's next

- An app must expose a local event or call a Psst command. The relay can't detect a silent hang or a prompt inside an unrelated website.
- A final paragraph ending in a question mark can be optional. Measure unnecessary reminders before changing that rule.
- Test mobile delivery across Wi-Fi and cellular, then measure how often replies arrive before the deadline.
