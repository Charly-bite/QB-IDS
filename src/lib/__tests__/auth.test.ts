import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  MIN_PASSWORD_LENGTH,
  MIN_SECRET_LENGTH,
  SESSION_TTL_SECONDS,
  checkLoginRateLimit,
  clearLoginFailures,
  createSessionToken,
  getClientIp,
  getSigningKey,
  isAuthConfigured,
  isSecureRequest,
  recordLoginFailure,
  resetLoginRateLimitsForTests,
  revokeSessionToken,
  sanitizeNextPath,
  timingSafeStringEqual,
  verifyBearerToken,
  verifyPassword,
  verifySameOrigin,
  verifySessionToken,
} from '../auth';

describe('auth library', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
    process.env.PANEL_AUTH_PASSWORD = 'placeholder-TestPassword!2026';
    process.env.PANEL_AUTH_SECRET = 'test-hmac-secret-value-32chars!!';
    process.env.PANEL_API_TOKEN = 'test-token-valid-at-least-24-chars';
    delete process.env.PANEL_TRUST_PROXY;
    resetLoginRateLimitsForTests();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    resetLoginRateLimitsForTests();
  });

  it('requires both password and high-entropy secret to mark auth configured (fails closed)', () => {
    expect(isAuthConfigured()).toBe(true);
    expect(MIN_PASSWORD_LENGTH).toBe(8);
    expect(MIN_SECRET_LENGTH).toBe(16);

    process.env.PANEL_AUTH_PASSWORD = 'short';
    expect(isAuthConfigured()).toBe(false);
    expect(() => getSigningKey()).toThrow();

    process.env.PANEL_AUTH_PASSWORD = 'placeholder-TestPassword!2026';
    process.env.PANEL_AUTH_SECRET = 'too-short';
    expect(isAuthConfigured()).toBe(false);

    delete process.env.PANEL_AUTH_SECRET;
    expect(isAuthConfigured()).toBe(false);
    expect(() => getSigningKey()).toThrow();

    delete process.env.PANEL_AUTH_PASSWORD;
    expect(isAuthConfigured()).toBe(false);
  });

  it('verifies passwords and bearer tokens in constant time and fails closed', () => {
    expect(verifyPassword('placeholder-TestPassword!2026')).toBe(true);
    expect(verifyPassword('WrongPassword')).toBe(false);
    expect(verifyPassword('')).toBe(false);
    expect(verifyPassword(null)).toBe(false);
    expect(timingSafeStringEqual('abc', 'abc')).toBe(true);
    expect(timingSafeStringEqual('abc', 'abcd')).toBe(false);

    expect(verifyBearerToken('Bearer test-token-valid-at-least-24-chars')).toBe(true);
    expect(verifyBearerToken('bearer test-token-valid-at-least-24-chars')).toBe(true);
    expect(verifyBearerToken('Bearer wrong-token')).toBe(false);
    expect(verifyBearerToken('Basic abc123')).toBe(false);
    expect(verifyBearerToken(null)).toBe(false);

    process.env.PANEL_API_TOKEN = 'test-token';
    expect(verifyBearerToken('Bearer test-token')).toBe(false);

    delete process.env.PANEL_AUTH_SECRET;
    expect(verifyPassword('placeholder-TestPassword!2026')).toBe(false);
  });

  it('creates, validates, revokes, and rotates signed session tokens', () => {
    const now = 1_700_000_000;
    const token = createSessionToken(now);
    expect(verifySessionToken(token, now + 10)).toBe(true);
    expect(verifySessionToken(token, now + SESSION_TTL_SECONDS + 1)).toBe(false);

    const [payload, sig] = token.split('.');
    const tamperedSig = `${sig.slice(0, -1)}${sig.endsWith('a') ? 'b' : 'a'}`;
    expect(verifySessionToken(`${payload}.${tamperedSig}`, now + 10)).toBe(false);
    expect(verifySessionToken('invalid-no-dot', now + 10)).toBe(false);
    expect(verifySessionToken(undefined, now + 10)).toBe(false);

    // Malformed payload
    const badPayload = Buffer.from(
      JSON.stringify({ sub: 'guest', jti: '1234567890abcdef', iat: now, exp: now + 60 }),
    ).toString('base64url');
    expect(verifySessionToken(`${badPayload}.${sig}`, now + 10)).toBe(false);

    // Explicit logout revocation invalidates token immediately
    expect(revokeSessionToken('bogus.token', now + 10)).toBe(false);
    expect(revokeSessionToken(token, now + 10)).toBe(true);
    expect(verifySessionToken(token, now + 10)).toBe(false);

    // Rotating PANEL_AUTH_PASSWORD invalidates other active tokens
    const token2 = createSessionToken(now);
    expect(verifySessionToken(token2, now + 10)).toBe(true);
    process.env.PANEL_AUTH_PASSWORD = 'placeholder-DifferentPassword!9999';
    expect(verifySessionToken(token2, now + 10)).toBe(false);
  });

  it('detects secure requests and sanitizes next redirect paths including control chars', () => {
    expect(isSecureRequest({ url: 'https://panel.local/', headers: new Headers() })).toBe(true);
    expect(isSecureRequest({ nextUrl: { protocol: 'https:' }, headers: new Headers() })).toBe(true);
    expect(isSecureRequest({ url: 'not-a-valid-url', headers: new Headers() })).toBe(false);
    expect(isSecureRequest({ headers: new Headers() })).toBe(false);
    expect(
      isSecureRequest({
        url: 'http://panel.local/',
        headers: new Headers({ 'x-forwarded-proto': 'https, http' }),
      }),
    ).toBe(true);
    expect(isSecureRequest({ url: 'http://localhost:555/', headers: new Headers() })).toBe(false);
    process.env.PANEL_COOKIE_SECURE = 'true';
    expect(isSecureRequest({ url: 'http://localhost:555/', headers: new Headers() })).toBe(true);

    expect(sanitizeNextPath('/network?tab=1')).toBe('/network?tab=1');
    expect(sanitizeNextPath('//evil.com')).toBe('/');
    expect(sanitizeNextPath('/..//evil.com')).toBe('/');
    expect(sanitizeNextPath('/a/..//evil.com')).toBe('/');
    expect(sanitizeNextPath('/\t/evil.com')).toBe('/');
    expect(sanitizeNextPath('/\x00/evil.com')).toBe('/');
    expect(sanitizeNextPath('https://evil.com')).toBe('/');
    expect(sanitizeNextPath('/\\evil')).toBe('/');
    expect(sanitizeNextPath('/foo\r\nSet-Cookie: a=b')).toBe('/');
    expect(sanitizeNextPath(null)).toBe('/');
  });

  it('enforces same-origin CSRF validation for mutating requests', () => {
    expect(verifySameOrigin({ url: 'not-a-url', headers: new Headers() }).ok).toBe(false);
    expect(
      verifySameOrigin({
        url: 'http://localhost:555/api/network/shutdown',
        headers: new Headers({ host: 'localhost:555', origin: 'ftp://localhost:555' }),
      }).ok,
    ).toBe(false);
    expect(
      verifySameOrigin({
        url: 'http://localhost:555/api/network/shutdown',
        headers: new Headers({
          host: 'localhost:555',
          origin: 'http://localhost:555',
          'sec-fetch-site': 'same-origin',
        }),
      }),
    ).toEqual({ ok: true });
    expect(
      verifySameOrigin({
        url: 'http://localhost:555/api/network/shutdown',
        headers: new Headers({
          host: 'localhost:555',
          'sec-fetch-site': 'cross-site',
          origin: 'https://evil.test',
        }),
      }).ok,
    ).toBe(false);
    expect(
      verifySameOrigin({
        url: 'http://localhost:555/api/network/shutdown',
        headers: new Headers({ host: 'localhost:555', origin: 'https://evil.test' }),
      }).ok,
    ).toBe(false);
    expect(
      verifySameOrigin({
        url: 'http://localhost:555/api/network/shutdown',
        headers: new Headers({ host: 'localhost:555', origin: 'null' }),
      }).ok,
    ).toBe(false);
    expect(
      verifySameOrigin({
        url: 'http://localhost:555/api/network/shutdown',
        headers: new Headers({ host: 'localhost:555' }),
      }).ok,
    ).toBe(false);
    expect(
      verifySameOrigin({
        url: 'http://internal:555/api/test',
        headers: new Headers({
          'x-forwarded-host': 'panel.quimicaboss.local',
          origin: 'https://panel.quimicaboss.local',
        }),
      }),
    ).toEqual({ ok: true });
  });

  it('ignores spoofable proxy headers unless trusted and enforces global + overflow throttles without eviction', () => {
    expect(getClientIp(new Headers({ 'x-forwarded-for': '10.0.0.5, 127.0.0.1' }))).toBe('local');
    expect(getClientIp(new Headers({ 'x-real-ip': '10.0.0.9' }))).toBe('local');

    process.env.PANEL_TRUST_PROXY = 'true';
    expect(getClientIp(new Headers({ 'x-forwarded-for': '1.2.3.4, 192.168.2.55' }))).toBe('192.168.2.55');
    expect(getClientIp(new Headers({ 'x-real-ip': '10.0.0.9' }))).toBe('10.0.0.9');
    expect(getClientIp(new Headers())).toBe('local');

    const t0 = 1_700_000_000_000;
    for (let i = 0; i < 10; i++) {
      expect(checkLoginRateLimit('192.168.2.50', t0).allowed).toBe(true);
      recordLoginFailure('192.168.2.50', t0);
    }
    const blocked = checkLoginRateLimit('192.168.2.50', t0 + 1000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);

    // Flooding 1005 distinct keys MUST NOT evict 192.168.2.50's active lockout, and triggers global cap
    for (let i = 0; i < 1005; i++) {
      recordLoginFailure(`10.1.${Math.floor(i / 250)}.${i % 250}`, t0 + 1000);
    }
    expect(checkLoginRateLimit('192.168.2.50', t0 + 2000).allowed).toBe(false);
    expect(checkLoginRateLimit('192.168.2.200', t0 + 2000).allowed).toBe(false);

    // Window expiry resets counters automatically
    expect(checkLoginRateLimit('192.168.2.50', t0 + 20 * 60 * 1000).allowed).toBe(true);

    clearLoginFailures('192.168.2.50');
    expect(checkLoginRateLimit('192.168.2.50', t0 + 20 * 60 * 1000).allowed).toBe(true);
  });
});
