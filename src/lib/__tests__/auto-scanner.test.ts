import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { execFileMock } = vi.hoisted(() => ({
  execFileMock: vi.fn(),
}));

vi.mock('child_process', () => ({
  execFile: execFileMock,
  default: { execFile: execFileMock },
}));

vi.mock('@/lib/db', () => ({
  initDatabase: vi.fn(),
  createAlert: vi.fn(),
}));

vi.mock('@/lib/network-diff', () => ({
  diffScanResults: vi.fn(),
  generateAlerts: vi.fn(),
}));

import {
  startAutoScanner,
  stopAutoScanner,
  runManualSweep,
  getAutoScannerStatus,
} from '../auto-scanner';
import { initDatabase, createAlert } from '@/lib/db';
import { diffScanResults, generateAlerts } from '@/lib/network-diff';

const mockInitDb = vi.mocked(initDatabase);
const mockCreateAlert = vi.mocked(createAlert);
const mockDiff = vi.mocked(diffScanResults);
const mockGenAlerts = vi.mocked(generateAlerts);

function mockPingResponse(
  handler: (ip: string) => { err?: Error | null; stdout?: string; stderr?: string },
) {
  execFileMock.mockImplementation(
    (
      _file: string,
      args: string[],
      _opts: unknown,
      cb?: (err: Error | null, res: { stdout: string; stderr: string }) => void,
    ) => {
      const callback = typeof _opts === 'function' ? _opts : cb;
      const ip = Array.isArray(args) ? args[args.length - 1] : '';
      const out = handler(ip);
      if (out.err) {
        callback?.(out.err, { stdout: '', stderr: '' });
      } else {
        callback?.(null, { stdout: out.stdout ?? '', stderr: out.stderr ?? '' });
      }
    },
  );
}

describe('auto-scanner', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stopAutoScanner();
    mockInitDb.mockResolvedValue(undefined as never);
    mockDiff.mockResolvedValue({
      newDevices: [{ ip: '192.168.2.1', hostname: 'gw', mac: null, vendor: null, openPorts: [], osFingerprint: null, deviceType: null }],
      changedDevices: [],
      goneDevices: [],
      timestamp: '2026-11-27T00:00:00.000Z',
    });
    mockGenAlerts.mockReturnValue([
      { alert_type: 'new_device', severity: 'warning', ip: '192.168.2.1', device_name: 'gw', message: 'new', details: '{}' },
      { alert_type: 'new_device', severity: 'warning', ip: '192.168.2.2', device_name: null, message: 'dup', details: '{}' },
    ]);
    mockCreateAlert.mockResolvedValueOnce(101 as never).mockResolvedValueOnce(null as never);
  });

  afterEach(() => {
    stopAutoScanner();
    vi.useRealTimers();
  });

  it('throws on invalid subnet or interval without invoking execFile', () => {
    expect(() => startAutoScanner(undefined, '192.168.2 & calc')).toThrow('Invalid subnet format');
    expect(() => startAutoScanner(1000, '192.168.2')).toThrow('Invalid intervalMs');
    expect(execFileMock).not.toHaveBeenCalled();
  });

  it('runs a manual sweep using execFile, parses English/Spanish pings, and counts alerts', async () => {
    mockPingResponse((ip) => {
      if (ip.endsWith('.1')) {
        return { stdout: `Pinging gw.local [${ip}] with 32 bytes:\nReply from ${ip}: time=4ms TTL=64` };
      }
      if (ip.endsWith('.2')) {
        return { stdout: `Haciendo ping a srv-es [${ip}]\nRespuesta desde ${ip}: tiempo<1ms TTL=128` };
      }
      if (ip.endsWith('.3')) {
        return { stdout: 'Request timed out. (100% loss)' };
      }
      return { err: new Error('ping failed') };
    });

    const res = await runManualSweep();
    expect(res).toEqual({ hostsFound: 2, newAlerts: 1 });
    expect(execFileMock).toHaveBeenCalledWith(
      'ping',
      ['-a', '-n', '1', '-w', '1200', '192.168.2.1'],
      expect.objectContaining({ timeout: 6000, windowsHide: true }),
      expect.any(Function),
    );

    const status = getAutoScannerStatus();
    expect(status.running).toBe(false);
    expect(status.lastScanResult).toEqual({ hostsFound: 2, newAlerts: 1 });
    expect(status.lastScanTime).toBeTruthy();
  });

  it('handles sweep errors gracefully without crashing', async () => {
    mockInitDb.mockRejectedValueOnce(new Error('DB offline'));
    const res = await runManualSweep();
    expect(res).toEqual({ hostsFound: 0, newAlerts: 0 });
  });

  it('prevents concurrent manual sweeps while one is running', async () => {
    let releaseDb!: () => void;
    mockInitDb.mockImplementationOnce(() => new Promise<void>((resolve) => { releaseDb = resolve; }) as never);
    mockPingResponse(() => ({ err: new Error('offline') }));
    mockGenAlerts.mockReturnValue([]);

    const first = runManualSweep();
    expect(getAutoScannerStatus().running).toBe(true);

    const concurrent = await runManualSweep();
    expect(concurrent).toEqual({ hostsFound: 0, newAlerts: 0 });

    releaseDb();
    await first;
    expect(getAutoScannerStatus().running).toBe(false);
  });

  it('starts, restarts, runs scheduled ticks, skips overlapping ticks, and stops cleanly', async () => {
    vi.useFakeTimers();
    mockPingResponse(() => ({ err: new Error('offline') }));
    mockGenAlerts.mockReturnValue([]);

    startAutoScanner(60000, '10.10.0');
    expect(getAutoScannerStatus()).toMatchObject({
      enabled: true,
      intervalMinutes: 1,
      subnet: '10.10.0',
    });

    // Restarting while active invokes stopAutoScanner first
    startAutoScanner(120000, '10.20.0');
    expect(getAutoScannerStatus().subnet).toBe('10.20.0');

    // Let initial promise settle
    await vi.advanceTimersByTimeAsync(10);
    expect(getAutoScannerStatus().running).toBe(false);

    // Trigger interval tick
    await vi.advanceTimersByTimeAsync(120000);
    expect(getAutoScannerStatus().lastScanResult).toEqual({ hostsFound: 0, newAlerts: 0 });

    // Trigger overlapping tick while sweep is blocked on initDatabase
    let releaseTick!: () => void;
    mockInitDb.mockImplementationOnce(() => new Promise<void>((resolve) => { releaseTick = resolve; }) as never);
    const tickRun = vi.advanceTimersByTimeAsync(120000);
    await vi.advanceTimersByTimeAsync(120000); // second tick should skip while running
    releaseTick();
    await tickRun;

    stopAutoScanner();
    expect(getAutoScannerStatus().enabled).toBe(false);
  });
});
