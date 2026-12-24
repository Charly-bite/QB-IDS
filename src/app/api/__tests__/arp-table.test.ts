import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { createConnectionMock } = vi.hoisted(() => ({
  createConnectionMock: vi.fn(),
}));

vi.mock('mysql2/promise', () => ({
  default: { createConnection: createConnectionMock },
  createConnection: createConnectionMock,
}));

import { GET } from '../arp-table/route';

describe('/api/arp-table', () => {
  const originalEnv = { ...process.env };
  const mockFetch = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...originalEnv };
    process.env.LIBRENMS_DB_PASSWORD = 'placeholder-librenms-db-password';
    delete process.env.ARP_PROXY_URL;
    vi.stubGlobal('fetch', mockFetch);
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.unstubAllGlobals();
  });

  it('queries LibreNMS MySQL, deduplicates prioritizing gateway, resolves OUI, and sorts IPs numerically', async () => {
    const end = vi.fn().mockResolvedValue(undefined);
    const execute = vi.fn().mockResolvedValueOnce([[
      { ip: '192.168.2.20', mac: '00090f112233', seen_by: '192.168.2.5' },
      { ip: '192.168.2.20', mac: '00:09:0f:11:22:33', seen_by: '192.168.2.1' },
      { ip: '192.168.2.2', mac: 'ec:f4:bb:aa:bb:cc', seen_by: '192.168.2.2' },
      { ip: '192.168.2.2', mac: 'ec:f4:bb:aa:bb:dd', seen_by: '192.168.2.9' },
      { ip: '192.168.2.5', mac: 'bad', seen_by: '' },
      { ip: '192.168.2.6', mac: 'zz:zz:zz', seen_by: '192.168.2.2' },
    ]]);
    createConnectionMock.mockResolvedValueOnce({ execute, end });

    const res = await GET(new Request('http://localhost/api/arp-table?subnet=192.168.2&source=192.168.2.1'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.count).toBe(4);
    expect(body.entries.map((e: { ip: string }) => e.ip)).toEqual([
      '192.168.2.2',
      '192.168.2.5',
      '192.168.2.6',
      '192.168.2.20',
    ]);
    expect(body.entries[0]).toMatchObject({ mac: 'EC:F4:BB:AA:BB:CC', vendor: 'Dell' });
    expect(body.entries[1]).toMatchObject({ mac: 'BAD', vendor: null, seenBy: 'unknown' });
    expect(body.entries[3]).toMatchObject({ mac: '00:09:0F:11:22:33', vendor: 'Fortinet', seenBy: '192.168.2.1' });
    expect(end).toHaveBeenCalledTimes(1);
  });

  it('uses explicit ARP_PROXY_URL only once on DB failure and blocks proxy recursion', async () => {
    createConnectionMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const noProxy = await GET(new Request('http://localhost/api/arp-table?source=gw'));
    expect(noProxy.status).toBe(503);

    process.env.ARP_PROXY_URL = 'http://192.168.2.134:3000';
    createConnectionMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValue({ count: 1, source: 'LibreNMS', entries: [] }),
    });

    const proxied = await GET(new Request('http://localhost/api/arp-table?source=gw'));
    expect(proxied.status).toBe(200);
    expect((await proxied.json()).source).toContain('(proxied)');

    // Loop header blocks recursive proxy fallback
    createConnectionMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const loopRes = await GET(new Request('http://localhost/api/arp-table?source=gw', {
      headers: { 'x-arp-proxied': '1' },
    }));
    expect(loopRes.status).toBe(503);

    createConnectionMock.mockRejectedValueOnce('no db');
    mockFetch.mockRejectedValueOnce(new Error('proxy down'));
    const failed = await GET(new Request('http://localhost/api/arp-table'));
    expect(failed.status).toBe(502);
    expect((await failed.json()).error).toContain('Cannot reach LibreNMS DB');
  });

  it('returns 500 without leaking raw SQL details and closes connection when query throws', async () => {
    const end = vi.fn().mockResolvedValue(undefined);
    const execute = vi.fn().mockRejectedValueOnce(new Error('table missing'));
    createConnectionMock.mockResolvedValueOnce({ execute, end });

    const res = await GET(new Request('http://localhost/api/arp-table'));
    expect(res.status).toBe(500);
    const errBody = await res.json();
    expect(errBody.error).toBe('Failed to query ARP table');
    expect(end).toHaveBeenCalledTimes(1);

    const end2 = vi.fn().mockResolvedValue(undefined);
    createConnectionMock.mockResolvedValueOnce({ execute: vi.fn().mockRejectedValueOnce('raw sql err'), end: end2 });
    const res2 = await GET(new Request('http://localhost/api/arp-table'));
    expect(res2.status).toBe(500);
    expect(end2).toHaveBeenCalledTimes(1);
  });
});
