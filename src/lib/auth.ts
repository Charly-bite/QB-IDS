import crypto from 'node:crypto';
import { sanitizeNextPath } from './safe-redirect';

export { sanitizeNextPath };

export const SESSION_COOKIE_NAME = 'panel_session';
export const SESSION_TTL_SECONDS = 12 * 60 * 60;
export const MIN_PASSWORD_LENGTH = 8;
export const MIN_SECRET_LENGTH = 16;
export const MIN_API_TOKEN_LENGTH = 24;
export const MAX_LOGIN_ATTEMPTS = 10;
export const MAX_GLOBAL_LOGIN_ATTEMPTS = 25;
export const LOGIN_WINDOW_MS = 15 * 60 * 1000;
export const MAX_TRACKED_IPS = 1000;
export const MAX_REVOKED_TOKENS = 10000;

const GLOBAL_LOGIN_KEY = '__global__';
const OVERFLOW_LOGIN_KEY = '__overflow__';

interface LoginRateRecord {
  count: number;
  resetAt: number;
}

interface AuthRuntimeStores {
  loginAttempts: Map<string, LoginRateRecord>;
  bearerAttempts: Map<string, LoginRateRecord>;
  revokedTokens: Map<string, number>;
}

const globalForAuth = globalThis as unknown as {
  __panelAuthStores?: AuthRuntimeStores;
};

function getStores(): AuthRuntimeStores {
  if (!globalForAuth.__panelAuthStores) {
    globalForAuth.__panelAuthStores = {
      loginAttempts: new Map<string, LoginRateRecord>(),
      bearerAttempts: new Map<string, LoginRateRecord>(),
      revokedTokens: new Map<string, number>(),
    };
  }
  if (!globalForAuth.__panelAuthStores.bearerAttempts) {
    globalForAuth.__panelAuthStores.bearerAttempts = new Map<string, LoginRateRecord>();
  }
  return globalForAuth.__panelAuthStores;
}

/**
 * Returns true when both an admin password and an explicit high-entropy HMAC secret are configured.
 */
export function isAuthConfigured(): boolean {
  const password = (process.env.PANEL_AUTH_PASSWORD ?? '').trim();
  const secret = (process.env.PANEL_AUTH_SECRET ?? '').trim();
  return password.length >= MIN_PASSWORD_LENGTH && secret.length >= MIN_SECRET_LENGTH;
}

/**
 * Constant-time string comparison via fixed-length SHA-256 digests (avoids length leaks).
 */
export function timingSafeStringEqual(a: string, b: string): boolean {
  const digestA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const digestB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

/**
 * Derives the HMAC signing key from PANEL_AUTH_SECRET and PANEL_AUTH_PASSWORD without fallbacks.
 */
export function getSigningKey(): Buffer {
  if (!isAuthConfigured()) {
    throw new Error('PANEL_AUTH_PASSWORD and PANEL_AUTH_SECRET must be configured');
  }
  return crypto
    .createHmac('sha256', process.env.PANEL_AUTH_SECRET!.trim())
    .update(process.env.PANEL_AUTH_PASSWORD!, 'utf8')
    .digest();
}

/**
 * Verifies an interactive login password candidate against PANEL_AUTH_PASSWORD.
 */
export function verifyPassword(candidate: unknown): boolean {
  if (!isAuthConfigured() || typeof candidate !== 'string' || candidate.length === 0) {
    return false;
  }
  return timingSafeStringEqual(candidate, process.env.PANEL_AUTH_PASSWORD!);
}

/**
 * Verifies an optional static Authorization: Bearer token against PANEL_API_TOKEN.
 */
export function verifyBearerToken(authHeader: string | null | undefined): boolean {
  const configuredToken = (process.env.PANEL_API_TOKEN ?? '').trim();
  if (configuredToken.length < MIN_API_TOKEN_LENGTH || typeof authHeader !== 'string') {
    return false;
  }
  const match = authHeader.trim().match(/^Bearer\s+(\S+)$/i);
  if (!match) {
    return false;
  }
  return timingSafeStringEqual(match[1], configuredToken);
}

/**
 * Creates a signed session token with a unique jti valid for SESSION_TTL_SECONDS.
 */
export function createSessionToken(nowSec = Math.floor(Date.now() / 1000)): string {
  const payload = Buffer.from(
    JSON.stringify({
      sub: 'admin',
      jti: crypto.randomUUID(),
      iat: nowSec,
      exp: nowSec + SESSION_TTL_SECONDS,
    }),
    'utf8',
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', getSigningKey()).update(payload, 'utf8').digest('base64url');
  return `${payload}.${sig}`;
}

interface ParsedSessionClaims {
  jti: string;
  iat: number;
  exp: number;
}

function parseVerifiedToken(
  token: string | undefined | null,
  nowSec: number,
): ParsedSessionClaims | null {
  if (!isAuthConfigured() || typeof token !== 'string') {
    return null;
  }
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return null;
  }
  const [payloadB64, sigB64] = parts;
  let expectedSig: string;
  try {
    expectedSig = crypto
      .createHmac('sha256', getSigningKey())
      .update(payloadB64, 'utf8')
      .digest('base64url');
  } catch {
    return null;
  }
  if (!timingSafeStringEqual(sigB64, expectedSig)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      sub?: unknown;
      jti?: unknown;
      iat?: unknown;
      exp?: unknown;
    };
    if (!parsed || typeof parsed !== 'object') {
      return null;
    }
    if (parsed.sub !== 'admin') {
      return null;
    }
    if (typeof parsed.jti !== 'string' || parsed.jti.length < 16) {
      return null;
    }
    if (
      typeof parsed.iat !== 'number' ||
      typeof parsed.exp !== 'number' ||
      !Number.isFinite(parsed.iat) ||
      !Number.isFinite(parsed.exp)
    ) {
      return null;
    }
    if (parsed.exp <= nowSec) {
      return null;
    }
    if (parsed.iat > nowSec + 60) {
      return null;
    }
    if (parsed.exp - parsed.iat > SESSION_TTL_SECONDS + 60) {
      return null;
    }
    return { jti: parsed.jti, iat: parsed.iat, exp: parsed.exp };
  } catch {
    return null;
  }
}

function pruneRevokedTokens(nowSec: number): void {
  const { revokedTokens } = getStores();
  for (const [jti, exp] of revokedTokens.entries()) {
    if (exp <= nowSec) {
      revokedTokens.delete(jti);
    }
  }
  if (revokedTokens.size >= MAX_REVOKED_TOKENS) {
    const oldestKey = revokedTokens.keys().next().value;
    if (oldestKey !== undefined) {
      revokedTokens.delete(oldestKey);
    }
  }
}

/**
 * Marks a valid session token as revoked until expiration so logged-out cookies cannot replay.
 */
export function revokeSessionToken(
  token: string | undefined | null,
  nowSec = Math.floor(Date.now() / 1000),
): boolean {
  const claims = parseVerifiedToken(token, nowSec);
  if (!claims) {
    return false;
  }
  pruneRevokedTokens(nowSec);
  getStores().revokedTokens.set(claims.jti, claims.exp);
  return true;
}

/**
 * Validates signature, structure, expiration bounds, and revocation status on a session cookie.
 */
export function verifySessionToken(
  token: string | undefined | null,
  nowSec = Math.floor(Date.now() / 1000),
): boolean {
  const claims = parseVerifiedToken(token, nowSec);
  if (!claims) {
    return false;
  }
  const { revokedTokens } = getStores();
  const revokedExp = revokedTokens.get(claims.jti);
  if (revokedExp !== undefined) {
    if (revokedExp > nowSec) {
      return false;
    }
    revokedTokens.delete(claims.jti);
  }
  return true;
}

/**
 * Determines whether the incoming request arrived over HTTPS so Secure cookie flags match transport.
 */
export function isSecureRequest(request: {
  nextUrl?: { protocol?: string };
  url?: string;
  headers: Headers;
}): boolean {
  if ((process.env.PANEL_COOKIE_SECURE ?? '').toLowerCase() === 'true') {
    return true;
  }
  const forwardedProto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  if (forwardedProto === 'https') {
    return true;
  }
  if (request.nextUrl?.protocol === 'https:') {
    return true;
  }
  if (request.url) {
    try {
      return new URL(request.url).protocol === 'https:';
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Enforces same-origin checks on browser-initiated mutating requests to mitigate CSRF.
 */
export function verifySameOrigin(request: {
  url: string;
  headers: Headers;
}): { ok: boolean; reason?: string } {
  const secFetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase();
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    return { ok: false, reason: 'Cross-site request blocked' };
  }

  let expectedHost = '';
  const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
  const hostHeader = request.headers.get('host')?.trim();
  if (forwardedHost) {
    expectedHost = forwardedHost.toLowerCase();
  } else if (hostHeader) {
    expectedHost = hostHeader.toLowerCase();
  } else {
    try {
      expectedHost = new URL(request.url).host.toLowerCase();
    } catch {
      return { ok: false, reason: 'Unable to determine request host' };
    }
  }

  const originHeader = request.headers.get('origin')?.trim();
  let originMatched = false;
  if (originHeader !== undefined) {
    try {
      const parsedOrigin = new URL(originHeader);
      if (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') {
        return { ok: false, reason: 'Invalid request origin' };
      }
      if (parsedOrigin.host.toLowerCase() !== expectedHost) {
        return { ok: false, reason: 'Invalid request origin' };
      }
      originMatched = true;
    } catch {
      return { ok: false, reason: 'Invalid request origin' };
    }
  }

  if (!originMatched && secFetchSite !== 'same-origin') {
    return { ok: false, reason: 'Missing origin header' };
  }

  return { ok: true };
}

/**
 * Rejects cross-site browser navigations/fetches on cookie-authenticated GET /api/* routes.
 */
export function verifyApiGetOrigin(request: {
  url: string;
  headers: Headers;
}): { ok: boolean; reason?: string } {
  const secFetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase();
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    return { ok: false, reason: 'Cross-site API GET blocked' };
  }

  let expectedHost = '';
  const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
  const hostHeader = request.headers.get('host')?.trim();
  if (forwardedHost) {
    expectedHost = forwardedHost.toLowerCase();
  } else if (hostHeader) {
    expectedHost = hostHeader.toLowerCase();
  } else {
    try {
      expectedHost = new URL(request.url).host.toLowerCase();
    } catch {
      return { ok: false, reason: 'Unable to determine request host' };
    }
  }

  const originHeader = request.headers.get('origin')?.trim();
  if (originHeader) {
    try {
      const parsedOrigin = new URL(originHeader);
      if (parsedOrigin.host.toLowerCase() !== expectedHost) {
        return { ok: false, reason: 'Cross-origin API GET blocked' };
      }
    } catch {
      return { ok: false, reason: 'Invalid request origin' };
    }
  }

  const refererHeader = request.headers.get('referer')?.trim();
  if (refererHeader) {
    try {
      const parsedReferer = new URL(refererHeader);
      if (parsedReferer.host.toLowerCase() !== expectedHost) {
        return { ok: false, reason: 'Cross-site referer blocked' };
      }
    } catch {
      return { ok: false, reason: 'Invalid referer header' };
    }
  }

  return { ok: true };
}

/**
 * Extracts client IP for throttling; ignores spoofable forwarding headers unless PANEL_TRUST_PROXY=true.
 */
export function getClientIp(headers: Headers): string {
  if ((process.env.PANEL_TRUST_PROXY ?? '').toLowerCase() === 'true') {
    const xff = headers.get('x-forwarded-for');
    if (xff) {
      const parts = xff.split(',').map((s) => s.trim()).filter(Boolean);
      const proxyHop = parts[parts.length - 1];
      if (proxyHop) {
        return proxyHop;
      }
    }
    const realIp = headers.get('x-real-ip')?.trim();
    if (realIp) {
      return realIp;
    }
  }
  return 'local';
}

function resolveStoreBucketKey(store: Map<string, LoginRateRecord>, ip: string): string {
  if (ip === GLOBAL_LOGIN_KEY) {
    return OVERFLOW_LOGIN_KEY;
  }
  if (!store.has(ip) && store.size >= MAX_TRACKED_IPS) {
    return OVERFLOW_LOGIN_KEY;
  }
  return ip;
}

function pruneExpiredAttempts(store: Map<string, LoginRateRecord>, nowMs: number): void {
  for (const [ip, record] of store.entries()) {
    if (record.resetAt <= nowMs) {
      store.delete(ip);
    }
  }
}

function incrementStoreBucket(store: Map<string, LoginRateRecord>, key: string, nowMs: number): void {
  const existing = store.get(key);
  if (!existing || existing.resetAt <= nowMs) {
    store.set(key, { count: 1, resetAt: nowMs + LOGIN_WINDOW_MS });
    return;
  }
  existing.count += 1;
}

function checkStoreRateLimit(
  store: Map<string, LoginRateRecord>,
  ip: string,
  nowMs: number,
): { allowed: boolean; retryAfterSeconds?: number } {
  const bucketKey = store.has(ip)
    ? ip
    : store.size >= MAX_TRACKED_IPS
      ? OVERFLOW_LOGIN_KEY
      : ip;

  const checks: Array<[string, number]> = [
    [GLOBAL_LOGIN_KEY, MAX_GLOBAL_LOGIN_ATTEMPTS],
    [bucketKey, MAX_LOGIN_ATTEMPTS],
  ];

  for (const [key, maxAttempts] of checks) {
    const existing = store.get(key);
    if (!existing) continue;
    if (existing.resetAt <= nowMs) {
      store.delete(key);
      continue;
    }
    if (existing.count >= maxAttempts) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - nowMs) / 1000)),
      };
    }
  }
  return { allowed: true };
}

function recordStoreFailure(store: Map<string, LoginRateRecord>, ip: string, nowMs: number): void {
  pruneExpiredAttempts(store, nowMs);
  incrementStoreBucket(store, GLOBAL_LOGIN_KEY, nowMs);
  incrementStoreBucket(store, resolveStoreBucketKey(store, ip), nowMs);
}

function clearStoreFailures(store: Map<string, LoginRateRecord>, ip: string): void {
  store.delete(ip);
  store.delete(GLOBAL_LOGIN_KEY);
}

/**
 * Checks whether either the client IP bucket or global login throttle is exceeded.
 */
export function checkLoginRateLimit(
  ip: string,
  nowMs = Date.now(),
): { allowed: boolean; retryAfterSeconds?: number } {
  return checkStoreRateLimit(getStores().loginAttempts, ip, nowMs);
}

/**
 * Records a failed login attempt against both the per-client bucket and global throttle without evicting active lockouts.
 */
export function recordLoginFailure(ip: string, nowMs = Date.now()): void {
  recordStoreFailure(getStores().loginAttempts, ip, nowMs);
}

/**
 * Clears failure counter for this client bucket and global lock after a valid login.
 */
export function clearLoginFailures(ip: string): void {
  clearStoreFailures(getStores().loginAttempts, ip);
}

/**
 * Authenticates an Authorization: Bearer request with per-client and global rate limiting.
 */
export function authenticateBearerHeader(
  request: { headers: Headers },
  nowMs = Date.now(),
): { ok: boolean; rateLimited?: boolean; retryAfterSeconds?: number } {
  const authHeader = request.headers.get('authorization');
  if (typeof authHeader !== 'string' || !/^Bearer\s+\S+$/i.test(authHeader.trim())) {
    return { ok: false };
  }
  const { bearerAttempts } = getStores();
  const clientIp = getClientIp(request.headers);
  const limit = checkStoreRateLimit(bearerAttempts, clientIp, nowMs);
  if (!limit.allowed) {
    return {
      ok: false,
      rateLimited: true,
      retryAfterSeconds: limit.retryAfterSeconds ?? 60,
    };
  }
  if (verifyBearerToken(authHeader)) {
    clearStoreFailures(bearerAttempts, clientIp);
    return { ok: true };
  }
  recordStoreFailure(bearerAttempts, clientIp, nowMs);
  return { ok: false };
}

/**
 * Clears all rate-limit and revocation state (test helper).
 */
export function resetLoginRateLimitsForTests(): void {
  const stores = getStores();
  stores.loginAttempts.clear();
  stores.bearerAttempts.clear();
  stores.revokedTokens.clear();
}
