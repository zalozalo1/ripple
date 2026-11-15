import { execFileSync } from 'node:child_process';
export function localCode(email: string, cloudflare = false) {
  return execFileSync(
    'uv',
    [
      'run',
      '--project',
      'backend',
      'python',
      'scripts/read-local-code.py',
      email,
      ...(cloudflare ? ['--cloudflare'] : []),
    ],
    { encoding: 'utf8', windowsHide: true },
  ).trim();
}
