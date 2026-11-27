import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  startScan,
  getScanResult,
  listScans,
  cancelScan,
  quickScan,
  discoverSubnet,
  testConnection,
} from '../nmap-api';

describe('nmap-api', () => {
  const originalUrl = process.env.NMAP_API_URL;
  const mockFetch = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NMAP_API_URL = 'http://nmap.test:5001';
    vi.stubGlobal('fetch', mockFetch);
  });

  afterEach(() => {
    if (originalUrl === undefined) delete process.env.NMAP_API_URL;
    else process.env.NMAP_API_URL = originalUrl;
    vi.unstubAllGlobals();
  });

  const okJson = (payload: unknown) => ({
    ok: true,
    status: 200,
    json: vi.fn().mockResolvedValue(payload),
    text: vi.fn().mockResolvedValue(JSON.stringify(payload)),
  });

  it('uses default URL when NMAP_API_URL is unset and starts a scan', async () => {
    delete process.env.NMAP_API_URL;
    mockFetch.mockResolvedValueOnce(okJson({ scan_id: 's1', target: '10.0.0.1', status: 'queued' }));

    const res = await startScan('10.0.0.1');
    expect(res.error).toBeNull();
    expect(res.data?.scan_id).toBe('s1');
    expect(mockFetch).toHaveBeenCalledWith(
      'http://192.168.2.134:5001/scan',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ target: '10.0.0.1', scan_type: 'full' }),
      })
    );
  });

  it('supports custom scan types, getScanResult, listScans, cancelScan, quickScan, and discoverSubnet', async () => {
    mockFetch
      .mockResolvedValueOnce(okJson({ scan_id: 's2', target: '10.0.0.2', status: 'queued' }))
      .mockResolvedValueOnce(okJson({ id: 's2', status: 'completed', results: [] }))
      .mockResolvedValueOnce(okJson({ scans: [{ id: 's2' }] }))
      .mockResolvedValueOnce(okJson({ status: 'cancelled', scan_id: 's2' }))
      .mockResolvedValueOnce(okJson({ ip: '10.0.0.2', ports: [], os_matches: [] }))
      .mockResolvedValueOnce(okJson({ subnet: '192.168.2.0/24', host_count: 1, hosts: [], command: 'nmap -sn' }));

    expect((await startScan('10.0.0.2', 'quick')).data?.scan_id).toBe('s2');
    expect((await getScanResult('s2')).data?.status).toBe('completed');
    expect((await listScans()).data?.scans).toHaveLength(1);
    expect((await cancelScan('s2')).data?.status).toBe('cancelled');
    expect((await quickScan('10.0.0.2')).data?.ip).toBe('10.0.0.2');

    const disc = await discoverSubnet('192.168.2.0/24');
    expect(disc.data?.host_count).toBe(1);
    expect(mockFetch).toHaveBeenLastCalledWith(
      'http://nmap.test:5001/discover/192.168.2.0_24',
      expect.objectContaining({ method: 'GET' })
    );
  });

  it('handles HTTP error responses with text fallback', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 500,
      text: vi.fn().mockResolvedValue('Internal Server Error'),
    });
    const res1 = await listScans();
    expect(res1.data).toBeNull();
    expect(res1.error).toContain('Nmap API 500: Internal Server Error');

    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 502,
      text: vi.fn().mockRejectedValue(new Error('stream error')),
    });
    const res2 = await listScans();
    expect(res2.error).toBe('Nmap API 502: ');
  });

  it('handles AbortError timeout and generic network errors', async () => {
    const abortErr = new Error('aborted');
    abortErr.name = 'AbortError';
    mockFetch.mockRejectedValueOnce(abortErr);
    const r1 = await quickScan('10.0.0.9');
    expect(r1.error).toContain('timed out');

    mockFetch.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const r2 = await quickScan('10.0.0.9');
    expect(r2.error).toContain('ECONNREFUSED');

    mockFetch.mockRejectedValueOnce('raw failure');
    const r3 = await quickScan('10.0.0.9');
    expect(r3.error).toContain('raw failure');
  });

  it('tests connection health for ok, degraded, and error responses', async () => {
    mockFetch.mockResolvedValueOnce(okJson({ status: 'ok', nmap_version: '7.95', active_scans: 2 }));
    const okRes = await testConnection();
    expect(okRes).toEqual({ ok: true, nmapVersion: '7.95', activeScans: 2 });

    mockFetch.mockResolvedValueOnce(okJson({ status: 'down', nmap_version: '7.95', active_scans: 0 }));
    const badStatus = await testConnection();
    expect(badStatus.ok).toBe(false);

    mockFetch.mockRejectedValueOnce(new Error('unreachable'));
    const errRes = await testConnection();
    expect(errRes.ok).toBe(false);
    expect(errRes.error).toContain('unreachable');
  });
});
