import { lookup as dnsLookup } from 'node:dns/promises';
import { NextResponse } from 'next/server';
import { isValidPrivateIPv4, sanitizeHealthTargetUrl } from '@/lib/network-validation';

async function resolveVerifiedPrivateIp(hostname: string): Promise<string | null> {
  if (isValidPrivateIPv4(hostname) && !hostname.startsWith('127.')) {
    return hostname;
  }
  try {
    const records = await dnsLookup(hostname, { all: true });
    if (!Array.isArray(records) || records.length === 0) return null;
    for (const rec of records) {
      if (rec.family !== 4 || !isValidPrivateIPv4(rec.address) || rec.address.startsWith('127.')) {
        return null;
      }
    }
    return records[0].address;
  } catch {
    return null;
  }
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const target = searchParams.get('target');

  if (!target) {
    return NextResponse.json({ error: 'target parameter is required' }, { status: 400 });
  }

  const parsedTarget = sanitizeHealthTargetUrl(target);
  if (!parsedTarget) {
    return NextResponse.json({ error: 'Invalid or disallowed target parameter' }, { status: 400 });
  }

  const verifiedIp = await resolveVerifiedPrivateIp(parsedTarget.hostname);
  if (!verifiedIp) {
    return NextResponse.json({ error: 'Target host does not resolve strictly to a private IPv4 address' }, { status: 400 });
  }

  try {
    const portSuffix = parsedTarget.port ? `:${parsedTarget.port}` : '';
    const healthUrl = `${parsedTarget.protocol}//${verifiedIp}${portSuffix}/api/monitor/health`;

    const response = await fetch(healthUrl, {
      method: 'GET',
      headers: {
        'Cache-Control': 'no-cache',
        Host: parsedTarget.host,
      },
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });

    if (response.ok === false) {
      return NextResponse.json({
        reachable: false,
        status: 'error',
        error: `Health endpoint returned status ${response.status}`,
      }, { status: 502 });
    }

    const rawData = await response.json();
    const safePayload: Record<string, unknown> = { reachable: true };
    if (rawData && typeof rawData === 'object' && !Array.isArray(rawData)) {
      for (const key of ['status', 'uptime', 'version', 'timestamp', 'checks'] as const) {
        if (Object.prototype.hasOwnProperty.call(rawData, key)) {
          safePayload[key] = (rawData as Record<string, unknown>)[key];
        }
      }
    }

    return NextResponse.json(safePayload);
  } catch {
    return NextResponse.json({
      reachable: false,
      status: 'error',
      error: 'Could not reach the health endpoint',
    });
  }
}
