import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'jsonc-parser';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (process.env.RIPPLE_ALLOW_DEPLOY !== 'yes')
  throw new Error(
    'Deployment is locked. Run this script only after the project owner explicitly approves deployment, then set RIPPLE_ALLOW_DEPLOY=yes.',
  );
const config = parse(readFileSync(path.join(root, 'backend', 'wrangler.jsonc'), 'utf8'));
if (
  config.d1_databases[0].database_id.startsWith('00000000') ||
  config.vars.APP_ORIGIN.includes('.example') ||
  !config.vars.APP_ORIGIN.startsWith('https://') ||
  config.vars.COOKIE_SECURE !== 'true'
)
  throw new Error(
    'Set a real D1 ID, exact HTTPS APP_ORIGIN, and secure production cookies before deploying.',
  );
function run(command, args, cwd = root) {
  const result = spawnSync(command, args, {
    cwd,
    stdio: 'inherit',
    env: process.env,
    windowsHide: true,
  });
  if (result.status !== 0) process.exit(result.status || 1);
}
run(process.execPath, ['scripts/build-cloudflare.mjs']);
run('uv', ['run', 'pywrangler', 'sync'], path.join(root, 'backend'));
run('uv', ['run', 'pywrangler', 'deploy', '--env='], path.join(root, 'backend'));
