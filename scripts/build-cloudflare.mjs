import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import './prepare-worker.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const build = spawnSync(
  process.execPath,
  ['frontend/node_modules/next/dist/bin/next', 'build', 'frontend'],
  {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, NEXT_PUBLIC_API_URL: '' },
    windowsHide: true,
  },
);
if (build.status !== 0) process.exit(build.status || 1);
await import('./secure-headers.mjs');
