'use client';
import { useState } from 'react';
import {
  Camera,
  Check,
  LoaderCircle,
  LogOut,
  Shield,
  Bell,
  UserRound,
  Volume2,
  Moon,
  Sun,
  Eye,
  CheckCheck,
} from 'lucide-react';
import { api, post } from '@/lib/api';
import type { Attachment, User } from '@/lib/types';
import { Avatar, Modal } from './ui';

export function Settings({
  user,
  onUpdate,
  onClose,
  onLogout,
  dark,
  setDark,
}: {
  user: User;
  onUpdate: (u: User) => void;
  onClose: () => void;
  onLogout: () => void;
  dark: boolean;
  setDark: (v: boolean) => void;
}) {
  const [name, setName] = useState(user.name),
    [username, setUsername] = useState(user.username),
    [bio, setBio] = useState(user.bio);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [saved, setSaved] = useState(false);
  const [tab, setTab] = useState('profile');
  const [blocked, setBlocked] = useState<User[]>([]);
  async function save(values: unknown) {
    setBusy(true);
    setError('');
    try {
      onUpdate(await api<User>('/api/me', { method: 'PATCH', body: JSON.stringify(values) }));
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function avatar(file: File) {
    setBusy(true);
    try {
      const form = new FormData();
      form.append('file', file);
      const upload = await api<Attachment>('/api/attachments', { method: 'POST', body: form });
      await save({ avatar_id: upload.id });
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }
  return (
    <Modal
      title="Make yourself at home"
      subtitle="A few little things, just how you like them."
      onClose={onClose}
    >
      <div className="settings-tabs">
        {[
          { id: 'profile', icon: UserRound, label: 'Profile' },
          { id: 'preferences', icon: Bell, label: 'Preferences' },
          { id: 'privacy', icon: Shield, label: 'Privacy' },
        ].map((t) => (
          <button
            key={t.id}
            className={tab === t.id ? 'selected' : ''}
            onClick={() => {
              setTab(t.id);
              if (t.id === 'privacy')
                void api<User[]>('/api/blocks')
                  .then(setBlocked)
                  .catch((e) => setError(e.message));
            }}
          >
            <t.icon size={16} />
            {t.label}
          </button>
        ))}
      </div>
      {tab === 'profile' && (
        <>
          <div className="profile-avatar">
            <Avatar user={user} size={84} />
            <label className="avatar-upload" title="Change profile picture">
              <Camera size={18} />
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                onChange={(e) => {
                  if (e.target.files?.[0]) void avatar(e.target.files[0]);
                }}
              />
            </label>
            <span>@{user.username}</span>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save({ name, username, bio });
            }}
          >
            <label>
              DISPLAY NAME
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                maxLength={60}
              />
            </label>
            <label>
              USERNAME
              <input
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                required
                pattern="[a-zA-Z0-9_]{3,24}"
                maxLength={24}
              />
            </label>
            <label>
              A LITTLE ABOUT YOU
              <textarea
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                maxLength={160}
                rows={2}
                placeholder="A few words about your world"
              />
            </label>
            <button className="primary-button full-width" disabled={busy}>
              {busy ? (
                <LoaderCircle className="spin" size={18} />
              ) : saved ? (
                <>
                  <Check size={18} />
                  Saved
                </>
              ) : (
                'Save changes'
              )}
            </button>
          </form>
        </>
      )}
      {tab === 'preferences' && (
        <div className="preference-list">
          <Preference
            icon={dark ? Moon : Sun}
            label="Dark mode"
            description="A softer glow after hours"
            value={dark}
            onChange={() => setDark(!dark)}
          />
          <Preference
            icon={Bell}
            label="Message notifications"
            description="A little nudge when someone says hello"
            value={!!user.notifications}
            onChange={() => void save({ notifications: !user.notifications })}
          />
          <Preference
            icon={Volume2}
            label="Notification sounds"
            description="Keep the conversation in earshot"
            value={!!user.sounds}
            onChange={() => void save({ sounds: !user.sounds })}
          />
          <button
            className="secondary-button full-width"
            onClick={async () => {
              if ('Notification' in window) {
                const permission = await Notification.requestPermission();
                setError(
                  permission === 'granted'
                    ? 'Browser notifications enabled.'
                    : permission === 'denied'
                      ? 'Notifications are blocked in your browser settings.'
                      : 'Notification permission was not granted.',
                );
              } else setError('This browser does not support notifications.');
            }}
          >
            Enable browser notifications
          </button>
        </div>
      )}
      {tab === 'privacy' && (
        <>
          <div className="preference-list">
            <Preference
              icon={Eye}
              label="Show active status"
              description="Let your people know when you’re around"
              value={!!user.show_presence}
              onChange={() => void save({ show_presence: !user.show_presence })}
            />
            <Preference
              icon={CheckCheck}
              label="Read receipts"
              description="Let others see when you’ve read a message"
              value={!!user.read_receipts}
              onChange={() => void save({ read_receipts: !user.read_receipts })}
            />
          </div>
          <h4 className="section-label">BLOCKED PEOPLE</h4>
          {!blocked.length && <p className="muted small">No blocked people. A good place to be.</p>}
          {blocked.map((u) => (
            <div className="blocked-row" key={u.id}>
              <Avatar user={u} size={34} />
              <strong>{u.name}</strong>
              <button
                className="text-button"
                onClick={async () => {
                  await api(`/api/blocks/${u.id}`, { method: 'DELETE' });
                  setBlocked((old) => old.filter((x) => x.id !== u.id));
                }}
              >
                Unblock
              </button>
            </div>
          ))}
          <button
            className="secondary-button full-width session-button"
            onClick={async () => {
              await post('/api/auth/logout-all');
              onLogout();
            }}
          >
            Sign out of all devices
          </button>
        </>
      )}
      {error && (
        <p className="form-error" role="status">
          {error}
        </p>
      )}
      <div className="settings-footer">
        <span>Signed in as {user.email}</span>
        <button onClick={onLogout}>
          <LogOut size={16} />
          Sign out
        </button>
      </div>
    </Modal>
  );
}
function Preference({
  icon: Icon,
  label,
  description,
  value,
  onChange,
}: {
  icon: typeof Bell;
  label: string;
  description: string;
  value: boolean;
  onChange: () => void;
}) {
  return (
    <div className="preference">
      <span className="preference-icon">
        <Icon size={19} />
      </span>
      <div>
        <strong>{label}</strong>
        <p>{description}</p>
      </div>
      <button
        role="switch"
        aria-checked={value}
        aria-label={label}
        className={`toggle ${value ? 'on' : ''}`}
        onClick={onChange}
      >
        <i />
      </button>
    </div>
  );
}
