import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
for (const file of ['backend/.env', 'frontend/.env.local'])
  if (existsSync(path.join(root, file))) process.loadEnvFile(path.join(root, file));
if (process.env.APP_ENV === 'production')
  throw new Error('The development launcher cannot run in production.');
const children = [];
function start(command, args, options = {}) {
  const child = spawn(command, args, { cwd: root, stdio: 'inherit', env: process.env, ...options });
  children.push(child);
  child.on('error', (error) => {
    console.error(error.message);
    shutdown();
  });
  return child;
}
async function run(command, args) {
  const child = start(command, args);
  await new Promise((resolve, reject) =>
    child.on('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`${command} exited with ${code}`)),
    ),
  );
}
function shutdown() {
  for (const child of children) {
    if (process.platform === 'win32')
      spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], {
        stdio: 'ignore',
        windowsHide: true,
      });
    else child.kill('SIGTERM');
  }
  process.exit();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
if (process.env.RIPPLE_DEMO !== '0')
  await run('uv', ['run', '--project', 'backend', 'python', '-m', 'backend.seed']);
start('uv', [
  'run',
  '--project',
  'backend',
  'uvicorn',
  'backend.main:app',
  '--host',
  '127.0.0.1',
  '--port',
  '8000',
  '--ws-max-size',
  '4096',
]);
start(process.execPath, [
  'frontend/node_modules/next/dist/bin/next',
  'dev',
  'frontend',
  '--hostname',
  '127.0.0.1',
  '--port',
  '3000',
]);
console.log('\nRipple is local at http://127.0.0.1:3000 · API http://127.0.0.1:8000\n');
