import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/db', () => ({
  initDatabase: vi.fn(),
  getActiveAlerts: vi.fn(),
  getAlertHistory: vi.fn(),
  acknowledgeAlert: vi.fn(),
  acknowledgeAllAlerts: vi.fn(),
  getActiveAlertCount: vi.fn(),
}));

vi.mock('@/lib/auto-scanner', () => ({
  startAutoScanner: vi.fn(),
  stopAutoScanner: vi.fn(),
  runManualSweep: vi.fn(),
  getAutoScannerStatus: vi.fn(),
}));

import { GET, POST } from '../../api/network/alerts/route';
import {
  initDatabase,
  getActiveAlerts,
  getAlertHistory,
  acknowledgeAlert,
  acknowledgeAllAlerts,
  getActiveAlertCount,
} from '@/lib/db';
import {
  startAutoScanner,
  stopAutoScanner,
  runManualSweep,
  getAutoScannerStatus,
} from '@/lib/auto-scanner';

function makePostRequest(body: Record<string, unknown>): Request {
  return new Request('http://localhost/api/network/alerts', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('/api/network/alerts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(initDatabase).mockResolvedValue(undefined as never);
    vi.mocked(getAutoScannerStatus).mockReturnValue({
      enabled: false,
      running: false,
      intervalMinutes: 30,
      subnet: '192.168.2',
      lastScanTime: null,
      lastScanResult: null,
    });
  });

  describe('GET', () => {
    it('returns active alerts and scanner status by default', async () => {
      vi.mocked(getActiveAlerts).mockResolvedValueOnce([{ id: 1 }]);
      const res = await GET(new Request('http://localhost/api/network/alerts'));
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ alerts: [{ id: 1 }], total: 1 });
    });

    it('returns count, scanner status, and alert history', async () => {
      vi.mocked(getActiveAlertCount).mockResolvedValueOnce(7);
      const rCount = await GET(new Request('http://localhost/api/network/alerts?count=true'));
      expect(await rCount.json()).toEqual({ count: 7 });

      const rScan = await GET(new Request('http://localhost/api/network/alerts?scanner=true'));
      expect(await rScan.json()).toMatchObject({ enabled: false, subnet: '192.168.2' });

      vi.mocked(getAlertHistory).mockResolvedValueOnce([{ id: 1 }, { id: 2 }]);
      const rHist = await GET(new Request('http://localhost/api/network/alerts?history=true&limit=25'));
      expect(getAlertHistory).toHaveBeenCalledWith(25);
      expect(await rHist.json()).toEqual({ alerts: [{ id: 1 }, { id: 2 }], total: 2 });
    });

    it('handles GET errors with 500', async () => {
      vi.mocked(initDatabase).mockRejectedValueOnce(new Error('SQL down'));
      const res = await GET(new Request('http://localhost/api/network/alerts'));
      expect(res.status).toBe(500);
      expect((await res.json()).error).toContain('SQL down');

      vi.mocked(initDatabase).mockRejectedValueOnce('string boom');
      const res2 = await GET(new Request('http://localhost/api/network/alerts'));
      expect(res2.status).toBe(500);
    });
  });

  describe('POST', () => {
    it('handles acknowledge, acknowledge-all, run-diff, start-scanner, stop-scanner, and unknown action', async () => {
      const missingId = await POST(makePostRequest({ action: 'acknowledge' }));
      expect(missingId.status).toBe(400);

      vi.mocked(acknowledgeAlert).mockResolvedValueOnce(true);
      const ack = await POST(makePostRequest({ action: 'acknowledge', id: 5, acknowledgedBy: 'soc' }));
      expect(await ack.json()).toEqual({ success: true, id: 5 });

      vi.mocked(acknowledgeAllAlerts).mockResolvedValueOnce(4);
      const ackAll = await POST(makePostRequest({ action: 'acknowledge-all', acknowledgedBy: 'soc' }));
      expect(await ackAll.json()).toEqual({ success: true, acknowledged: 4 });

      vi.mocked(runManualSweep).mockResolvedValueOnce({ hostsFound: 12, newAlerts: 2 });
      const diff = await POST(makePostRequest({ action: 'run-diff' }));
      expect(await diff.json()).toEqual({ success: true, hostsFound: 12, newAlerts: 2 });

      const start1 = await POST(makePostRequest({ action: 'start-scanner', intervalMinutes: 10, subnet: '10.0.0' }));
      expect(startAutoScanner).toHaveBeenCalledWith(600000, '10.0.0');
      expect((await start1.json()).success).toBe(true);

      await POST(makePostRequest({ action: 'start-scanner' }));
      expect(startAutoScanner).toHaveBeenLastCalledWith(undefined, undefined);

      const stop = await POST(makePostRequest({ action: 'stop-scanner' }));
      expect(stopAutoScanner).toHaveBeenCalled();
      expect((await stop.json()).success).toBe(true);

      const unknown = await POST(makePostRequest({ action: 'nope' }));
      expect(unknown.status).toBe(400);
    });

    it.each(['192.168.2 & calc', '192.168.999', '192.168.2.1'])(
      'returns 400 and skips startAutoScanner for invalid subnet: %s',
      async (badSubnet) => {
        const res = await POST(makePostRequest({ action: 'start-scanner', subnet: badSubnet }));
        expect(res.status).toBe(400);
        expect(startAutoScanner).not.toHaveBeenCalled();
      }
    );

    it.each([0, '5; calc' as unknown])(
      'returns 400 and skips startAutoScanner for invalid intervalMinutes: %s',
      async (badInterval) => {
        const res = await POST(makePostRequest({ action: 'start-scanner', intervalMinutes: badInterval }));
        expect(res.status).toBe(400);
        expect(startAutoScanner).not.toHaveBeenCalled();
      }
    );

    it('handles POST errors with 500', async () => {
      vi.mocked(initDatabase).mockRejectedValueOnce(new Error('write err'));
      const res = await POST(makePostRequest({ action: 'stop-scanner' }));
      expect(res.status).toBe(500);

      vi.mocked(initDatabase).mockRejectedValueOnce('raw err');
      const res2 = await POST(makePostRequest({ action: 'stop-scanner' }));
      expect(res2.status).toBe(500);
    });
  });
});
