import { NextResponse, type NextRequest } from 'next/server';
import {
  SESSION_COOKIE_NAME,
  authenticateBearerHeader,
  isAuthConfigured,
  sanitizeNextPath,
  verifyApiGetOrigin,
  verifySameOrigin,
  verifySessionToken,
} from '@/lib/auth';

const PUBLIC_PATHS = new Set([
  '/login',
  '/api/auth/login',
  '/api/auth/logout',
  '/api/auth/session',
]);

function normalizePath(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith('/')) {
    return pathname.slice(0, -1);
  }
  return pathname;
}

function isApiPath(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/');
}

/**
 * Next.js 16 Proxy authentication and CSRF/Origin boundary for all dashboard UI and API routes.
 */
export function proxy(request: NextRequest) {
  const normPath = normalizePath(request.nextUrl.pathname);
  const method = request.method.toUpperCase();
  const bearerAuth = authenticateBearerHeader(request);
  if (bearerAuth.rateLimited) {
    return NextResponse.json(
      { error: 'Too many authentication attempts. Please try again later.' },
      {
        status: 429,
        headers: { 'Retry-After': String(bearerAuth.retryAfterSeconds ?? 60) },
      },
    );
  }
  const hasBearer = bearerAuth.ok;

  // Block cross-site state changes and cross-site GET/HEAD invocations on cookie-authenticated API routes.
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && !hasBearer) {
    const originCheck = verifySameOrigin(request);
    if (!originCheck.ok) {
      return NextResponse.json(
        { error: originCheck.reason || 'Cross-site request blocked' },
        { status: 403 },
      );
    }
  } else if ((method === 'GET' || method === 'HEAD') && isApiPath(normPath) && !hasBearer) {
    const apiGetCheck = verifyApiGetOrigin(request);
    if (!apiGetCheck.ok) {
      return NextResponse.json(
        { error: apiGetCheck.reason || 'Cross-site request blocked' },
        { status: 403 },
      );
    }
  }

  const sessionToken = request.cookies.get(SESSION_COOKIE_NAME)?.value;

  if (PUBLIC_PATHS.has(normPath)) {
    if (normPath === '/login' && method === 'GET' && isAuthConfigured() && verifySessionToken(sessionToken)) {
      return NextResponse.redirect(new URL('/', request.url));
    }
    return NextResponse.next();
  }

  if (!isAuthConfigured()) {
    if (isApiPath(normPath)) {
      return NextResponse.json(
        { error: 'Authentication is not configured' },
        { status: 503 },
      );
    }
    return NextResponse.redirect(new URL('/login?error=unconfigured', request.url));
  }

  if (!hasBearer && !verifySessionToken(sessionToken)) {
    if (isApiPath(normPath)) {
      return NextResponse.json(
        { error: 'Authentication required' },
        { status: 401 },
      );
    }
    const loginUrl = new URL('/login', request.url);
    const nextPath = sanitizeNextPath(`${request.nextUrl.pathname}${request.nextUrl.search}`);
    if (nextPath !== '/') {
      loginUrl.searchParams.set('next', nextPath);
    }
    return NextResponse.redirect(loginUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
