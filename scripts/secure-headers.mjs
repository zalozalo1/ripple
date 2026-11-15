import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'jsonc-parser';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'frontend', 'out');
const hashes = new Set();
function scan(dir) {
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, item.name);
    if (item.isDirectory()) scan(file);
    else if (item.name.endsWith('.html'))
      for (const match of readFileSync(file, 'utf8').matchAll(
        /<script\b([^>]*)>([\s\S]*?)<\/script>/g,
      )) {
        if (!/\bsrc=/.test(match[1]) && match[2])
          hashes.add(`'sha256-${createHash('sha256').update(match[2]).digest('base64')}'`);
      }
  }
}
scan(out);
const config = parse(readFileSync(path.join(root, 'backend', 'wrangler.jsonc'), 'utf8'));
const websocket = new URL(config.vars.APP_ORIGIN);
websocket.protocol = websocket.protocol === 'https:' ? 'wss:' : 'ws:';
const csp = `default-src 'self'; script-src 'self' ${[...hashes].join(' ')}; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self' ${websocket.origin}; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`;
writeFileSync(
  path.join(out, '_headers'),
  `/*\n  Content-Security-Policy: ${csp}\n  X-Content-Type-Options: nosniff\n  X-Frame-Options: DENY\n  Referrer-Policy: same-origin\n  Permissions-Policy: camera=(self), microphone=(self), display-capture=(self), speaker-selection=(self), geolocation=()\n  Strict-Transport-Security: max-age=31536000\n`,
);
console.log(`Prepared static security headers with ${hashes.size} script hashes.`);
