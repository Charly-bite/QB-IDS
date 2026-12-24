import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/lib/nmap-api', () => ({
  startScan: vi.fn(),
  getScanResult: vi.fn(),
  listScans: vi.fn(),
  cancelScan: vi.fn(),
  quickScan: vi.fn(),
  discoverSubnet: vi.fn(),
  testConnection: vi.fn(),
}));

import { GET, POST } from '../nmap/route';
import {
  startScan,
  getScanResult,
  listScans,
  cancelScan,
  quickScan,
  discoverSubnet,
  testConnection,
} from '@/lib/nmap-api';

describe('/api/nmap', () => {
  const originalEnv = { ...process.env };
  const mockFetch = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...originalEnv };
    vi.stubGlobal('fetch', mockFetch);
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.unstubAllGlobals();
  });

  describe('GET', () => {
    it('handles test (default), result, scans, 405 on POST-only actions, and unknown action', async () => {
      vi.mocked(testConnection).mockResolvedValueOnce({ ok: true, nmapVersion: '7.95', activeScans: 0 });
      expect(await (await GET(new Request('http://localhost/api/nmap'))).json()).toEqual({ ok: true, nmapVersion: '7.95', activeScans: 0 });

      expect((await GET(new Request('http://localhost/api/nmap?action=result'))).status).toBe(400);
      vi.mocked(getScanResult).mockResolvedValueOnce({ data: null, error: 'not found' });
      expect((await GET(new Request('http://localhost/api/nmap?action=result&id=1'))).status).toBe(500);
      vi.mocked(getScanResult).mockResolvedValueOnce({ data: { id: '1', status: 'completed' } as never, error: null });
      expect(await (await GET(new Request('http://localhost/api/nmap?action=result&id=1'))).json()).toEqual({ id: '1', status: 'completed' });

      vi.mocked(listScans).mockResolvedValueOnce({ data: null, error: 'down' });
      expect(await (await GET(new Request('http://localhost/api/nmap?action=scans'))).json()).toEqual({ scans: [], error: 'down' });
      vi.mocked(listScans).mockResolvedValueOnce({ data: { scans: [] }, error: null });
      expect(await (await GET(new Request('http://localhost/api/nmap?action=scans'))).json()).toEqual({ scans: [] });

      for (const postOnly of ['quick', 'discover', 'arp', 'dns-reverse']) {
        expect((await GET(new Request(`http://localhost/api/nmap?action=${postOnly}`))).status).toBe(405);
      }

      expect((await GET(new Request('http://localhost/api/nmap?action=invalid'))).status).toBe(400);
    });

    it('returns 500 on unexpected GET exceptions', async () => {
      vi.mocked(testConnection).mockRejectedValueOnce(new Error('crash'));
      expect((await GET(new Request('http://localhost/api/nmap?action=test'))).status).toBe(500);

      vi.mocked(testConnection).mockRejectedValueOnce('raw');
      expect((await GET(new Request('http://localhost/api/nmap?action=test'))).status).toBe(500);
    });
  });

  describe('POST', () => {
    const post = (qs: string, body: unknown) =>
      POST(new Request(`http://localhost/api/nmap${qs}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }));

    it('handles scan, cancel, quick, discover, arp, dns-reverse, unknown action, and errors', async () => {
      expect((await post('', {})).status).toBe(400);
      vi.mocked(startScan).mockResolvedValueOnce({ data: null, error: 'busy' });
      expect((await post('', { target: '10.0.0.1' })).status).toBe(500);
      vi.mocked(startScan).mockResolvedValueOnce({ data: { scan_id: 's1', target: '10.0.0.1', status: 'queued' }, error: null });
      const okScan = await post('?action=scan', { target: '10.0.0.1', scan_type: 'quick' });
      expect(okScan.status).toBe(202);

      expect((await post('?action=cancel', {})).status).toBe(400);
      vi.mocked(cancelScan).mockResolvedValueOnce({ data: null, error: 'fail' });
      expect((await post('?action=cancel', { scan_id: 's1' })).status).toBe(500);
      vi.mocked(cancelScan).mockResolvedValueOnce({ data: { status: 'cancelled', scan_id: 's1' }, error: null });
      expect((await post('?action=cancel', { scan_id: 's1' })).status).toBe(200);

      expect((await post('?action=quick', {})).status).toBe(400);
      vi.mocked(quickScan).mockResolvedValueOnce({ data: null, error: 'timeout' });
      expect((await post('?action=quick', { ip: '10.0.0.1' })).status).toBe(500);
      vi.mocked(quickScan).mockResolvedValueOnce({ data: { ip: '10.0.0.1' } as never, error: null });
      expect(await (await post('?action=quick', { ip: '10.0.0.1' })).json()).toEqual({ ip: '10.0.0.1' });

      expect((await post('?action=discover', {})).status).toBe(400);
      vi.mocked(discoverSubnet).mockResolvedValueOnce({ data: null, error: 'err' });
      expect((await post('?action=discover', { subnet: '10.0.0.0/24' })).status).toBe(500);
      vi.mocked(discoverSubnet).mockResolvedValueOnce({ data: { host_count: 2 } as never, error: null });
      expect(await (await post('?action=discover', { subnet: '10.0.0.0/24' })).json()).toEqual({ host_count: 2 });

      process.env.SNMP_COMMUNITY = 'placeholder_ro';
      mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: vi.fn().mockResolvedValue({ entries: [] }) });
      expect(await (await post('?action=arp', {})).json()).toEqual({ entries: [] });
      mockFetch.mockResolvedValueOnce({ ok: false, status: 502, json: vi.fn().mockResolvedValue({ error: 'snmp fail' }) });
      expect((await post('?action=arp', { gateway: '10.0.0.1', community: 'placeholder_pub' })).status).toBe(502);

      expect((await post('?action=dns-reverse', {})).status).toBe(400);
      mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: vi.fn().mockResolvedValue({ '10.0.0.1': 'gw' }) });
      expect(await (await post('?action=dns-reverse', { ips: ['10.0.0.1', '10.0.0.2'] })).json()).toEqual({ '10.0.0.1': 'gw' });

      expect((await post('?action=other', {})).status).toBe(400);

      vi.mocked(startScan).mockRejectedValueOnce(new Error('boom'));
      expect((await post('', { target: '10.0.0.1' })).status).toBe(500);

      vi.mocked(startScan).mockRejectedValueOnce('raw');
      expect((await post('', { target: '10.0.0.1' })).status).toBe(500);
    });
  });
});
