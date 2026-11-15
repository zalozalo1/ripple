'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, API, ApiError, post, titleFor } from './api';
import type { Conversation, Message, QueuedMessage, ServerEvent, User } from './types';
import { queuedMessages, saveQueued, removeQueued } from './outbox';

function mergeMessages(previous: Message[], incoming: Message[]) {
  const byId = new Map(previous.map((m) => [m.id, m]));
  for (const m of incoming) {
    for (const [id, old] of byId)
      if (old.client_id === m.client_id && old.sender_id === m.sender_id) byId.delete(id);
    byId.set(m.id, m);
  }
  return [...byId.values()].sort(
    (a, b) => (a.pending ? a.created_at : a.id) - (b.pending ? b.created_at : b.id),
  );
}

export function useMessenger(
  user: User,
  onSessionLost: () => void,
  onUserUpdate: (user: User) => void,
) {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Record<string, Message[]>>({});
  const [hasMore, setHasMore] = useState<Record<string, boolean>>({});
  const [status, setStatus] = useState<'connecting' | 'online' | 'offline'>('connecting');
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [typing, setTyping] = useState<Record<string, { name: string; at: number }>>({});
  const active = useRef(activeId);
  active.current = activeId;
  const allConversations = useRef(conversations);
  allConversations.current = conversations;
  const userRef = useRef(user);
  userRef.current = user;
  const cursor = useRef(0);
  const queue = useRef<QueuedMessage[]>([]);
  const flushing = useRef(false);
  const flushAgain = useRef(false);
  const running = useRef(false);
  const again = useRef(false);
  const alive = useRef(true);
  const audio = useRef<AudioContext | null>(null);

  const report = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && err.status === 401) onSessionLost();
      else setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
    },
    [onSessionLost],
  );
  const refreshConversations = useCallback(async () => {
    const rows = await api<Conversation[]>('/api/conversations');
    if (alive.current) setConversations(rows);
    return rows;
  }, []);
  const refreshMessages = useCallback(async (cid: string, changes: number[] = []) => {
    const data = await api<{ messages: Message[]; has_more: boolean }>(
      `/api/conversations/${cid}/messages`,
    );
    const changed = await Promise.all(
      changes.map((id) =>
        api<Message>(`/api/messages/${id}`).catch((e) =>
          e instanceof ApiError && e.status === 404
            ? { id, removed: true as const }
            : Promise.reject(e),
        ),
      ),
    );
    if (!alive.current) return;
    setMessages((old) => {
      const previous = old[cid] || [];
      const min = data.messages[0]?.id ?? Infinity;
      const retained = previous.filter((m) => m.pending || m.id < min);
      let merged = mergeMessages(retained, data.messages);
      for (const item of changed) {
        if ('removed' in item)
          merged = merged
            .filter((m) => m.id !== item.id)
            .map((m) => (m.reply?.id === item.id ? { ...m, reply: null } : m));
        else {
          merged = mergeMessages(merged, [item]);
          merged = merged.map((m) =>
            m.reply?.id === item.id
              ? {
                  ...m,
                  reply: {
                    ...m.reply,
                    text: item.deleted ? 'Message unsent' : item.text,
                    deleted: item.deleted,
                  },
                }
              : m,
          );
        }
      }
      return { ...old, [cid]: merged };
    });
    setHasMore((old) => ({ ...old, [cid]: old[cid] === false ? false : data.has_more }));
  }, []);

  const flush = useCallback(async () => {
    if (flushing.current) {
      flushAgain.current = true;
      return;
    }
    if (!navigator.onLine) return;
    flushing.current = true;
    try {
      do {
        flushAgain.current = false;
        queue.current = await queuedMessages(user.id);
        while (queue.current.length) {
          const item = queue.current[0];
          try {
            const sent = await post<Message>(`/api/conversations/${item.cid}/messages`, item);
            if (!alive.current) break;
            setMessages((old) => ({
              ...old,
              [item.cid]: mergeMessages(old[item.cid] || [], [sent]),
            }));
            queue.current = queue.current.filter((q) => q.client_id !== item.client_id);
            await removeQueued(item.client_id);
          } catch (err) {
            if (err instanceof ApiError && err.status === 401) {
              // Keep the durable send until this user signs in again.
              report(err);
              break;
            }
            if (
              err instanceof ApiError &&
              err.status >= 400 &&
              err.status < 500 &&
              err.status !== 429
            ) {
              queue.current = queue.current.filter((q) => q.client_id !== item.client_id);
              await removeQueued(item.client_id);
              setMessages((old) => ({
                ...old,
                [item.cid]: (old[item.cid] || []).map((m) =>
                  m.client_id === item.client_id ? { ...m, pending: true, failed: true } : m,
                ),
              }));
              report(err);
            }
            break;
          }
        }
      } while (flushAgain.current && alive.current);
    } catch (err) {
      report(err);
    } finally {
      flushing.current = false;
    }
  }, [user.id, report]);

  const drain = useCallback(async () => {
    if (running.current) {
      again.current = true;
      return;
    }
    running.current = true;
    try {
      do {
        again.current = false;
        let more = true;
        const events: ServerEvent[] = [];
        let nextCursor = cursor.current;
        while (more) {
          const page = await api<{ events: ServerEvent[]; cursor: number; has_more: boolean }>(
            `/api/events?after=${nextCursor}`,
          );
          events.push(...page.events);
          nextCursor = page.cursor;
          more = page.has_more;
        }
        if (events.length) {
          if (events.some((e) => e.kind === 'call')) window.dispatchEvent(new Event('ripple:call'));
          if (events.some((e) => e.kind === 'profile')) onUserUpdate(await api<User>('/api/me'));
          const rows = await refreshConversations();
          const cid = active.current;
          if (cid && events.some((e) => e.conversation_id === cid)) {
            if (rows.some((c) => c.id === cid))
              await refreshMessages(
                cid,
                events
                  .filter((e) => e.conversation_id === cid && e.payload.message_id)
                  .map((e) => e.payload.message_id!),
              );
            else {
              setActiveId(null);
              setMessages((old) => {
                const next = { ...old };
                delete next[cid];
                return next;
              });
            }
          }
          const incoming = events.filter(
            (e) => e.kind === 'message' && e.payload.sender_id !== user.id,
          );
          const announce = incoming.find((e) => {
            const c = rows.find((r) => r.id === e.conversation_id);
            return c && !c.muted && (!document.hasFocus() || active.current !== c.id);
          });
          if (announce && userRef.current.notifications) {
            const c = rows.find((r) => r.id === announce.conversation_id)!;
            if (
              typeof Notification !== 'undefined' &&
              Notification.permission === 'granted' &&
              !document.hasFocus()
            ) {
              const notification = new Notification(titleFor(c, user.id), {
                body: 'You have a new message',
                tag: c.id,
              });
              notification.onclick = () => {
                window.focus();
                setActiveId(c.id);
                notification.close();
              };
            }
            if (userRef.current.sounds && audio.current?.state === 'running') {
              const oscillator = audio.current.createOscillator();
              const gain = audio.current.createGain();
              oscillator.frequency.value = 660;
              gain.gain.value = 0.035;
              oscillator.connect(gain);
              gain.connect(audio.current.destination);
              oscillator.start();
              gain.gain.exponentialRampToValueAtTime(0.001, audio.current.currentTime + 0.18);
              oscillator.stop(audio.current.currentTime + 0.2);
            }
          }
          // Advance only after the corresponding snapshots have loaded successfully.
          cursor.current = nextCursor;
        }
      } while (again.current && alive.current);
    } catch (err) {
      report(err);
    } finally {
      running.current = false;
    }
  }, [refreshConversations, refreshMessages, report, user.id, onUserUpdate]);

  useEffect(() => {
    alive.current = true;
    let socket: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout>;
    let attempt = 0;
    let disposed = false;
    let lastReceived = Date.now();
    const connect = () => {
      if (disposed) return;
      setStatus(navigator.onLine ? 'connecting' : 'offline');
      socket = new WebSocket(`${API.replace(/^http/, 'ws')}/ws`);
      socket.onopen = () => {
        window.dispatchEvent(new Event('ripple:call'));
        attempt = 0;
        lastReceived = Date.now();
        setStatus('online');
        void drain();
        void flush();
      };
      socket.onmessage = (event) => {
        lastReceived = Date.now();
        const data = JSON.parse(event.data);
        if (data.kind === 'call') window.dispatchEvent(new Event('ripple:call'));
        if (data.kind === 'typing' && data.user_id !== user.id) {
          const key = `${data.conversation_id}:${data.user_id}`;
          setTyping((old) => {
            const next = { ...old };
            if (data.typing) next[key] = { name: data.name, at: Date.now() };
            else delete next[key];
            return next;
          });
        } else if (data.kind === 'presence') {
          setConversations((old) =>
            old.map((c) => ({
              ...c,
              members: c.members.map((p) =>
                p.id === data.user_id
                  ? {
                      ...p,
                      online: c.blocked ? false : data.online,
                      last_active: c.blocked ? null : data.last_active,
                    }
                  : p,
              ),
            })),
          );
        } else if (data.kind === 'auth') {
          void api('/api/me').catch(report);
        } else if (data.kind === 'sync' || (data.kind === 'pong' && data.cursor > cursor.current)) {
          void drain();
        }
      };
      socket.onclose = (event) => {
        if (disposed) return;
        setStatus('offline');
        if (event.code === 1008) {
          onSessionLost();
          return;
        }
        retry = setTimeout(connect, Math.min(30_000, 600 * 2 ** attempt++) + Math.random() * 400);
      };
      socket.onerror = () => socket?.close();
    };
    void (async () => {
      try {
        queue.current = await queuedMessages(user.id);
        for (const item of queue.current) {
          const pending: Message = {
            id: -Number.parseInt(item.client_id.replaceAll('-', '').slice(0, 12), 16),
            conversation_id: item.cid,
            sender_id: user.id,
            client_id: item.client_id,
            text: item.text,
            reply_id: item.reply_id ?? null,
            reply: null,
            attachment_id: item.attachment_id ?? null,
            attachment: item.attachment ?? null,
            forwarded: false,
            deleted: false,
            version: 1,
            created_at: item.created_at,
            edited_at: null,
            reactions: [],
            pending: true,
          };
          setMessages((old) => ({
            ...old,
            [item.cid]: mergeMessages(old[item.cid] || [], [pending]),
          }));
        }
        const snapshot = await api<{ cursor: number; conversations: Conversation[] }>('/api/sync');
        if (disposed) return;
        cursor.current = snapshot.cursor;
        setConversations(snapshot.conversations);
        setReady(true);
        if (window.matchMedia('(min-width: 761px)').matches)
          setActiveId(snapshot.conversations.find((c) => !c.archived)?.id || null);
        connect();
      } catch (err) {
        report(err);
        setReady(true);
      }
    })();
    let lastPing = Date.now();
    // Expire typing locally. Only the 25-second heartbeat touches the network.
    const tick = setInterval(() => {
      if (socket?.readyState === WebSocket.OPEN && Date.now() - lastReceived > 70000)
        socket.close();
      if (Date.now() - lastPing > 25000) {
        lastPing = Date.now();
        if (socket?.readyState === WebSocket.OPEN) socket.send('ping');
        void flush();
      }
      setTyping((old) =>
        Object.fromEntries(Object.entries(old).filter(([, value]) => Date.now() - value.at < 4500)),
      );
    }, 1500);
    const online = () => {
      if (socket?.readyState !== WebSocket.OPEN) {
        clearTimeout(retry);
        socket?.close();
        connect();
      } else void drain();
      void flush();
    };
    const unlock = () => {
      if (!audio.current) audio.current = new AudioContext();
      void audio.current.resume();
    };
    window.addEventListener('online', online);
    document.addEventListener('pointerdown', unlock, { once: true });
    return () => {
      disposed = true;
      alive.current = false;
      clearTimeout(retry);
      clearInterval(tick);
      socket?.close();
      window.removeEventListener('online', online);
      document.removeEventListener('pointerdown', unlock);
    };
  }, [user.id, drain, flush, report, onSessionLost]);

  useEffect(() => {
    if (!activeId) return;
    setLoadingMessages(true);
    void refreshMessages(activeId)
      .catch(report)
      .finally(() => setLoadingMessages(false));
  }, [activeId, refreshMessages, report]);

  const send = useCallback(
    (cid: string, value: Omit<QueuedMessage, 'cid' | 'client_id' | 'created_at'>) => {
      const item: QueuedMessage = {
        ...value,
        cid,
        client_id: crypto.randomUUID(),
        created_at: Date.now(),
      };
      const pending: Message = {
        id: -Number.parseInt(item.client_id.replaceAll('-', '').slice(0, 12), 16),
        conversation_id: cid,
        sender_id: user.id,
        client_id: item.client_id,
        text: item.text,
        reply_id: item.reply_id ?? null,
        reply: null,
        attachment_id: item.attachment_id ?? null,
        attachment: item.attachment ?? null,
        forwarded: !!item.forward_id,
        deleted: false,
        version: 1,
        created_at: item.created_at,
        edited_at: null,
        reactions: [],
        pending: true,
      };
      setMessages((old) => ({ ...old, [cid]: mergeMessages(old[cid] || [], [pending]) }));
      void saveQueued(user.id, item).then(flush).catch(report);
    },
    [user.id, flush, report],
  );

  const loadOlder = useCallback(
    async (cid: string) => {
      const first = messages[cid]?.find((m) => !m.pending);
      if (!first) return;
      const data = await api<{ messages: Message[]; has_more: boolean }>(
        `/api/conversations/${cid}/messages?before=${first.id}`,
      );
      setMessages((old) => ({ ...old, [cid]: mergeMessages(old[cid] || [], data.messages) }));
      setHasMore((old) => ({ ...old, [cid]: data.has_more }));
    },
    [messages],
  );

  const jumpToMessage = useCallback(
    async (cid: string, mid: number) => {
      if (!messages[cid]?.some((m) => m.id === mid)) {
        const data = await api<{ messages: Message[] }>(
          `/api/conversations/${cid}/messages?around=${mid}`,
        );
        setMessages((old) => ({ ...old, [cid]: mergeMessages(old[cid] || [], data.messages) }));
        await new Promise((resolve) => setTimeout(resolve, 80));
      }
      const el = document.getElementById(`message-${mid}`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el?.classList.add('highlight');
      setTimeout(() => el?.classList.remove('highlight'), 1800);
    },
    [messages],
  );

  const react = useCallback(
    async (message: Message, emoji: string) => {
      const previous = message.reactions;
      const nextEmoji = previous.find((r) => r.user_id === user.id)?.emoji === emoji ? null : emoji;
      setMessages((old) => ({
        ...old,
        [message.conversation_id]: (old[message.conversation_id] || []).map((m) =>
          m.id === message.id
            ? {
                ...m,
                reactions: [
                  ...m.reactions.filter((r) => r.user_id !== user.id),
                  ...(nextEmoji ? [{ user_id: user.id, emoji: nextEmoji }] : []),
                ],
              }
            : m,
        ),
      }));
      try {
        await post(`/api/messages/${message.id}/reaction`, { emoji: nextEmoji });
      } catch (err) {
        setMessages((old) => ({
          ...old,
          [message.conversation_id]: (old[message.conversation_id] || []).map((m) =>
            m.id === message.id ? { ...m, reactions: previous } : m,
          ),
        }));
        report(err);
      }
    },
    [report, user.id],
  );
  const retryMessage = useCallback(
    (message: Message) => {
      setMessages((old) => ({
        ...old,
        [message.conversation_id]: (old[message.conversation_id] || []).filter(
          (m) => m.id !== message.id,
        ),
      }));
      send(message.conversation_id, {
        text: message.text,
        attachment_id: message.attachment_id || undefined,
        attachment: message.attachment || undefined,
        reply_id: message.reply_id || undefined,
      });
    },
    [send],
  );

  return {
    conversations,
    activeId,
    setActiveId,
    messages: activeId ? messages[activeId] || [] : [],
    hasMore: activeId ? hasMore[activeId] : false,
    status,
    ready,
    error,
    setError,
    report,
    loadingMessages,
    typing,
    refreshConversations,
    refreshMessages,
    send,
    react,
    loadOlder,
    jumpToMessage,
    retryMessage,
  };
}
