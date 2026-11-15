import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import './prepare-worker.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const child = spawn(
  'uv',
  ['run', 'pywrangler', 'dev', '--env', 'local', '--ip', '127.0.0.1', '--port', '8787'],
  {
    cwd: path.join(root, 'backend'),
    stdio: 'inherit',
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
    windowsHide: true,
  },
);
child.on('exit', (code) => process.exit(code || 0));
