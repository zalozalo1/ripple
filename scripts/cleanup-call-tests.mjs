// Produces a reviewable, exact-identity cleanup file; does not contact production.
import { readFileSync, writeFileSync } from 'node:fs';
const data = JSON.parse(readFileSync('data/call-live-users.json', 'utf8'));
const people = Object.values(data);
if (
  people.length !== 3 ||
  people.some(
    (p) =>
      !/^call_[a-f0-9]{12}$/.test(p.username) ||
      !/^[a-f0-9-]{36}$/.test(p.id) ||
      !/^[a-z0-9]+\+verify_call_[a-f0-9]{12}@gmail\.com$/.test(p.email),
  )
)
  throw Error('Unexpected fixture identities. Refusing cleanup.');
const ids = people.map((p) => `'${p.id}'`).join(','),
  emails = people.map((p) => `'${p.email}'`).join(',');
const conversations = `SELECT c.id FROM conversations c WHERE c.created_by IN (${ids}) AND NOT EXISTS(SELECT 1 FROM members m WHERE m.conversation_id=c.id AND m.user_id NOT IN (${ids})) AND NOT EXISTS(SELECT 1 FROM messages m WHERE m.conversation_id=c.id AND m.sender_id NOT IN (${ids}))`;
const messages = `SELECT id FROM messages WHERE conversation_id IN (${conversations})`;
const statements = [
  `DELETE FROM calls WHERE conversation_id IN (${conversations});`,
  `DELETE FROM hidden_messages WHERE message_id IN (${messages});`,
  `DELETE FROM reactions WHERE message_id IN (${messages});`,
  `DELETE FROM messages WHERE conversation_id IN (${conversations});`,
  `DELETE FROM attachment_access WHERE conversation_id IN (${conversations});`,
  `DELETE FROM events WHERE conversation_id IN (${conversations});`,
  `DELETE FROM members WHERE conversation_id IN (${conversations});`,
  `DELETE FROM conversations WHERE id IN (${conversations});`,
  `DELETE FROM attachment_access WHERE attachment_id IN (SELECT id FROM attachments WHERE owner_id IN (${ids}));`,
  `DELETE FROM attachments WHERE owner_id IN (${ids});`,
  `DELETE FROM hidden_messages WHERE user_id IN (${ids});`,
  `DELETE FROM blocks WHERE blocker_id IN (${ids}) OR blocked_id IN (${ids});`,
  `DELETE FROM events WHERE user_id IN (${ids});`,
  `DELETE FROM verification_challenges WHERE email IN (${emails});`,
  `DELETE FROM users WHERE id IN (${ids});`,
];
writeFileSync('data/call-live-cleanup.sql', statements.join('\n'));
writeFileSync(
  'data/call-live-cleanup-check.sql',
  `SELECT count(*) AS remaining FROM users WHERE id IN (${ids});\nSELECT count(*) AS shared_conversations FROM members WHERE user_id IN (${ids});`,
);
console.log(
  'Prepared cleanup for exactly three fixture identities and their test-only conversations.',
);
