import { promptFor } from './prompts.mjs';
import { route } from './relay.mjs';

async function main() {
  let raw = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    if (raw.length + chunk.length > 1024 * 1024) return;
    raw += chunk;
  }
  const prompt = promptFor(process.argv[2], JSON.parse(raw));
  if (!prompt) return;
  const response = await route(prompt);
  if (response) process.stdout.write(JSON.stringify(response) + '\n');
}

// Silence hands control to the tool's normal prompt. Never log hook input or tokens.
main().catch(() => {});
