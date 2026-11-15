import type { QueuedMessage } from './types';

let connection: Promise<IDBDatabase> | null = null;
function open() {
  connection ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('ripple-outbox', 1);
    request.onupgradeneeded = () => {
      request.result
        .createObjectStore('messages', { keyPath: 'client_id' })
        .createIndex('user_id', 'user_id');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(
        new Error(
          'Your browser could not open the offline outbox. Allow site storage and try again.',
        ),
      );
  });
  return connection;
}
export async function queuedMessages(user_id: string): Promise<QueuedMessage[]> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const request = db
      .transaction('messages')
      .objectStore('messages')
      .index('user_id')
      .getAll(user_id);
    request.onsuccess = () =>
      resolve(
        request.result.sort((a: QueuedMessage, b: QueuedMessage) => a.created_at - b.created_at),
      );
    request.onerror = () => reject(request.error);
  });
}
export async function saveQueued(user_id: string, item: QueuedMessage) {
  const db = await open();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction('messages', 'readwrite');
    tx.objectStore('messages').put({ ...item, user_id });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
export async function removeQueued(client_id: string) {
  const db = await open();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction('messages', 'readwrite');
    tx.objectStore('messages').delete(client_id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
