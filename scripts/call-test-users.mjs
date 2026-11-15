// Creates only sender-owned aliases. Credentials and verification tickets stay in ignored data/.
import { chromium } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { parse } from 'jsonc-parser';
import { execFileSync } from 'node:child_process';
const config = parse(readFileSync('backend/wrangler.jsonc', 'utf8'));
const mode = process.argv[2],
  local = mode === 'local';
const base = local ? 'http://127.0.0.1:8787' : config.vars.APP_ORIGIN,
  sender = config.vars.SMTP_USER;
if (!local && (!sender.endsWith('@gmail.com') || !base.startsWith('https://')))
  throw Error('Configure the sender-owned Gmail account and HTTPS origin first.');
const file = local ? 'data/call-local-users.json' : 'data/call-live-users.json';
const browser = await chromium.launch();
const request = await browser.newContext();
const save = (data) => {
  mkdirSync('data', { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2));
};
try {
  if (mode === 'prepare' || local) {
    if (existsSync(file))
      throw Error(
        'A private test account file already exists. Reuse or clean up its exact identities before preparing new ones.',
      );
    const data = {};
    for (const [role, name] of [
      ['alex', 'Alex Morgan'],
      ['jamie', 'Jamie Chen'],
      ['sofia', 'Sofia Rivera'],
    ]) {
      const username = 'call_' + randomBytes(6).toString('hex');
      const person = {
        username,
        name,
        email: local ? username + '@example.com' : sender.replace('@', `+verify_${username}@`),
        password: randomBytes(24).toString('base64url'),
      };
      const response = await request.request.post(base + '/api/auth/register', {
        headers: { origin: base },
        data: person,
      });
      if (response.status() !== 202) throw Error('Registration failed: ' + response.status());
      const pending = await response.json();
      data[role] = { ...person, verification_token: pending.verification_token };
      save(data);
      if (!pending.delivery_sent) throw Error('Gmail did not accept the verification email');
      if (local) {
        const code = execFileSync(
          'uv',
          [
            'run',
            '--project',
            'backend',
            'python',
            'scripts/read-local-code.py',
            person.email,
            '--cloudflare',
          ],
          { encoding: 'utf8', windowsHide: true },
        ).trim();
        const verified = await request.request.post(base + '/api/auth/verify-email', {
          headers: { origin: base },
          data: { verification_token: pending.verification_token, code },
        });
        if (verified.status() !== 200)
          throw Error('Local verification failed: ' + verified.status());
        data[role].id = (await verified.json()).id;
        delete data[role].verification_token;
        save(data);
      }
      console.log(`${role}: ${person.email}`);
    }
  } else if (mode === 'verify') {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    const codes = JSON.parse(readFileSync('data/call-test-codes.json', 'utf8'));
    for (const [role, person] of Object.entries(data)) {
      if (person.id) continue;
      const response = await request.request.post(base + '/api/auth/verify-email', {
        headers: { origin: base },
        data: { verification_token: person.verification_token, code: codes[role] },
      });
      if (response.status() !== 200)
        throw Error('Verification failed for ' + role + ': ' + response.status());
      person.id = (await response.json()).id;
      delete person.verification_token;
      save(data);
      console.log('Verified production test account: ' + role);
    }
  } else throw Error('Use prepare or verify');
} finally {
  await request.close();
  await browser.close();
}
