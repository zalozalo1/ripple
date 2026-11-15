'use client';
import { useState, useEffect, FormEvent } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  Eye,
  EyeOff,
  LoaderCircle,
  Check,
  MessageCircle,
} from 'lucide-react';
import { post } from '@/lib/api';
import type { User } from '@/lib/types';
import { Avatar, Brand, EmptyArt, Modal } from './ui';

type Verification = {
  verification_required: true;
  verification_token: string;
  email: string;
  expires_at: number;
  resend_at: number;
  delivery_sent: boolean;
};
type AuthResult = User & { recovery_key?: string };
const pendingKey = 'ripple-verification';

export function Auth({ onLogin }: { onLogin: (user: User) => void }) {
  const [mode, setMode] = useState<'login' | 'register' | 'verify' | 'recover' | 'reset' | 'key'>(
    'login',
  );
  const [pending, setPending] = useState<Verification | null>(null);
  const [code, setCode] = useState('');
  const [clock, setClock] = useState(0);
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [savedKey, setSavedKey] = useState('');
  const [registeredUser, setRegisteredUser] = useState<User | null>(null);
  useEffect(() => {
    const token = new URLSearchParams(window.location.search).get('reset');
    if (token) {
      setResetToken(token);
      setMode('reset');
    } else {
      try {
        const saved = JSON.parse(sessionStorage.getItem(pendingKey) || 'null');
        if (saved?.verification_token && saved.expires_at > Date.now() - 3600_000) {
          setPending(saved);
          setMode('verify');
        }
      } catch {
        sessionStorage.removeItem(pendingKey);
      }
    }
  }, []);
  useEffect(() => {
    if (mode !== 'verify') return;
    setClock(Date.now());
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [mode]);
  function remember(result: Verification) {
    setPending(result);
    sessionStorage.setItem(pendingKey, JSON.stringify(result));
    setCode('');
    setMode('verify');
    setNotice('');
    if (!result.delivery_sent)
      setError('We couldn’t send the code yet. Please try resending shortly.');
  }
  function finish(result: AuthResult) {
    sessionStorage.removeItem(pendingKey);
    setPending(null);
    if (result.recovery_key) {
      setSavedKey(result.recovery_key);
      setRegisteredUser(result);
    } else onLogin(result);
  }
  async function resend() {
    if (!pending) return;
    setBusy(true);
    setError('');
    try {
      const result = await post<Verification>('/api/auth/resend-verification', {
        verification_token: pending.verification_token,
      });
      remember(result);
      if (result.delivery_sent)
        setNotice('A fresh code is on its way. Only the newest code works.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Please try again');
    } finally {
      setBusy(false);
    }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    const data = Object.fromEntries(new FormData(event.currentTarget));
    try {
      if (mode === 'verify' && pending) {
        finish(
          await post<AuthResult>('/api/auth/verify-email', {
            verification_token: pending.verification_token,
            code,
          }),
        );
      } else if (mode === 'recover') {
        const result = await post<{ message: string }>('/api/auth/recover', { email: data.login });
        setNotice(result.message);
      } else if (mode === 'key') {
        const result = await post<{ recovery_key: string }>('/api/auth/recover-key', {
          email: data.login,
          recovery_key: data.recovery_key,
          password: data.password,
        });
        setSavedKey(result.recovery_key);
        setMode('login');
        setNotice('Password updated. Save your replacement recovery key, then sign in.');
      } else if (mode === 'reset') {
        await post('/api/auth/reset', { token: resetToken, password: data.password });
        setMode('login');
        setNotice('Password updated. Sign in with your new password.');
        window.history.replaceState({}, '', '/');
      } else {
        const result = await post<AuthResult | Verification>(
          `/api/auth/${mode}`,
          mode === 'login'
            ? { login: data.login, password: data.password }
            : {
                email: data.login,
                name: data.name,
                username: data.username,
                password: data.password,
              },
        );
        if ('verification_required' in result) remember(result);
        else finish(result);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Please try again');
    } finally {
      setBusy(false);
    }
  }
  async function demo() {
    setBusy(true);
    setError('');
    try {
      onLogin(
        await post<User>('/api/auth/login', { login: 'alex', password: 'Ripple-demo-2026!' }),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Start the local demo using npm run dev');
    } finally {
      setBusy(false);
    }
  }
  const local = (process.env.NEXT_PUBLIC_API_URL ?? 'http://127.0.0.1:8000').includes('127.0.0.1');
  const seconds = pending ? Math.max(0, Math.ceil((pending.resend_at - clock) / 1000)) : 0;
  return (
    <main className="auth-page">
      <section className="auth-story">
        <Brand />
        <div className="story-content">
          <span className="eyebrow">
            <i /> A LITTLE MORE CONNECTED
          </span>
          <h1>
            Your people.
            <br />A little <em>closer.</em>
          </h1>
          <p>
            The big news. The small moments.
            <br />A space for all the things that bring you together.
          </p>
          <EmptyArt />
        </div>
        <div className="story-footer">
          <div className="avatar-stack">
            {[
              { name: 'Alex Morgan', color: '#7e9685' },
              { name: 'Jamie Chen', color: '#c79477' },
              { name: 'Sofia Rivera', color: '#a196bf' },
            ].map((u) => (
              <Avatar key={u.name} user={u} size={34} />
            ))}
          </div>
          <span>Good conversations start here.</span>
          <ArrowUpRight size={20} />
        </div>
      </section>
      <section className="auth-form-side">
        <div className="auth-top">
          A place to belong <span>✳</span>
        </div>
        <div className="auth-card">
          <div className="auth-symbol">
            <MessageCircle size={25} />
          </div>
          <h2>
            {mode === 'login'
              ? 'Welcome back.'
              : mode === 'register'
                ? 'Find your people.'
                : mode === 'verify'
                  ? 'Check your inbox.'
                  : mode === 'recover'
                    ? 'Let’s get you back in.'
                    : 'A fresh start.'}
          </h2>
          <p>
            {mode === 'login'
              ? 'Pick up where the conversation left off.'
              : mode === 'register'
                ? 'Make room for a little more connection.'
                : mode === 'verify'
                  ? `Enter the six-digit code sent to ${pending?.email}. It expires in 10 minutes.`
                  : mode === 'recover'
                    ? 'Enter your account email for recovery instructions.'
                    : 'Choose a strong new password for your account.'}
          </p>
          <form onSubmit={submit}>
            {mode === 'verify' && (
              <label>
                VERIFICATION CODE
                <input
                  className="verification-input"
                  name="code"
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  placeholder="000000"
                  required
                  pattern="[0-9]{6}"
                  maxLength={6}
                  autoFocus
                />
              </label>
            )}
            {mode === 'register' && (
              <div className="form-pair">
                <label>
                  YOUR NAME
                  <input
                    name="name"
                    autoComplete="name"
                    placeholder="Alex Morgan"
                    required
                    maxLength={60}
                  />
                </label>
                <label>
                  USERNAME
                  <input
                    name="username"
                    autoComplete="username"
                    placeholder="alexmorgan"
                    pattern="[a-zA-Z0-9_]{3,24}"
                    required
                    minLength={3}
                    maxLength={24}
                  />
                </label>
              </div>
            )}
            {mode !== 'reset' && mode !== 'verify' && (
              <label>
                {mode === 'login' ? 'EMAIL OR USERNAME' : 'EMAIL ADDRESS'}
                <input
                  name="login"
                  type={mode === 'login' ? 'text' : 'email'}
                  autoComplete="username"
                  placeholder={mode === 'login' ? 'you@example.com or username' : 'you@example.com'}
                  required
                  maxLength={254}
                />
              </label>
            )}
            {mode === 'key' && (
              <label>
                YOUR RECOVERY KEY
                <input
                  name="recovery_key"
                  autoComplete="off"
                  required
                  placeholder="The key you saved when you joined"
                  minLength={20}
                  maxLength={128}
                />
              </label>
            )}
            {mode !== 'recover' && mode !== 'verify' && (
              <label>
                PASSWORD
                <div className="password-field">
                  <input
                    name="password"
                    type={show ? 'text' : 'password'}
                    autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                    placeholder={mode === 'login' ? 'Your password' : 'At least 10 characters'}
                    required
                    minLength={mode === 'login' ? 1 : 10}
                    maxLength={128}
                  />
                  <button
                    type="button"
                    aria-label={show ? 'Hide password' : 'Show password'}
                    onClick={() => setShow(!show)}
                  >
                    {show ? <EyeOff size={18} /> : <Eye size={18} />}
                  </button>
                </div>
              </label>
            )}
            {mode === 'login' && (
              <button
                type="button"
                className="text-button forgot"
                onClick={() => {
                  setMode('key');
                  setError('');
                }}
              >
                Forgot password?
              </button>
            )}
            {error && (
              <div className="form-error" role="alert">
                {error}
              </div>
            )}
            {notice && (
              <div className="form-notice" role="status">
                <Check size={18} />
                {notice}
              </div>
            )}
            <button className="primary-button auth-submit" disabled={busy}>
              {busy ? (
                <LoaderCircle className="spin" size={20} />
              ) : mode === 'login' ? (
                'Let’s talk'
              ) : mode === 'register' ? (
                'Create your account'
              ) : mode === 'verify' ? (
                'Verify email'
              ) : mode === 'recover' ? (
                'Send recovery instructions'
              ) : (
                'Update password'
              )}
              {!busy && <ArrowRight size={19} />}
            </button>
          </form>
          {mode === 'verify' && (
            <div className="verification-help">
              <p>Check your spam folder, too. Keep this page open while you check your email.</p>
              <button className="text-button" disabled={busy || seconds > 0} onClick={resend}>
                {seconds > 0 ? `Resend code in ${seconds}s` : 'Resend code'}
              </button>
              <button
                className="text-button"
                disabled={busy}
                onClick={() => {
                  sessionStorage.removeItem(pendingKey);
                  setPending(null);
                  setMode('register');
                  setError('');
                  setNotice('');
                }}
              >
                Use another email
              </button>
            </div>
          )}
          {(mode === 'key' || mode === 'recover') && (
            <p className="recovery-alternative">
              <button
                className="text-button"
                onClick={() => {
                  setMode(mode === 'key' ? 'recover' : 'key');
                  setError('');
                  setNotice('');
                }}
              >
                {mode === 'key'
                  ? 'Use an email recovery link instead'
                  : 'Use my saved recovery key'}
              </button>
            </p>
          )}
          {mode === 'login' && local && (
            <>
              <div className="form-divider">
                <span />
                JUST LOOKING AROUND?
                <span />
              </div>
              <button type="button" className="demo-button" onClick={demo} disabled={busy}>
                Explore the local demo <ArrowUpRight size={17} />
              </button>
            </>
          )}
          <p className="auth-switch">
            {mode === 'login'
              ? 'New around here?'
              : mode === 'register'
                ? 'Already part of the conversation?'
                : mode === 'verify'
                  ? 'Already verified?'
                  : 'Remember your password?'}{' '}
            <button
              type="button"
              className="text-button"
              onClick={() => {
                sessionStorage.removeItem(pendingKey);
                setPending(null);
                setMode(mode === 'login' ? 'register' : 'login');
                setError('');
                setNotice('');
              }}
            >
              {mode === 'login' ? 'Make yourself at home' : 'Sign in'} <ArrowRight size={13} />
            </button>
          </p>
        </div>
        <div className="auth-bottom">
          <span className="tiny-lock">◈</span> Your conversations, thoughtfully kept private.
        </div>
      </section>
      {savedKey && (
        <Modal
          title="A little key. Keep it safe."
          subtitle="This is your account recovery key. It is shown only once."
          dismissible={false}
          onClose={() => {}}
        >
          <p className="confirm-copy">
            Save this in your password manager. You can use it with your email to reset a forgotten
            password. Anyone with this key can recover your account.
          </p>
          <code className="recovery-code">{savedKey}</code>
          <button
            className="secondary-button full-width"
            onClick={() => {
              const blob = new Blob(
                [
                  `Ripple account recovery key\n\n${savedKey}\n\nStore this privately. Anyone with this key and your email can reset your password.\n`,
                ],
                { type: 'text/plain' },
              );
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = 'ripple-recovery-key.txt';
              a.click();
              URL.revokeObjectURL(url);
            }}
          >
            Download recovery key
          </button>
          <button
            className="primary-button full-width"
            style={{ marginTop: 12 }}
            onClick={() => {
              setSavedKey('');
              if (registeredUser) {
                onLogin(registeredUser);
                setRegisteredUser(null);
              }
            }}
          >
            I’ve saved my key <ArrowRight size={17} />
          </button>
        </Modal>
      )}
    </main>
  );
}
