'use client';
import { useEffect, useState } from 'react';
import { Search, Check, ArrowRight, LoaderCircle, Users, MessageCircle } from 'lucide-react';
import { api, post } from '@/lib/api';
import type { Conversation, User } from '@/lib/types';
import { Avatar, Modal } from './ui';

export function NewConversation({
  onClose,
  onCreated,
  addTo,
}: {
  onClose: () => void;
  onCreated: (c: Conversation | null) => void;
  addTo?: string;
}) {
  const [query, setQuery] = useState('');
  const [users, setUsers] = useState<User[]>([]);
  const [selected, setSelected] = useState<User[]>([]);
  const [group, setGroup] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      void api<User[]>(`/api/users?q=${encodeURIComponent(query)}`)
        .then((rows) => {
          if (!cancelled) setUsers(rows);
        })
        .catch((err) => {
          if (!cancelled) setError(err.message);
        });
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query]);
  async function create() {
    setBusy(true);
    setError('');
    try {
      if (addTo) {
        await post(`/api/conversations/${addTo}/members`, { user_id: selected[0].id });
        onCreated(null);
      } else
        onCreated(
          await post<Conversation>('/api/conversations', {
            user_ids: selected.map((u) => u.id),
            kind: group ? 'group' : 'direct',
            name: group ? name || 'Our little circle' : undefined,
          }),
        );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Please try again');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={addTo ? 'Add to the circle' : 'A new conversation'}
      subtitle="Good things start with a hello."
      onClose={onClose}
    >
      {!addTo && (
        <div className="segmented">
          <button
            className={!group ? 'selected' : ''}
            onClick={() => {
              setGroup(false);
              setSelected([]);
            }}
          >
            <MessageCircle size={16} />
            Direct message
          </button>
          <button
            className={group ? 'selected' : ''}
            onClick={() => {
              setGroup(true);
              setSelected([]);
            }}
          >
            <Users size={16} />
            Group chat
          </button>
        </div>
      )}
      {group && (
        <label className="group-name">
          GROUP NAME
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Our little circle"
            maxLength={80}
          />
        </label>
      )}
      <div className="search-field">
        <Search size={18} />
        <input
          autoFocus
          placeholder="Find someone by name or username"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      {selected.length > 0 && (
        <div className="selected-people">
          {selected.map((u) => (
            <button
              key={u.id}
              onClick={() => setSelected((old) => old.filter((x) => x.id !== u.id))}
            >
              {u.name.split(' ')[0]} <span>×</span>
            </button>
          ))}
        </div>
      )}
      <div className="people-list">
        {users.map((u) => (
          <button
            className={`person-row ${selected.some((p) => p.id === u.id) ? 'selected' : ''}`}
            key={u.id}
            onClick={() =>
              setSelected((old) =>
                old.some((p) => p.id === u.id)
                  ? old.filter((p) => p.id !== u.id)
                  : group
                    ? [...old, u].slice(0, 15)
                    : [u],
              )
            }
          >
            <Avatar user={u} online={u.online} />
            <span>
              <strong>{u.name}</strong>
              <small>@{u.username}</small>
            </span>
            <span className="person-check">
              {selected.some((p) => p.id === u.id) && <Check size={14} />}
            </span>
          </button>
        ))}
        {users.length === 0 && (
          <div className="small-empty">No people found. Try a different name.</div>
        )}
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <button
        className="primary-button full-width"
        disabled={!selected.length || busy}
        onClick={create}
      >
        {busy ? (
          <LoaderCircle className="spin" size={18} />
        ) : addTo ? (
          'Add participant'
        ) : (
          'Start the conversation'
        )}
        <ArrowRight size={18} />
      </button>
    </Modal>
  );
}
