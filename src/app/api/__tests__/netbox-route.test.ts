import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock the netbox-api helpers
vi.mock('@/lib/netbox-api', () => ({
  getDevices: vi.fn(),
  getDevice: vi.fn(),
  searchDevices: vi.fn(),
  getIPAddresses: vi.fn(),
  getPrefixes: vi.fn(),
  getVLANs: vi.fn(),
  getDeviceRoles: vi.fn(),
  getSites: vi.fn(),
  getRegions: vi.fn(),
  createRegion: vi.fn(),
  getSiteGroups: vi.fn(),
  createSiteGroup: vi.fn(),
  getLocations: vi.fn(),
  createLocation: vi.fn(),
  getOverview: vi.fn(),
  testConnection: vi.fn(),
  createDevice: vi.fn(),
  updateDevice: vi.fn(),
}));

// Mock ensureNetBoxSetup from sync/route
vi.mock('../netbox/sync/route', () => ({
  ensureNetBoxSetup: vi.fn().mockResolvedValue({
    siteId: 1,
    defaultTypeId: 2,
    roles: [
      { id: 10, name: 'Server', slug: 'server' },
      { id: 20, name: 'Network', slug: 'network' },
      { id: 99, name: 'Unknown', slug: 'unknown' },
    ],
  }),
}));

import { GET, POST } from '../netbox/route';
import {
  getOverview,
  getDevices,
  getDevice,
  searchDevices,
  getIPAddresses,
  getPrefixes,
  getVLANs,
  getDeviceRoles,
  getSites,
  getRegions,
  createRegion,
  getSiteGroups,
  createSiteGroup,
  getLocations,
  createLocation,
  testConnection,
  createDevice,
  updateDevice,
} from '@/lib/netbox-api';
import { ensureNetBoxSetup } from '../netbox/sync/route';

const mockGetOverview = vi.mocked(getOverview);
const mockGetDevices = vi.mocked(getDevices);
const mockTestConnection = vi.mocked(testConnection);
const mockCreateDevice = vi.mocked(createDevice);

// Mock global fetch
const mockFetch = vi.fn().mockResolvedValue({
  ok: true,
  json: () => Promise.resolve({ id: 100 }),
});
vi.stubGlobal('fetch', mockFetch);

describe('NetBox API Route Handlers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('GET /api/netbox', () => {
    it('returns overview counts by default', async () => {
      mockGetOverview.mockResolvedValueOnce({
        devices: 10,
        ipAddresses: 15,
        prefixes: 2,
        vlans: 5,
        error: null,
      });

      const response = await GET(new Request('http://localhost/api/netbox'));
      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data.devices).toBe(10);
      expect(data.ipAddresses).toBe(15);
      expect(mockGetOverview).toHaveBeenCalled();
    });

    it('returns test connection status', async () => {
      mockTestConnection.mockResolvedValueOnce({
        ok: true,
        version: '3.5.0',
      });

      const response = await GET(new Request('http://localhost/api/netbox?action=test'));
      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data.ok).toBe(true);
      expect(data.version).toBe('3.5.0');
      expect(mockTestConnection).toHaveBeenCalled();
    });
  });

  describe('POST /api/netbox', () => {
    it('creates device via action=create', async () => {
      mockCreateDevice.mockResolvedValueOnce({
        data: { id: 45, name: 'test-device' },
        error: null,
      });

      const response = await POST(
        new Request('http://localhost/api/netbox?action=create', {
          method: 'POST',
          body: JSON.stringify({ name: 'test-device', device_type: 2 }),
          headers: { 'Content-Type': 'application/json' },
        })
      );

      expect(response.status).toBe(201);
      const data = await response.json();
      expect(data.id).toBe(45);
      expect(mockCreateDevice).toHaveBeenCalledWith({ name: 'test-device', device_type: 2 });
    });

    it('returns duplicate check success if device already exists by IP', async () => {
      mockGetDevices.mockResolvedValueOnce({
        data: {
          count: 1,
          results: [
            {
              id: 99,
              name: 'existing-device',
              primary_ip4: { address: '192.168.2.55/24' },
            },
          ],
        },
        error: null,
      });

      const response = await POST(
        new Request('http://localhost/api/netbox?action=sync-device', {
          method: 'POST',
          body: JSON.stringify({ ip: '192.168.2.55', name: 'new-name' }),
          headers: { 'Content-Type': 'application/json' },
        })
      );

      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.alreadyExists).toBe(true);
      expect(data.id).toBe(99);
      expect(mockCreateDevice).not.toHaveBeenCalled();
    });

    it('syncs single device successfully if it does not exist', async () => {
      // No duplicates
      mockGetDevices.mockResolvedValueOnce({
        data: { count: 0, results: [] },
        error: null,
      });

      mockCreateDevice.mockResolvedValueOnce({
        data: { id: 77, name: 'new-device' },
        error: null,
      });

      const response = await POST(
        new Request('http://localhost/api/netbox?action=sync-device', {
          method: 'POST',
          body: JSON.stringify({
            ip: '192.168.2.77',
            name: 'new-device',
            deviceType: 'server',
            vendor: 'Dell',
          }),
          headers: { 'Content-Type': 'application/json' },
        })
      );

      expect(response.status).toBe(201);
      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.created).toBe(true);
      expect(data.id).toBe(77);

      expect(mockCreateDevice).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'new-device',
          role: 10, // Server role maps to id 10
        })
      );
    });

    it('syncs single device with custom roleId and siteId overrides', async () => {
      // No duplicates
      mockGetDevices.mockResolvedValueOnce({
        data: { count: 0, results: [] },
        error: null,
      });

      mockCreateDevice.mockResolvedValueOnce({
        data: { id: 88, name: 'custom-device' },
        error: null,
      });

      const response = await POST(
        new Request('http://localhost/api/netbox?action=sync-device', {
          method: 'POST',
          body: JSON.stringify({
            ip: '192.168.2.88',
            name: 'custom-device',
            roleId: '20',
            siteId: '5',
          }),
          headers: { 'Content-Type': 'application/json' },
        })
      );

      expect(response.status).toBe(201);
      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.created).toBe(true);
      expect(data.id).toBe(88);

      expect(mockCreateDevice).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'custom-device',
          role: 20,
          site: 5,
        })
      );
    });

    it('covers remaining GET endpoints, error branches, and unknown actions', async () => {
      mockGetDevices.mockResolvedValueOnce({ data: { count: 1, results: [{ id: 1 }] } as never, error: null });
      expect((await GET(new Request('http://localhost/api/netbox?action=devices&status=active&role=server&site=hq'))).status).toBe(200);
      mockGetDevices.mockResolvedValueOnce({ data: null, error: 'down' });
      expect(await (await GET(new Request('http://localhost/api/netbox?action=devices'))).json()).toEqual({ devices: [], error: 'down' });

      expect((await GET(new Request('http://localhost/api/netbox?action=device'))).status).toBe(400);
      vi.mocked(getDevice).mockResolvedValueOnce({ data: null, error: 'missing' });
      expect((await GET(new Request('http://localhost/api/netbox?action=device&id=5'))).status).toBe(500);
      vi.mocked(getDevice).mockResolvedValueOnce({ data: { id: 5 } as never, error: null });
      expect(await (await GET(new Request('http://localhost/api/netbox?action=device&id=5'))).json()).toEqual({ id: 5 });

      vi.mocked(getIPAddresses).mockResolvedValueOnce({ data: { count: 1, results: [{ id: 1 }] } as never, error: null });
      vi.mocked(getPrefixes).mockResolvedValueOnce({ data: { count: 1, results: [{ id: 2 }] } as never, error: null });
      expect((await (await GET(new Request('http://localhost/api/netbox?action=ipam'))).json()).ipCount).toBe(1);

      vi.mocked(getVLANs).mockResolvedValueOnce({ data: null, error: 'v err' });
      expect((await (await GET(new Request('http://localhost/api/netbox?action=vlans'))).json()).error).toBe('v err');
      vi.mocked(getVLANs).mockResolvedValueOnce({ data: { count: 1, results: [{ id: 10 }] } as never, error: null });
      expect((await (await GET(new Request('http://localhost/api/netbox?action=vlans'))).json()).count).toBe(1);

      vi.mocked(getDeviceRoles).mockResolvedValueOnce({ data: { count: 0, results: [] } as never, error: null });
      expect((await GET(new Request('http://localhost/api/netbox?action=roles'))).status).toBe(200);
      vi.mocked(getSites).mockResolvedValueOnce({ data: { count: 0, results: [] } as never, error: null });
      expect((await GET(new Request('http://localhost/api/netbox?action=sites'))).status).toBe(200);
      vi.mocked(getRegions).mockResolvedValueOnce({ data: { count: 0, results: [] } as never, error: null });
      expect((await GET(new Request('http://localhost/api/netbox?action=regions'))).status).toBe(200);
      vi.mocked(getSiteGroups).mockResolvedValueOnce({ data: { count: 0, results: [] } as never, error: null });
      expect((await GET(new Request('http://localhost/api/netbox?action=site-groups'))).status).toBe(200);
      vi.mocked(getLocations).mockResolvedValueOnce({ data: { count: 0, results: [] } as never, error: null });
      expect((await GET(new Request('http://localhost/api/netbox?action=locations'))).status).toBe(200);

      expect(await (await GET(new Request('http://localhost/api/netbox?action=search'))).json()).toEqual({ devices: [], count: 0 });
      vi.mocked(searchDevices).mockResolvedValueOnce({ data: { count: 1, results: [{ id: 1 }] } as never, error: null });
      expect((await (await GET(new Request('http://localhost/api/netbox?action=search&q=fw'))).json()).count).toBe(1);

      expect((await GET(new Request('http://localhost/api/netbox?action=bad'))).status).toBe(400);

      mockGetOverview.mockRejectedValueOnce(new Error('unexpected'));
      expect((await GET(new Request('http://localhost/api/netbox'))).status).toBe(500);
    });

    it('covers remaining POST actions, sync-device branches, update, and errors', async () => {
      const post = (qs: string, body: unknown) =>
        POST(new Request(`http://localhost/api/netbox${qs}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }));

      mockCreateDevice.mockResolvedValueOnce({ data: null, error: 'bad' });
      expect((await post('?action=create', {})).status).toBe(500);

      vi.mocked(createRegion).mockResolvedValueOnce({ data: { id: 1, name: 'R', slug: 'r' }, error: null });
      expect((await post('?action=create-region', { name: 'R' })).status).toBe(201);
      vi.mocked(createRegion).mockResolvedValueOnce({ data: null, error: 'err' });
      expect((await post('?action=create-region', {})).status).toBe(500);

      vi.mocked(createSiteGroup).mockResolvedValueOnce({ data: { id: 1, name: 'G', slug: 'g' }, error: null });
      expect((await post('?action=create-site-group', { name: 'G' })).status).toBe(201);
      vi.mocked(createSiteGroup).mockResolvedValueOnce({ data: null, error: 'err' });
      expect((await post('?action=create-site-group', {})).status).toBe(500);

      vi.mocked(createLocation).mockResolvedValueOnce({ data: { id: 1, name: 'L', slug: 'l' }, error: null });
      expect((await post('?action=create-location', { name: 'L' })).status).toBe(201);
      vi.mocked(createLocation).mockResolvedValueOnce({ data: null, error: 'err' });
      expect((await post('?action=create-location', {})).status).toBe(500);

      // sync-device edge cases
      expect((await post('?action=sync-device', {})).status).toBe(400);

      mockGetDevices.mockResolvedValueOnce({ data: { count: 1, results: [{ id: 12, name: 'dup-name' }] } as never, error: null });
      expect((await (await post('?action=sync-device', { ip: '10.0.0.9', name: 'dup-name' })).json()).alreadyExists).toBe(true);

      mockGetDevices.mockResolvedValueOnce({ data: { count: 0, results: [] } as never, error: null });
      vi.mocked(ensureNetBoxSetup).mockResolvedValueOnce({ siteId: 0, defaultTypeId: 0, roles: [], error: 'setup failed' });
      expect((await post('?action=sync-device', { ip: '10.0.0.10' })).status).toBe(500);

      for (const payload of [
        { ip: '10.0.0.11', deviceType: 'switch' },
        { ip: '10.0.0.12', deviceType: 'workstation' },
        { ip: '10.0.0.13', deviceType: 'printer' },
        { ip: '10.0.0.14', deviceType: 'camera' },
        { ip: '10.0.0.15', deviceType: 'phone' },
        { ip: '10.0.0.16', vendor: 'HikVision' },
        { ip: '10.0.0.17', vendor: 'Brother' },
      ]) {
        mockGetDevices.mockResolvedValueOnce({ data: { count: 0, results: [] } as never, error: null });
        mockCreateDevice.mockResolvedValueOnce({ data: { id: 91 } as never, error: null });
        expect((await post('?action=sync-device', payload)).status).toBe(201);
      }

      mockGetDevices.mockResolvedValueOnce({ data: { count: 0, results: [] } as never, error: null });
      mockCreateDevice.mockResolvedValueOnce({ data: null, error: 'create fail' });
      expect((await post('?action=sync-device', { ip: '10.0.0.18' })).status).toBe(500);

      mockGetDevices.mockResolvedValueOnce({ data: { count: 0, results: [] } as never, error: null });
      mockCreateDevice.mockResolvedValueOnce({ data: {} as never, error: null });
      expect((await post('?action=sync-device', { ip: '10.0.0.19' })).status).toBe(500);

      expect((await post('?action=update', {})).status).toBe(400);
      vi.mocked(updateDevice).mockResolvedValueOnce({ data: null, error: 'upd err' });
      expect((await post('?action=update&id=3', { name: 'x' })).status).toBe(500);
      vi.mocked(updateDevice).mockResolvedValueOnce({ data: { id: 3, name: 'x' } as never, error: null });
      expect((await post('?action=update&id=3', { name: 'x' })).status).toBe(200);

      expect((await post('?action=unknown', {})).status).toBe(400);

      mockCreateDevice.mockRejectedValueOnce(new Error('explode'));
      expect((await post('?action=create', {})).status).toBe(500);
    });
  });
});
