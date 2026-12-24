import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

import {
  startScan,
  getScanResult,
  listScans,
  cancelScan,
  quickScan,
  discoverSubnet,
  testConnection,
  type ScanType,
} from '@/lib/nmap-api';
import {
  isValidIPv4,
  isValidIdentifier,
  isValidPrivateCidr,
  isValidPrivateIPv4,
  isValidPrivateNmapTarget,
  isValidSnmpCommunity,
} from '@/lib/network-validation';

const ALLOWED_SCAN_TYPES: readonly ScanType[] = ['quick', 'ports', 'full', 'os', 'aggressive', 'vuln'];

function getNmapHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...(extra || {}) };
  if (process.env.NMAP_API_KEY) {
    headers['X-API-Key'] = process.env.NMAP_API_KEY;
  }
  return headers;
}

/**
 * GET /api/nmap?action=result|scans|test
 * Active scan/SNMP actions (quick, discover, arp, dns-reverse) require POST.
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const action = searchParams.get('action') || 'test';

  try {
    switch (action) {
      // ── Get scan result ──
      case 'result': {
        const id = searchParams.get('id');
        if (!id || !isValidIdentifier(id)) return NextResponse.json({ error: 'Valid id parameter required' }, { status: 400 });
        const result = await getScanResult(id);
        if (result.error) return NextResponse.json({ error: result.error }, { status: 500 });
        return NextResponse.json(result.data);
      }

      // ── List all scans ──
      case 'scans': {
        const result = await listScans();
        if (result.error) return NextResponse.json({ scans: [], error: result.error });
        return NextResponse.json(result.data);
      }

      // ── Test connection to Nmap API ──
      case 'test': {
        const conn = await testConnection();
        return NextResponse.json(conn);
      }

      case 'quick':
      case 'discover':
      case 'arp':
      case 'dns-reverse':
        return NextResponse.json({ error: 'Use POST for scan, SNMP, and DNS reverse operations' }, { status: 405 });

      default:
        return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 });
    }
  } catch (err) {
    console.error('Nmap API route error:', err);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/nmap?action=scan|cancel|quick|discover|arp|dns-reverse
 */
export async function POST(request: Request) {
  const { searchParams } = new URL(request.url);
  const action = searchParams.get('action') || 'scan';

  try {
    const body = await request.json().catch(() => ({}));

    switch (action) {
      case 'scan': {
        const target = typeof body?.target === 'string' ? body.target.trim() : '';
        const scanType = (body?.scan_type || 'full') as ScanType;

        if (!target || !isValidPrivateNmapTarget(target)) {
          return NextResponse.json({ error: 'Valid private target IP or /24../32 CIDR is required' }, { status: 400 });
        }
        if (!ALLOWED_SCAN_TYPES.includes(scanType)) {
          return NextResponse.json({ error: 'Invalid scan_type' }, { status: 400 });
        }

        const result = await startScan(target, scanType);
        if (result.error) return NextResponse.json({ error: result.error }, { status: 500 });
        return NextResponse.json(result.data, { status: 202 });
      }

      case 'cancel': {
        const scanId = body?.scan_id;
        if (!scanId || !isValidIdentifier(scanId)) {
          return NextResponse.json({ error: 'Valid scan_id is required' }, { status: 400 });
        }
        const result = await cancelScan(scanId);
        if (result.error) return NextResponse.json({ error: result.error }, { status: 500 });
        return NextResponse.json(result.data);
      }

      case 'quick': {
        const ip = typeof body?.ip === 'string' ? body.ip : searchParams.get('ip');
        if (!ip || !isValidPrivateIPv4(ip)) {
          return NextResponse.json({ error: 'Valid private ip parameter required' }, { status: 400 });
        }
        const result = await quickScan(ip);
        if (result.error) return NextResponse.json({ error: result.error }, { status: 500 });
        return NextResponse.json(result.data);
      }

      case 'discover': {
        const subnet = typeof body?.subnet === 'string' ? body.subnet : searchParams.get('subnet');
        if (!subnet || !isValidPrivateCidr(subnet)) {
          return NextResponse.json({ error: 'Valid private subnet CIDR (/24../32) required' }, { status: 400 });
        }
        const result = await discoverSubnet(subnet);
        if (result.error) return NextResponse.json({ error: result.error }, { status: 500 });
        return NextResponse.json(result.data);
      }

      case 'arp': {
        const gateway = (typeof body?.gateway === 'string' ? body.gateway : searchParams.get('gateway')) || '192.168.2.1';
        if (!isValidPrivateIPv4(gateway)) {
          return NextResponse.json({ error: 'Invalid private gateway IPv4' }, { status: 400 });
        }
        const rawCommunity = typeof body?.community === 'string' ? body.community : searchParams.get('community');
        if (rawCommunity && !isValidSnmpCommunity(rawCommunity)) {
          return NextResponse.json({ error: 'Invalid SNMP community string' }, { status: 400 });
        }
        const community = rawCommunity || process.env.SNMP_COMMUNITY || '';
        if (!community) {
          return NextResponse.json({ error: 'SNMP community is not configured' }, { status: 503 });
        }
        if (!isValidSnmpCommunity(community)) {
          return NextResponse.json({ error: 'Invalid SNMP community string' }, { status: 400 });
        }
        const baseUrl = process.env.NMAP_API_URL || 'http://192.168.2.134:5001';
        const targetUrl = new URL('/arp', baseUrl);
        // Never send SNMP community credentials in URL query strings; forward via POST JSON body
        const res = await fetch(targetUrl.toString(), {
          method: 'POST',
          headers: getNmapHeaders({
            Accept: 'application/json',
            'Content-Type': 'application/json',
          }),
          body: JSON.stringify({
            gateway,
            ...(rawCommunity ? { community: rawCommunity } : {}),
          }),
          signal: AbortSignal.timeout(30000),
        });
        const data = await res.json();
        if (!res.ok) return NextResponse.json(data, { status: res.status });
        return NextResponse.json(data);
      }

      case 'dns-reverse': {
        const bodyIps = Array.isArray(body?.ips) ? body.ips : null;
        const queryIps = searchParams.get('ips')?.split(',').map(s => s.trim()).filter(Boolean) || [];
        const rawIps = bodyIps || queryIps;
        if (rawIps.length === 0 || rawIps.length > 256 || !rawIps.every(isValidIPv4)) {
          return NextResponse.json({ error: 'Valid ips list (1-256 IPv4 addresses) required' }, { status: 400 });
        }
        const baseUrl = process.env.NMAP_API_URL || 'http://192.168.2.134:5001';
        const res = await fetch(new URL('/dns-reverse', baseUrl).toString(), {
          method: 'POST',
          headers: getNmapHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ ips: rawIps }),
          signal: AbortSignal.timeout(15000),
        });
        const data = await res.json();
        if (!res.ok) return NextResponse.json(data, { status: res.status });
        return NextResponse.json(data);
      }

      default:
        return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 });
    }
  } catch (err) {
    console.error('Nmap POST error:', err);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}
