import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/db', () => ({
  getAllDevices: vi.fn(),
}));

import { diffScanResults, generateAlerts, type ScanHost, type NetworkDiffResult } from '../network-diff';
import { getAllDevices } from '@/lib/db';

const mockGetAllDevices = vi.mocked(getAllDevices);

describe('network-diff', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('diffScanResults', () => {
    it('detects new, changed (OS, ports, vendor), and recently gone devices', async () => {
      const recentIso = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
      const staleIso = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();

      mockGetAllDevices.mockResolvedValueOnce([
        {
          ip: '192.168.2.10',
          name: 'srv-app',
          status: 'Online',
          hostname: 'srv-app.local',
          mac_address: 'AA:BB:CC:DD:EE:01',
          vendor: 'Dell',
          open_ports: '80,443',
          os_fingerprint: 'Linux 5.x',
          device_type: 'Server',
          last_seen: recentIso,
        },
        {
          ip: '192.168.2.20',
          name: 'printer-01',
          status: 'Online',
          hostname: 'printer-01',
          mac_address: null,
          vendor: 'HP',
          open_ports: '9100',
          os_fingerprint: null,
          device_type: 'Printer',
          last_seen: recentIso,
        },
        {
          ip: '192.168.2.30',
          name: 'old-box',
          status: 'Online',
          hostname: null,
          mac_address: null,
          vendor: null,
          open_ports: null,
          os_fingerprint: null,
          device_type: 'Unknown',
          last_seen: staleIso,
        },
        {
          ip: '192.168.2.40',
          name: 'offline-pc',
          status: 'Offline',
          hostname: null,
          mac_address: null,
          vendor: null,
          open_ports: null,
          os_fingerprint: null,
          device_type: 'PC',
          last_seen: recentIso,
        },
      ] as never);

      const scan: ScanHost[] = [
        {
          ip: '192.168.2.10',
          status: 'Online',
          latency: 2,
          hostname: 'srv-app.local',
          ttl: 64,
          vendor: 'HP',
          openPorts: [80, 443, 22],
          osFingerprint: 'Linux 6.x',
        },
        {
          ip: '192.168.2.99',
          status: 'Online',
          latency: 5,
          hostname: 'rogue-host',
          ttl: 128,
          mac: '11:22:33:44:55:66',
          vendor: 'Apple',
          openPorts: [22, 80],
          osFingerprint: 'macOS',
          deviceType: 'Workstation',
        },
        {
          ip: '192.168.2.100',
          status: 'Offline',
          latency: 0,
          hostname: null,
          ttl: null,
        },
      ];

      const diff = await diffScanResults(scan);

      expect(diff.newDevices).toHaveLength(1);
      expect(diff.newDevices[0]).toMatchObject({ ip: '192.168.2.99', hostname: 'rogue-host', vendor: 'Apple' });

      expect(diff.changedDevices).toHaveLength(1);
      expect(diff.changedDevices[0].changes.map(c => c.field)).toEqual([
        'OS Fingerprint',
        'New Open Ports',
        'Vendor',
      ]);

      expect(diff.goneDevices).toHaveLength(1);
      expect(diff.goneDevices[0].ip).toBe('192.168.2.20');
      expect(diff.timestamp).toBeTruthy();
    });

    it('handles unchanged devices and minimal new device fields', async () => {
      mockGetAllDevices.mockResolvedValueOnce([
        {
          ip: '192.168.2.1',
          name: 'gw',
          status: 'Online',
          hostname: 'gw',
          mac_address: null,
          vendor: 'Fortinet',
          open_ports: '443',
          os_fingerprint: 'FortiOS',
          device_type: 'Firewall',
          last_seen: null,
        },
      ] as never);

      const diff = await diffScanResults([
        { ip: '192.168.2.1', status: 'Online', latency: 1, hostname: 'gw', ttl: 64, vendor: 'Fortinet', openPorts: [443], osFingerprint: 'FortiOS' },
        { ip: '192.168.2.2', status: 'Online', latency: 3, hostname: null, ttl: 64 },
      ]);

      expect(diff.changedDevices).toHaveLength(0);
      expect(diff.goneDevices).toHaveLength(0);
      expect(diff.newDevices[0]).toMatchObject({ ip: '192.168.2.2', mac: null, vendor: null, openPorts: [] });
    });
  });

  describe('generateAlerts', () => {
    it('classifies severities and builds rich messages for new, changed, and gone devices', () => {
      const diff: NetworkDiffResult = {
        timestamp: '2026-11-27T00:00:00.000Z',
        newDevices: [
          {
            ip: '10.0.0.1',
            hostname: 'ssh-box',
            mac: null,
            vendor: 'Dell',
            openPorts: [22, 80, 443, 8080, 8443, 9000],
            osFingerprint: 'Ubuntu',
            deviceType: 'Server',
          },
          {
            ip: '10.0.0.2',
            hostname: null,
            mac: null,
            vendor: 'Cisco',
            openPorts: [80, 443, 8080, 8443, 161],
            osFingerprint: null,
            deviceType: null,
          },
          {
            ip: '10.0.0.3',
            hostname: null,
            mac: null,
            vendor: null,
            openPorts: [80],
            osFingerprint: null,
            deviceType: null,
          },
          {
            ip: '10.0.0.4',
            hostname: null,
            mac: null,
            vendor: null,
            openPorts: [],
            osFingerprint: null,
            deviceType: null,
          },
        ],
        changedDevices: [
          {
            ip: '10.0.0.10',
            name: 'db-srv',
            changes: [{ field: 'New Open Ports', oldValue: '80', newValue: '80,3389' }],
          },
          {
            ip: '10.0.0.11',
            name: 'web-srv',
            changes: [{ field: 'Vendor', oldValue: 'A', newValue: 'B' }],
          },
        ],
        goneDevices: [
          { ip: '10.0.0.20', name: 'cam-01', lastSeen: '2026-11-26T22:00:00.000Z' },
          { ip: '10.0.0.21', name: 'cam-02', lastSeen: null },
        ],
      };

      const alerts = generateAlerts(diff);
      expect(alerts).toHaveLength(8);

      // New devices
      expect(alerts[0]).toMatchObject({ alert_type: 'new_device', severity: 'critical', device_name: 'ssh-box' });
      expect(alerts[0].message).toContain('+1 more');
      expect(alerts[0].message).toContain('OS: Ubuntu');

      expect(alerts[1]).toMatchObject({ alert_type: 'new_device', severity: 'critical', device_name: 'Cisco' });
      expect(alerts[2]).toMatchObject({ alert_type: 'new_device', severity: 'warning', device_name: null });
      expect(alerts[3]).toMatchObject({ alert_type: 'new_device', severity: 'warning', message: 'New device detected at 10.0.0.4' });

      // Changed devices
      expect(alerts[4]).toMatchObject({ alert_type: 'device_changed', severity: 'critical' });
      expect(alerts[5]).toMatchObject({ alert_type: 'device_changed', severity: 'info' });

      // Gone devices
      expect(alerts[6]).toMatchObject({ alert_type: 'device_gone', severity: 'warning' });
      expect(alerts[7].message).toContain('last seen: unknown');
    });
  });
});
