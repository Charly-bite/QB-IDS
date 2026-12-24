'use client';

import { Suspense, useState, type FormEvent } from 'react';
import { useSearchParams } from 'next/navigation';
import { sanitizeNextPath } from '@/lib/safe-redirect';

function LoginForm() {
  const searchParams = useSearchParams();
  const nextPath = sanitizeNextPath(searchParams.get('next'));
  const unconfigured = searchParams.get('error') === 'unconfigured';

  const [password, setPassword] = useState('');
  const [error, setError] = useState(
    unconfigured ? 'PANEL_AUTH_PASSWORD is not configured on the server.' : '',
  );
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting || !password) return;
    setSubmitting(true);
    setError('');
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setError(data.error || 'Authentication failed');
        setSubmitting(false);
        return;
      }
      window.location.assign(nextPath);
    } catch {
      setError('Network error while signing in');
      setSubmitting(false);
    }
  };

  return (
    <main className="dashboard-main" style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '24px' }}>
      <div style={{
        width: '100%',
        maxWidth: '400px',
        background: 'rgba(15, 23, 42, 0.9)',
        border: '1px solid #334155',
        borderRadius: '12px',
        padding: '28px',
        boxShadow: '0 10px 25px rgba(0, 0, 0, 0.35)',
        color: '#f8fafc',
      }}>
        <h1 style={{ fontSize: '20px', fontWeight: 700, marginBottom: '6px' }}>QB Control Panel</h1>
        <p style={{ fontSize: '13px', color: '#94a3b8', marginBottom: '20px' }}>
          Sign in to access network monitoring and host controls.
        </p>

        {error && (
          <div role="alert" style={{
            marginBottom: '16px',
            padding: '10px 12px',
            borderRadius: '8px',
            background: 'rgba(239, 68, 68, 0.14)',
            border: '1px solid rgba(239, 68, 68, 0.4)',
            color: '#fca5a5',
            fontSize: '13px',
          }}>
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '13px', color: '#cbd5e1' }}>
            Admin Password
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              autoFocus
              required
              disabled={submitting}
              style={{
                padding: '10px 12px',
                borderRadius: '8px',
                border: '1px solid #475569',
                background: 'rgba(30, 41, 59, 0.85)',
                color: '#f8fafc',
                fontSize: '14px',
              }}
            />
          </label>
          <button
            type="submit"
            disabled={submitting || !password}
            style={{
              padding: '10px 14px',
              borderRadius: '8px',
              border: 'none',
              background: '#2563eb',
              color: '#ffffff',
              fontWeight: 600,
              fontSize: '14px',
              cursor: submitting ? 'not-allowed' : 'pointer',
              opacity: submitting || !password ? 0.7 : 1,
            }}
          >
            {submitting ? 'Signing in...' : 'Sign In'}
          </button>
        </form>
      </div>
    </main>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div style={{ padding: '24px', color: '#94a3b8' }}>Loading...</div>}>
      <LoginForm />
    </Suspense>
  );
}
