import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/lib/librenms-api', () => ({
  getDevices: vi.fn(),
}));

vi.mock('@/lib/netbox-api', () => ({
  getDevices: vi.fn(),
  createDevice: vi.fn(),
  getDeviceRoles: vi.fn(),
  getDeviceTypes: vi.fn(),
  getSites: vi.fn(),
  getManufacturers: vi.fn(),
  createIPAddress: vi.fn(),
}));

import { POST, ensureNetBoxSetup } from '../netbox/sync/route';
import { getDevices as getLibreNMSDevices } from '@/lib/librenms-api';
import {
  getDevices as getNetBoxDevices,
  createDevice,
  getDeviceRoles,
  getDeviceTypes,
  getSites,
  getManufacturers,
  createIPAddress,
} from '@/lib/netbox-api';

const FULL_ROLES = [
  { id: 1, name: 'Server', slug: 'server' },
  { id: 2, name: 'Network', slug: 'network' },
  { id: 3, name: 'Printer', slug: 'printer' },
  { id: 4, name: 'Workstation', slug: 'workstation' },
  { id: 5, name: 'IP Phone', slug: 'ip-phone' },
  { id: 6, name: 'Access Point', slug: 'access-point' },
  { id: 7, name: 'Firewall', slug: 'firewall' },
  { id: 8, name: 'Surveillance', slug: 'surveillance' },
  { id: 9, name: 'Unknown', slug: 'unknown' },
];

describe('/api/netbox/sync', () => {
  const mockFetch = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', mockFetch);
    mockFetch.mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue({ id: 99, name: 'Auto', slug: 'auto', results: [] }),
      text: vi.fn().mockResolvedValue('ok'),
    });
    vi.mocked(getSites).mockResolvedValue({ data: { count: 1, next: null, previous: null, results: [{ id: 1, name: 'HQ', slug: 'hq', status: { value: 'active' }, device_count: 0 }] }, error: null });
    vi.mocked(getManufacturers).mockResolvedValue({ data: { count: 1, next: null, previous: null, results: [{ id: 1, name: 'Generic', slug: 'generic', devicetype_count: 1 }] }, error: null });
    vi.mocked(getDeviceTypes).mockResolvedValue({ data: { count: 1, next: null, previous: null, results: [{ id: 1, display: 'Network Device', manufacturer: { name: 'Generic' }, model: 'Network Device' }] }, error: null });
    vi.mocked(getDeviceRoles).mockResolvedValue({ data: { count: FULL_ROLES.length, next: null, previous: null, results: FULL_ROLES as never }, error: null });
    vi.mocked(createIPAddress).mockResolvedValue({ data: { id: 1 } as never, error: null });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns 502 on LibreNMS failure and 404 when no devices exist', async () => {
    vi.mocked(getLibreNMSDevices).mockResolvedValueOnce({ data: null, error: 'timeout' });
    expect((await POST(new Request('http://localhost/api/netbox/sync', { method: 'POST' }))).status).toBe(502);

    vi.mocked(getLibreNMSDevices).mockResolvedValueOnce({ data: { devices: [] } as never, error: null });
    expect((await POST(new Request('http://localhost/api/netbox/sync', { method: 'POST' }))).status).toBe(404);
  });

  it('syncs diverse devices across role heuristics, skips duplicates, and handles per-device errors', async () => {
    vi.mocked(getLibreNMSDevices).mockResolvedValueOnce({
      data: {
        devices: [
          { device_id: 1, hostname: 'dup-fw', ip: '192.168.2.1', os: 'fortios', status: 1 },
          { device_id: 2, hostname: 'cam-nvr', ip: '192.168.2.2', os: 'hikvision-nvr', status: 1 },
          { device_id: 3, hostname: 'gs-sw', ip: '192.168.2.3', os: 'grandstream-sw', status: 1 },
          { device_id: 4, hostname: 'oc-rtr', ip: '192.168.2.4', os: 'ocnos', status: 1 },
          { device_id: 5, hostname: 't-srv', ip: '192.168.2.5', type: 'server', status: 1 },
          { device_id: 6, hostname: 't-ws', ip: '192.168.2.6', type: 'workstation', status: 0 },
          { device_id: 7, hostname: 't-net', ip: '192.168.2.7', type: 'network', status: 1 },
          { device_id: 8, hostname: 't-ap', ip: '192.168.2.8', type: 'wireless', status: 1 },
          { device_id: 9, hostname: 't-prn', ip: '192.168.2.9', type: 'printer', status: 1 },
          { device_id: 10, hostname: 't-pwr', ip: '192.168.2.10', type: 'power', status: 1 },
          { device_id: 11, hostname: 'cisco-1', ip: '192.168.2.11', os: 'cisco', status: 1 },
          { device_id: 12, hostname: 'unifi-1', ip: '192.168.2.12', os: 'unifi', status: 1 },
          { device_id: 13, hostname: 'ricoh-1', ip: '192.168.2.13', os: 'ricoh', status: 1 },
          { device_id: 14, hostname: 'srv-dc01', ip: '192.168.2.14', os: 'windows', status: 1 },
          { device_id: 15, hostname: 'pc-sales', ip: '192.168.2.15', os: 'windows', status: 1 },
          { device_id: 16, hostname: 'lnx-01', ip: '192.168.2.16', os: 'linux', status: 1 },
          { device_id: 17, hostname: 'sip-01', ip: '192.168.2.17', os: 'yealink', status: 1 },
          { device_id: 18, hostname: 'ping-01', ip: '192.168.2.18', os: 'ping', status: 1 },
          { device_id: 19, hostname: 'other-01', ip: '192.168.2.19', os: 'custom-os', status: 1 },
          { device_id: 20, hostname: 'err-api', ip: '192.168.2.20', os: 'linux', status: 1 },
          { device_id: 21, hostname: 'err-throw', ip: '192.168.2.21', os: 'linux', status: 1 },
        ],
      } as never,
      error: null,
    });

    vi.mocked(getNetBoxDevices).mockResolvedValueOnce({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [{ id: 50, name: 'dup-fw', primary_ip4: { id: 1, address: '192.168.2.1/24' } } as never],
      },
      error: null,
    });

    vi.mocked(createDevice).mockImplementation(async (body) => {
      if (body.name === 'err-api') return { data: null, error: 'validation error' };
      if (body.name === 'err-throw') throw new Error('socket reset');
      return { data: { id: 200 } as never, error: null };
    });

    const res = await POST(new Request('http://localhost/api/netbox/sync', { method: 'POST' }));
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.skipped).toBe(1);
    expect(data.created).toBe(18);
    expect(data.errors).toBe(2);
  });

  it('supports force re-sync deletion and role/os filtering', async () => {
    vi.mocked(getLibreNMSDevices).mockResolvedValueOnce({
      data: {
        devices: [
          { device_id: 1, hostname: 'srv-1', ip: '192.168.2.10', os: 'linux', status: 1 },
          { device_id: 2, hostname: 'fw-1', ip: '192.168.2.1', os: 'fortios', status: 1 },
        ],
      } as never,
      error: null,
    });
    vi.mocked(getNetBoxDevices).mockResolvedValueOnce({
      data: { count: 1, next: null, previous: null, results: [{ id: 10, name: 'srv-1' } as never] },
      error: null,
    });
    mockFetch.mockImplementation(async (url: string) => {
      if (String(url).includes('/ipam/ip-addresses/?limit=500')) {
        return { ok: true, json: vi.fn().mockResolvedValue({ results: [{ id: 77 }] }) };
      }
      return { ok: true, json: vi.fn().mockResolvedValue({ id: 1 }), text: vi.fn().mockResolvedValue('ok') };
    });
    vi.mocked(createDevice).mockResolvedValue({ data: { id: 300 } as never, error: null });

    const res = await POST(new Request('http://localhost/api/netbox/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ force: true, roles: ['server'], os: ['linux'] }),
    }));
    const data = await res.json();
    expect(data.total).toBe(1);
    expect(data.created).toBe(1);
  });

  it('creates missing site, manufacturer, device type, and roles in ensureNetBoxSetup and handles failures', async () => {
    vi.mocked(getSites).mockResolvedValueOnce({ data: { count: 0, next: null, previous: null, results: [] }, error: null });
    vi.mocked(getManufacturers).mockResolvedValueOnce({ data: { count: 0, next: null, previous: null, results: [] }, error: null });
    vi.mocked(getDeviceTypes).mockResolvedValueOnce({ data: { count: 0, next: null, previous: null, results: [] }, error: null });
    vi.mocked(getDeviceRoles).mockResolvedValueOnce({ data: { count: 0, next: null, previous: null, results: [] }, error: null });

    const okSetup = await ensureNetBoxSetup();
    expect(okSetup.error).toBeUndefined();
    expect(okSetup.siteId).toBe(99);
    expect(okSetup.roles.length).toBe(9);

    // Site creation error
    vi.mocked(getSites).mockResolvedValueOnce({ data: { count: 0, next: null, previous: null, results: [] }, error: null });
    mockFetch.mockResolvedValueOnce({ ok: false, text: vi.fn().mockResolvedValue('site err') });
    expect((await ensureNetBoxSetup()).error).toContain('Failed to create site');

    // Manufacturer creation error
    vi.mocked(getManufacturers).mockResolvedValueOnce({ data: { count: 0, next: null, previous: null, results: [] }, error: null });
    mockFetch.mockResolvedValueOnce({ ok: false, text: vi.fn().mockResolvedValue('mfg err') });
    expect((await ensureNetBoxSetup()).error).toContain('Failed to create manufacturer');

    // Device type creation error
    vi.mocked(getDeviceTypes).mockResolvedValueOnce({ data: { count: 0, next: null, previous: null, results: [] }, error: null });
    mockFetch.mockResolvedValueOnce({ ok: false, text: vi.fn().mockResolvedValue('type err') });
    expect((await ensureNetBoxSetup()).error).toContain('Failed to create device type');

    // Propagates setup error via POST -> 500
    vi.mocked(getLibreNMSDevices).mockResolvedValueOnce({ data: { devices: [{ device_id: 1, hostname: 'h1', ip: '10.0.0.1' }] } as never, error: null });
    vi.mocked(getNetBoxDevices).mockResolvedValueOnce({ data: { count: 0, next: null, previous: null, results: [] }, error: null });
    vi.mocked(getSites).mockResolvedValueOnce({ data: { count: 0, next: null, previous: null, results: [] }, error: null });
    mockFetch.mockResolvedValueOnce({ ok: false, text: vi.fn().mockResolvedValue('denied') });
    expect((await POST(new Request('http://localhost/api/netbox/sync', { method: 'POST' }))).status).toBe(500);

    // Top-level exception -> 500
    vi.mocked(getLibreNMSDevices).mockRejectedValueOnce(new Error('fatal'));
    expect((await POST(new Request('http://localhost/api/netbox/sync', { method: 'POST' }))).status).toBe(500);
  });
});
