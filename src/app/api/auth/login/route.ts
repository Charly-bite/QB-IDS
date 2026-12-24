import { NextResponse } from 'next/server';
import {
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  checkLoginRateLimit,
  clearLoginFailures,
  createSessionToken,
  getClientIp,
  isAuthConfigured,
  isSecureRequest,
  recordLoginFailure,
  verifyPassword,
} from '@/lib/auth';

export const dynamic = 'force-dynamic';

const MAX_LOGIN_BODY_BYTES = 4096;

async function readBoundedJsonBody(request: Request): Promise<{ ok: true; data: unknown } | { ok: false; status: number; error: string }> {
  const contentLength = Number(request.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > MAX_LOGIN_BODY_BYTES) {
    return { ok: false, status: 413, error: 'Request body too large' };
  }

  let rawText: string;
  const bodyStream = (request as { body?: ReadableStream<Uint8Array> | null }).body;
  if (bodyStream && typeof bodyStream.getReader === 'function') {
    const reader = bodyStream.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done || !value) break;
        totalBytes += value.byteLength;
        if (totalBytes > MAX_LOGIN_BODY_BYTES) {
          await reader.cancel().catch(() => {});
          return { ok: false, status: 413, error: 'Request body too large' };
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    rawText = Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength))).toString('utf8');
  } else {
    rawText = await request.text();
    if (Buffer.byteLength(rawText, 'utf8') > MAX_LOGIN_BODY_BYTES) {
      return { ok: false, status: 413, error: 'Request body too large' };
    }
  }

  try {
    return { ok: true, data: JSON.parse(rawText) };
  } catch {
    return { ok: false, status: 400, error: 'Invalid JSON request body' };
  }
}

export async function POST(request: Request) {
  if (!isAuthConfigured()) {
    return NextResponse.json(
      { error: 'Authentication is not configured' },
      { status: 503 },
    );
  }

  const clientIp = getClientIp(request.headers);
  const limit = checkLoginRateLimit(clientIp);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: 'Too many login attempts. Please try again later.' },
      {
        status: 429,
        headers: { 'Retry-After': String(limit.retryAfterSeconds ?? 60) },
      },
    );
  }

  const parsedBody = await readBoundedJsonBody(request);
  if (!parsedBody.ok) {
    recordLoginFailure(clientIp);
    return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
  }
  const body = parsedBody.data;

  const password =
    body && typeof body === 'object' && 'password' in body
      ? (body as { password?: unknown }).password
      : undefined;

  if (typeof password !== 'string' || password.length === 0) {
    recordLoginFailure(clientIp);
    return NextResponse.json({ error: 'Password is required' }, { status: 400 });
  }

  // Re-check rate limit after awaiting body parsing so concurrent JSON requests cannot race past the window
  const recheckLimit = checkLoginRateLimit(clientIp);
  if (!recheckLimit.allowed) {
    return NextResponse.json(
      { error: 'Too many login attempts. Please try again later.' },
      {
        status: 429,
        headers: { 'Retry-After': String(recheckLimit.retryAfterSeconds ?? 60) },
      },
    );
  }

  if (!verifyPassword(password)) {
    recordLoginFailure(clientIp);
    return NextResponse.json({ error: 'Invalid password' }, { status: 401 });
  }

  clearLoginFailures(clientIp);
  const token = createSessionToken();
  const response = NextResponse.json({ authenticated: true });
  response.cookies.set({
    name: SESSION_COOKIE_NAME,
    value: token,
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecureRequest(request),
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  });
  return response;
}
