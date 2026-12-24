import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  escapeCsvCell,
  isValidIdentifier,
  isValidPositiveIntId,
  isValidPrivateCidr,
  isValidPrivateIPv4,
  isValidSafeDeviceKey,
  sanitizeHealthTargetUrl,
} from '@/lib/network-validation';

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

const mockDnsLookup = vi.fn();
vi.mock('node:dns/promises', () => ({
  lookup: mockDnsLookup,
  default: { lookup: mockDnsLookup },
}));

const mockQuery = vi.fn();
vi.mock('@/lib/db', () => ({
  initDatabase: vi.fn(),
  getPool: vi.fn(async () => ({ request: () => ({ query: mockQuery }) })),
  getAllDevices: vi.fn(async () => []),
  upsertDevice: vi.fn(),
  recordScan: vi.fn(),
  createAlert: vi.fn(),
}));

describe('Wave 3 security hardening checks', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('validates private IPv4 and /24../32 CIDRs strictly', () => {
    expect(isValidPrivateIPv4('192.168.2.10')).toBe(true);
    expect(isValidPrivateIPv4('172.16.0.1')).toBe(true);
    expect(isValidPrivateIPv4('172.0.0.1')).toBe(false);
    expect(isValidPrivateIPv4('169.254.169.254')).toBe(false);
    expect(isValidPrivateIPv4('8.8.8.8')).toBe(false);

    expect(isValidPrivateCidr('192.168.2.0/24')).toBe(true);
    expect(isValidPrivateCidr('192.168.2.0/16')).toBe(false);
    expect(isValidPrivateCidr('0.0.0.0/0')).toBe(false);
    expect(isValidPrivateCidr('172.0.0.0/24')).toBe(false);

    expect(isValidIdentifier('device_processor')).toBe(true);
    expect(isValidIdentifier('../alerts')).toBe(false);
    expect(isValidSafeDeviceKey('sw-01.lan')).toBe(true);
    expect(isValidSafeDeviceKey('../etc')).toBe(false);
    expect(isValidPositiveIntId('42')).toBe(true);
    expect(isValidPositiveIntId('0')).toBe(false);
    expect(isValidPositiveIntId('-1')).toBe(false);
  });

  it('blocks SSRF URLs in sanitizeHealthTargetUrl and /api/health', async () => {
    expect(sanitizeHealthTargetUrl('192.168.2.10:555')?.origin).toBe('http://192.168.2.10:555');
    expect(sanitizeHealthTargetUrl('myserver')?.origin).toBe('http://myserver');
    expect(sanitizeHealthTargetUrl('http://169.254.169.254')).toBeNull();
    expect(sanitizeHealthTargetUrl('http://metadata')).toBeNull();
    expect(sanitizeHealthTargetUrl('http://127.0.0.1:8080')).toBeNull();
    expect(sanitizeHealthTargetUrl('http://localhost:3000')).toBeNull();
    expect(sanitizeHealthTargetUrl('http://evil.com')).toBeNull();
    expect(sanitizeHealthTargetUrl('http://192.168.2.1/other?a=1')).toBeNull();
    expect(sanitizeHealthTargetUrl('http://user:pass@192.168.2.1')).toBeNull();
    expect(sanitizeHealthTargetUrl('file:///etc/passwd')).toBeNull();

    const { GET } = await import('../../api/health/route');
    const badRes = await GET(new Request('http://localhost/api/health?target=http://169.254.169.254'));
    expect(badRes.status).toBe(400);
    expect(mockFetch).not.toHaveBeenCalled();

    mockDnsLookup.mockReset();
    mockDnsLookup.mockResolvedValue([{ address: '192.168.2.50', family: 4 }]);
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ status: 'ok', uptime: 100, leakedSecret: 'top-secret' }),
    });
    const okRes = await GET(new Request('http://localhost/api/health?target=192.168.2.10'));
    const body = await okRes.json();
    expect(body.reachable).toBe(true);
    expect(body.leakedSecret).toBeUndefined();
    expect(mockFetch).toHaveBeenCalledWith(
      'http://192.168.2.10/api/monitor/health',
      expect.objectContaining({ redirect: 'error' }),
    );

    for (const badResolved of [
      [{ address: '127.0.0.1', family: 4 }],
      [{ address: '169.254.169.254', family: 4 }],
      [{ address: '8.8.8.8', family: 4 }],
      [{ address: '::1', family: 6 }],
    ]) {
      mockDnsLookup.mockResolvedValueOnce(badResolved);
      const dnsBlocked = await GET(new Request('http://localhost/api/health?target=rebind.local'));
      expect(dnsBlocked.status).toBe(400);
    }

    mockDnsLookup.mockResolvedValueOnce([{ address: '192.168.2.77', family: 4 }]);
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ status: 'ok' }),
    });
    const dnsAllowed = await GET(new Request('http://localhost/api/health?target=nas.local'));
    expect((await dnsAllowed.json()).reachable).toBe(true);
    expect(mockFetch).toHaveBeenLastCalledWith(
      'http://192.168.2.77/api/monitor/health',
      expect.objectContaining({
        headers: expect.objectContaining({ Host: 'nas.local' }),
        redirect: 'error',
      }),
    );
  });

  it('neutralizes CSV formula injection in escapeCsvCell and /api/network/export', async () => {
    expect(escapeCsvCell('=CMD()')).toBe("'=CMD()");
    expect(escapeCsvCell('+1+2')).toBe("'+1+2");
    expect(escapeCsvCell('-1+2')).toBe("'-1+2");
    expect(escapeCsvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(escapeCsvCell('\t=1')).toBe("'\t=1");
    expect(escapeCsvCell(' =CMD()')).toBe("' =CMD()");

    mockQuery.mockResolvedValueOnce({
      recordset: [{
        ip: '192.168.2.10',
        name: '=HYPERLINK("http://evil","click")',
        status: 'Online',
        latency: 2,
        is_monitored: false,
      }],
    });
    const { GET } = await import('../../api/network/export/route');
    const res = await GET(new Request('http://localhost/api/network/export'));
    const text = await res.text();
    expect(text).toContain('"\'=HYPERLINK(""http://evil"",""click"")"');
  });

  it('rejects missing LIBRENMS_DB_PASSWORD and LIKE wildcards in /api/arp-table', async () => {
    delete process.env.LIBRENMS_DB_PASSWORD;
    const { GET } = await import('../../api/arp-table/route');

    const badSubnet = await GET(new Request('http://localhost/api/arp-table?subnet=192.168.%25'));
    expect(badSubnet.status).toBe(400);

    const noPwd = await GET(new Request('http://localhost/api/arp-table?subnet=192.168.2'));
    expect(noPwd.status).toBe(503);
  });

  it('never sets NODE_TLS_REJECT_UNAUTHORIZED in /api/network/dhcp', async () => {
    delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    process.env.FORTIGATE_API_URL = 'https://192.168.2.1/api/v2';
    process.env.FORTIGATE_API_TOKEN = 'test-token-fg';
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ results: [] }),
    });

    const { GET } = await import('../../api/network/dhcp/route');
    const res = await GET();
    expect(res.status).toBe(200);
    expect(process.env.NODE_TLS_REJECT_UNAUTHORIZED).toBeUndefined();
  });

  it('validates Nmap parameters and enforces X-API-Key forwarding in /api/nmap', async () => {
    process.env.NMAP_API_KEY = 'placeholder-nmap-key_here';
    delete process.env.SNMP_COMMUNITY;
    const { GET, POST } = await import('../../api/nmap/route');

    const badId = await GET(new Request('http://localhost/api/nmap?action=result&id=../scans'));
    expect(badId.status).toBe(400);

    const badPublic = await POST(new Request('http://localhost/api/nmap?action=scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: '8.8.8.8', scan_type: 'quick' }),
    }));
    expect(badPublic.status).toBe(400);

    const noSnmp = await POST(new Request('http://localhost/api/nmap?action=arp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gateway: '192.168.2.1' }),
    }));
    expect(noSnmp.status).toBe(503);

    const getArpBlocked = await GET(new Request('http://localhost/api/nmap?action=arp&gateway=192.168.2.1&community=ro_comm'));
    expect(getArpBlocked.status).toBe(405);

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ entries: [] }),
    });
    const okArp = await POST(new Request('http://localhost/api/nmap?action=arp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gateway: '192.168.2.1', community: 'ro_comm' }),
    }));
    expect(okArp.status).toBe(200);
    const [calledUrl, calledInit] = mockFetch.mock.calls[mockFetch.mock.calls.length - 1];
    expect(calledUrl).toMatch(/\/arp$/);
    expect(calledUrl).not.toContain('community=');
    expect(calledInit).toEqual(
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ 'X-API-Key': 'placeholder-nmap-key_here' }),
        body: JSON.stringify({ gateway: '192.168.2.1', community: 'ro_comm' }),
      }),
    );

    const { POST: loginPost } = await import('../../api/auth/login/route');
    process.env.PANEL_AUTH_PASSWORD = 'placeholder-TestPassword!2026';
    process.env.PANEL_AUTH_SECRET = 'login-test-secret-value-16chars!';
    const hugeRes = await loginPost(new Request('http://localhost/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'x'.repeat(5000) }),
    }));
    expect(hugeRes.status).toBe(413);
  });

  it('blocks path traversal and invalid IDs in /api/librenms and librenms-api', async () => {
    process.env.LIBRENMS_API_TOKEN = 'tok';
    const { GET, DELETE } = await import('../../api/librenms/route');

    const badDevice = await GET(new Request('http://localhost/api/librenms?action=device&id=../alerts'));
    expect(badDevice.status).toBe(400);

    const badGraph = await GET(new Request('http://localhost/api/librenms?action=graph&id=1&type=../secret'));
    expect(badGraph.status).toBe(400);

    const badDel = await DELETE(new Request('http://localhost/api/librenms?id=0'));
    expect(badDel.status).toBe(400);

    mockFetch.mockResolvedValueOnce({
      ok: true,
      arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
      headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? 'image/svg+xml' : null) },
    });
    const svgRes = await GET(new Request('http://localhost/api/librenms?action=graph&id=1&type=device_processor'));
    expect(svgRes.status).toBe(200);
    expect(svgRes.headers.get('Content-Type')).toBe('image/png');
    expect(svgRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(svgRes.headers.get('Cache-Control')).toBe('private, max-age=60');
  });

  it('caps streaming HTTP body size in probeHTTP', async () => {
    const chunk = new Uint8Array(40 * 1024).fill(65); // 'A'
    const cancelMock = vi.fn(async () => {});
    let reads = 0;
    const mockBody = {
      getReader: () => ({
        read: vi.fn(async () => {
          reads++;
          if (reads <= 4) return { done: false, value: chunk };
          return { done: true, value: undefined };
        }),
        cancel: cancelMock,
        releaseLock: vi.fn(),
      }),
    };
    mockFetch.mockResolvedValueOnce({
      status: 200,
      headers: { get: () => 'nginx' },
      body: mockBody,
    });

    const { probeHTTP } = await import('@/lib/http-probe');
    const res = await probeHTTP('192.168.2.20', [80]);
    expect(res.httpServer).toBe('nginx');
    expect(reads).toBe(2); // Stops after 64 KB cap without reading infinite chunks
    expect(cancelMock).toHaveBeenCalledTimes(1);
  });

  it('rejects 999.999.999, public, and link-local /24 targets in POST /api/network/scan', async () => {
    const { POST } = await import('../../api/network/scan/route');
    const badOctets = await POST(new Request('http://localhost/api/network/scan?subnet=999.999.999', { method: 'POST' }));
    expect(badOctets.status).toBe(400);
    const publicSubnet = await POST(new Request('http://localhost/api/network/scan?subnet=8.8.8', { method: 'POST' }));
    expect(publicSubnet.status).toBe(400);
    const linkLocal = await POST(new Request('http://localhost/api/network/scan?subnet=169.254.169', { method: 'POST' }));
    expect(linkLocal.status).toBe(400);
  });
});
