'use client';
import { useCallback, useEffect, useState } from 'react';
import { api, post } from '@/lib/api';
import type { User } from '@/lib/types';
import { Auth } from '@/components/auth';
import { Messenger } from '@/components/messenger';
import { Brand } from '@/components/ui';
export default function Home() {
  const [user, setUser] = useState<User | null>(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState('');
  const signedOut = useCallback(() => {
    setUser(null);
  }, []);
  const logout = useCallback(() => {
    void post('/api/auth/logout').finally(() => setUser(null));
  }, []);
  useEffect(() => {
    void api<User>('/api/me')
      .then(setUser)
      .catch((err) => {
        if (err.status !== 401)
          setError(
            'The conversation is taking a moment to connect. Please try again shortly.',
          );
      })
      .finally(() => setLoading(false));
  }, []);
  if (loading)
    return (
      <div className="boot-screen">
        <Brand />
        <div className="boot-line" />
        <p>Making a little space for your people…</p>
      </div>
    );
  return (
    <>
      {user ? (
        <Messenger user={user} onUpdate={setUser} onSessionLost={signedOut} onLogout={logout} />
      ) : (
        <Auth
          onLogin={(u) => {
            setError('');
            setUser(u);
          }}
        />
      )}
      {error && !user && (
        <div className="connection-toast" role="alert">
          {error}
          <button onClick={() => window.location.reload()}>Retry</button>
          <button aria-label="Dismiss" onClick={() => setError('')}>
            ×
          </button>
        </div>
      )}
    </>
  );
}
