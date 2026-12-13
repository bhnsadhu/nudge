import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// Only public demo files belong in the static export. Pairing runs on loopback.
const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const root = fileURLToPath(new URL('../public/', import.meta.url));
const font = fileURLToPath(import.meta.resolve('@fontsource-variable/inter/files/inter-latin-standard-normal.woff2'));
mkdirSync(dist, { recursive: true });
copyFileSync(join(root, 'home.html'), join(dist, 'index.html'));
for (const name of ['home.js', 'home.css', 'wave.svg', 'mark.svg', 'reply.html', 'reply.css', 'reply.js']) copyFileSync(join(root, name), join(dist, name));
copyFileSync(font, join(dist, 'inter.woff2'));
copyFileSync(join(dirname(font), '..', 'LICENSE'), join(dist, 'inter-license.txt'));
const robots = readFileSync(join(root, 'robots.txt'), 'utf8')
  .replace('User-agent: *\nDisallow: /\n', 'User-agent: *\nAllow: /\nDisallow: /setup\n');
writeFileSync(join(dist, 'robots.txt'), robots);
