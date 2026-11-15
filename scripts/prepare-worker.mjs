import { mkdirSync, copyFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const target = path.join(root, 'backend', '.worker');
mkdirSync(path.join(target, 'backend'), { recursive: true });
copyFileSync(path.join(root, 'worker.py'), path.join(target, 'worker.py'));
// An allowlist keeps local databases, test data, virtualenvs, and secrets out of the bundle.
for (const file of [
  '__init__.py',
  'main.py',
  'db.py',
  'security.py',
  'realtime.py',
  'recovery.py',
  'mail.py',
  'verification.py',
  'calls.py',
])
  copyFileSync(path.join(root, 'backend', file), path.join(target, 'backend', file));
