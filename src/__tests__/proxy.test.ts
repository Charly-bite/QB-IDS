import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import { proxy } from '../proxy';
import {
  SESSION_COOKIE_NAME,
  createSessionToken,
  resetLoginRateLimitsForTests,
  revokeSessionToken,
} from '@/lib/auth';

describe('Next.js 16 auth & CSRF proxy', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
    process.env.PANEL_AUTH_PASSWORD = 'placeholder-TestPassword!2026';
    process.env.PANEL_AUTH_SECRET = 'proxy-test-secret-at-least-16';
    process.env.PANEL_API_TOKEN = 'test-token-valid-at-least-24-chars';
    resetLoginRateLimitsForTests();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    resetLoginRateLimitsForTests();
  });

  it('blocks unauthenticated API requests across privileged and SSRF endpoints with 401', async () => {
    const getEndpoints = ['/api/health?target=192.168.2.10', '/api/network/devices', '/api/librenms'];
    for (const path of getEndpoints) {
      const res = proxy(new NextRequest(`http://localhost:555${path}`));
      expect(res.status, path).toBe(401);
    }

    const postEndpoints = [
      '/api/network/shutdown',
      '/api/network/alerts',
      '/api/network/wmi',
      '/api/netbox/sync',
    ];
    for (const path of postEndpoints) {
      const res = proxy(
        new NextRequest(`http://localhost:555${path}`, {
          method: 'POST',
          headers: {
            host: 'localhost:555',
            origin: 'http://localhost:555',
          },
        }),
      );
      expect(res.status, path).toBe(401);
    }
  });

  it('redirects unauthenticated browser page requests to /login with safe relative next path', () => {
    const res = proxy(new NextRequest('http://localhost:555/?tab=network'));
    expect(res.status).toBe(307);
    const location = new URL(res.headers.get('location')!);
    expect(location.pathname).toBe('/login');
    expect(location.searchParams.get('next')).toBe('/?tab=network');
  });

  it('fails closed with 503 on API and redirects UI when PANEL_AUTH_PASSWORD is missing', () => {
    delete process.env.PANEL_AUTH_PASSWORD;

    const apiRes = proxy(new NextRequest('http://localhost:555/api/network/devices'));
    expect(apiRes.status).toBe(503);

    const uiRes = proxy(new NextRequest('http://localhost:555/'));
    expect(uiRes.status).toBe(307);
    expect(new URL(uiRes.headers.get('location')!).search).toBe('?error=unconfigured');
  });

  it('blocks cross-site POST requests even with a valid session cookie (CSRF/Origin defense)', () => {
    const token = createSessionToken();

    const evilOriginRes = proxy(
      new NextRequest('http://localhost:555/api/netbox/sync', {
        method: 'POST',
        headers: {
          host: 'localhost:555',
          origin: 'https://evil.test',
          cookie: `${SESSION_COOKIE_NAME}=${token}`,
        },
      }),
    );
    expect(evilOriginRes.status).toBe(403);

    const crossSiteFetchRes = proxy(
      new NextRequest('http://localhost:555/api/network/shutdown', {
        method: 'POST',
        headers: {
          host: 'localhost:555',
          'sec-fetch-site': 'cross-site',
          origin: 'http://localhost:555',
          cookie: `${SESSION_COOKIE_NAME}=${token}`,
        },
      }),
    );
    expect(crossSiteFetchRes.status).toBe(403);

    const crossSiteGetRes = proxy(
      new NextRequest('http://localhost:555/api/librenms?action=overview-enriched', {
        method: 'GET',
        headers: {
          host: 'localhost:555',
          'sec-fetch-site': 'cross-site',
          cookie: `${SESSION_COOKIE_NAME}=${token}`,
        },
      }),
    );
    expect(crossSiteGetRes.status).toBe(403);

    const sameSiteHeadRes = proxy(
      new NextRequest('http://localhost:555/api/librenms?action=overview-enriched', {
        method: 'HEAD',
        headers: {
          host: 'localhost:555',
          'sec-fetch-site': 'same-site',
          cookie: `${SESSION_COOKIE_NAME}=${token}`,
        },
      }),
    );
    expect(sameSiteHeadRes.status).toBe(403);

    for (let i = 0; i < 10; i++) {
      const badBearer = proxy(
        new NextRequest('http://localhost:555/api/network/devices', {
          headers: { authorization: `Bearer wrong-token-guess-${i}-abcdefghij` },
        }),
      );
      expect(badBearer.status).toBe(401);
    }
    const throttledBearer = proxy(
      new NextRequest('http://localhost:555/api/network/devices', {
        headers: { authorization: 'Bearer test-token-valid-at-least-24-chars' },
      }),
    );
    expect(throttledBearer.status).toBe(429);
    expect(throttledBearer.headers.get('retry-after')).toBeTruthy();
  });

  it('allows authenticated session cookies on same-origin and valid Authorization Bearer tokens', () => {
    const token = createSessionToken();

    const cookieGet = proxy(
      new NextRequest('http://localhost:555/api/network/devices', {
        headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` },
      }),
    );
    expect(cookieGet.status).toBe(200);

    const cookiePost = proxy(
      new NextRequest('http://localhost:555/api/network/shutdown', {
        method: 'POST',
        headers: {
          host: 'localhost:555',
          origin: 'http://localhost:555',
          cookie: `${SESSION_COOKIE_NAME}=${token}`,
        },
      }),
    );
    expect(cookiePost.status).toBe(200);

    const bearerPost = proxy(
      new NextRequest('http://localhost:555/api/network/wmi', {
        method: 'POST',
        headers: {
          authorization: 'Bearer test-token-valid-at-least-24-chars',
        },
      }),
    );
    expect(bearerPost.status).toBe(200);
  });

  it('rejects forged or revoked cookies and redirects already-signed-in users away from /login', () => {
    const badCookieRes = proxy(
      new NextRequest('http://localhost:555/api/network/devices', {
        headers: { cookie: `${SESSION_COOKIE_NAME}=forged.signature` },
      }),
    );
    expect(badCookieRes.status).toBe(401);

    const token = createSessionToken();
    const loginRedirect = proxy(
      new NextRequest('http://localhost:555/login', {
        headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` },
      }),
    );
    expect(loginRedirect.status).toBe(307);
    expect(new URL(loginRedirect.headers.get('location')!).pathname).toBe('/');

    revokeSessionToken(token);
    const afterLogout = proxy(
      new NextRequest('http://localhost:555/api/network/shutdown', {
        method: 'POST',
        headers: {
          host: 'localhost:555',
          origin: 'http://localhost:555',
          cookie: `${SESSION_COOKIE_NAME}=${token}`,
        },
      }),
    );
    expect(afterLogout.status).toBe(401);
  });
});
