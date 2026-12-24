import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { NextRequest } from 'next/server';
import {
  SESSION_COOKIE_NAME,
  createSessionToken,
  resetLoginRateLimitsForTests,
  verifySessionToken,
} from '@/lib/auth';

describe('Auth API routes (/api/auth/login, /logout, /session)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.resetModules();
    process.env = { ...originalEnv };
    process.env.PANEL_AUTH_PASSWORD = 'placeholder-TestPassword!2026';
    process.env.PANEL_AUTH_SECRET = 'route-test-secret-at-least-16';
    process.env.PANEL_API_TOKEN = 'test-token-valid-at-least-24-chars';
    process.env.PANEL_TRUST_PROXY = 'true';
    resetLoginRateLimitsForTests();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    resetLoginRateLimitsForTests();
  });

  it('POST /api/auth/login returns 503 when auth credentials or secret are unset', async () => {
    delete process.env.PANEL_AUTH_PASSWORD;
    const { POST } = await import('../../api/auth/login/route');
    const req = new Request('http://localhost:555/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'placeholder-anything' }),
    });
    expect((await POST(req)).status).toBe(503);

    process.env.PANEL_AUTH_PASSWORD = 'placeholder-TestPassword!2026';
    delete process.env.PANEL_AUTH_SECRET;
    expect((await POST(req)).status).toBe(503);
  });

  it('POST /api/auth/login returns 400 on invalid JSON or missing password', async () => {
    const { POST } = await import('../../api/auth/login/route');

    const badJson = new Request('http://localhost:555/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{broken',
    });
    expect((await POST(badJson)).status).toBe(400);

    const missingPw = new Request('http://localhost:555/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect((await POST(missingPw)).status).toBe(400);
  });

  it('POST /api/auth/login validates password, sets HttpOnly cookie, and resists X-Forwarded-For spoofing', async () => {
    const { POST } = await import('../../api/auth/login/route');

    const failRes = await POST(
      new Request('http://localhost:555/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '192.168.2.88' },
        body: JSON.stringify({ password: 'placeholder-WrongPassword!123' }),
      }),
    );
    expect(failRes.status).toBe(401);

    const okRes = await POST(
      new Request('http://localhost:555/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '192.168.2.88' },
        body: JSON.stringify({ password: 'placeholder-TestPassword!2026' }),
      }),
    );
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({ authenticated: true });
    const setCookie = okRes.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain(`${SESSION_COOKIE_NAME}=`);
    expect(setCookie.toLowerCase()).toContain('httponly');
    expect(setCookie.toLowerCase()).toContain('samesite=lax');

    // Spoofing random X-Forwarded-For without PANEL_TRUST_PROXY still throttles under local + global cap
    delete process.env.PANEL_TRUST_PROXY;
    for (let i = 0; i < 10; i++) {
      const r = await POST(
        new Request('http://localhost:555/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-forwarded-for': `203.0.113.${i + 1}` },
          body: JSON.stringify({ password: 'placeholder-WrongPassword' }),
        }),
      );
      expect(r.status).toBe(401);
    }
    const throttled = await POST(
      new Request('http://localhost:555/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.250' },
        body: JSON.stringify({ password: 'placeholder-TestPassword!2026' }),
      }),
    );
    expect(throttled.status).toBe(429);
    expect(throttled.headers.get('retry-after')).toBeTruthy();
  });

  it('POST /api/auth/logout clears cookie and revokes server-side session replay immediately', async () => {
    const { POST: logoutPost } = await import('../../api/auth/logout/route');
    const { GET: sessionGet } = await import('../../api/auth/session/route');

    const token = createSessionToken();
    expect(verifySessionToken(token)).toBe(true);

    const logoutRes = await logoutPost(
      new NextRequest('http://localhost:555/api/auth/logout', {
        method: 'POST',
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${token}` },
      }),
    );
    expect(logoutRes.status).toBe(200);
    expect(await logoutRes.json()).toEqual({ authenticated: false });
    expect(logoutRes.headers.get('set-cookie') ?? '').toContain('Max-Age=0');

    // Replaying the captured token after logout must fail
    expect(verifySessionToken(token)).toBe(false);
    const replaySession = await sessionGet(
      new NextRequest('http://localhost:555/api/auth/session', {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${token}` },
      }),
    );
    expect(await replaySession.json()).toEqual({ authenticated: false, configured: true });

    const freshToken = createSessionToken();
    const authSession = await sessionGet(
      new NextRequest('http://localhost:555/api/auth/session', {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${freshToken}` },
      }),
    );
    expect(await authSession.json()).toEqual({ authenticated: true, configured: true });

    const bearerSession = await sessionGet(
      new NextRequest('http://localhost:555/api/auth/session', {
        headers: { Authorization: 'Bearer test-token-valid-at-least-24-chars' },
      }),
    );
    expect(await bearerSession.json()).toEqual({ authenticated: true, configured: true });
  });
});
