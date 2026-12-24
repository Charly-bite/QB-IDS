import { NextRequest, NextResponse } from 'next/server';
import {
  SESSION_COOKIE_NAME,
  authenticateBearerHeader,
  isAuthConfigured,
  verifySessionToken,
} from '@/lib/auth';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const configured = isAuthConfigured();
  const bearerAuth = authenticateBearerHeader(request);
  if (bearerAuth.rateLimited) {
    return NextResponse.json(
      { authenticated: false, configured, error: 'Too many authentication attempts' },
      {
        status: 429,
        headers: {
          'Cache-Control': 'no-store',
          'Retry-After': String(bearerAuth.retryAfterSeconds ?? 60),
        },
      },
    );
  }
  const cookieToken = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  const authenticated =
    configured && (bearerAuth.ok || verifySessionToken(cookieToken));

  return NextResponse.json(
    { authenticated, configured },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
