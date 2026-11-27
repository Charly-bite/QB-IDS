import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  getDevices,
  getDevice,
  createDevice,
  updateDevice,
  deleteDevice,
  searchDevices,
  getIPAddresses,
  getPrefixes,
  getVLANs,
  createIPAddress,
  getDeviceTypes,
  getDeviceRoles,
  getSites,
  getRegions,
  createRegion,
  getSiteGroups,
  createSiteGroup,
  getLocations,
  createLocation,
  getManufacturers,
  getOverview,
  testConnection,
} from '../netbox-api';

describe('netbox-api', () => {
  const origUrl = process.env.NETBOX_API_URL;
  const origToken = process.env.NETBOX_API_TOKEN;
  const mockFetch = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NETBOX_API_URL = 'http://netbox.test/api';
    process.env.NETBOX_API_TOKEN = 'secret-token';
    vi.stubGlobal('fetch', mockFetch);
  });

  afterEach(() => {
    if (origUrl === undefined) delete process.env.NETBOX_API_URL;
    else process.env.NETBOX_API_URL = origUrl;
    if (origToken === undefined) delete process.env.NETBOX_API_TOKEN;
    else process.env.NETBOX_API_TOKEN = origToken;
    vi.unstubAllGlobals();
  });

  const okJson = (payload: unknown) => ({
    ok: true,
    status: 200,
    json: vi.fn().mockResolvedValue(payload),
    text: vi.fn().mockResolvedValue(JSON.stringify(payload)),
  });

  it('returns error immediately when NETBOX_API_TOKEN is missing', async () => {
    delete process.env.NETBOX_API_TOKEN;
    delete process.env.NETBOX_API_URL;
    const res = await getDevices();
    expect(res.data).toBeNull();
    expect(res.error).toContain('NETBOX_API_TOKEN not configured');
    expect(mockFetch).not.toHaveBeenCalled();

    const conn = await testConnection();
    expect(conn).toEqual({ ok: false, error: 'NETBOX_API_TOKEN not configured' });
  });

  it('executes device CRUD and search endpoints', async () => {
    mockFetch
      .mockResolvedValueOnce(okJson({ count: 1, results: [{ id: 1 }] }))
      .mockResolvedValueOnce(okJson({ count: 1, results: [{ id: 1 }] }))
      .mockResolvedValueOnce(okJson({ id: 5, name: 'sw-core' }))
      .mockResolvedValueOnce(okJson({ id: 6, name: 'fw-01' }))
      .mockResolvedValueOnce(okJson({ id: 6, name: 'fw-01-upd' }))
      .mockResolvedValueOnce(okJson({}))
      .mockResolvedValueOnce(okJson({ count: 1, results: [{ id: 5 }] }));

    expect((await getDevices()).data?.count).toBe(1);
    expect((await getDevices({ site: 'hq' })).data?.count).toBe(1);
    expect(mockFetch).toHaveBeenNthCalledWith(
      2,
      'http://netbox.test/api/dcim/devices/?limit=500&site=hq',
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Token secret-token' }) })
    );
    expect((await getDevice(5)).data?.name).toBe('sw-core');
    expect((await createDevice({ name: 'fw-01' })).data?.id).toBe(6);
    expect((await updateDevice(6, { name: 'fw-01-upd' })).data?.name).toBe('fw-01-upd');
    expect((await deleteDevice(6)).error).toBeNull();
    expect((await searchDevices('sw core')).data?.count).toBe(1);
    expect(mockFetch).toHaveBeenLastCalledWith(
      'http://netbox.test/api/dcim/devices/?q=sw%20core&limit=50',
      expect.any(Object)
    );
  });

  it('executes IPAM and DCIM metadata endpoints', async () => {
    mockFetch.mockImplementation(() => Promise.resolve(okJson({ count: 2, results: [] })));

    expect((await getIPAddresses()).data?.count).toBe(2);
    expect((await getIPAddresses({ status: 'active' })).data?.count).toBe(2);
    expect((await getPrefixes()).data?.count).toBe(2);
    expect((await getVLANs()).data?.count).toBe(2);
    expect((await createIPAddress({ address: '10.0.0.5/24' })).error).toBeNull();
    expect((await getDeviceTypes()).data?.count).toBe(2);
    expect((await getDeviceRoles()).data?.count).toBe(2);
    expect((await getSites()).data?.count).toBe(2);
    expect((await getRegions()).data?.count).toBe(2);
    expect((await createRegion({ name: 'Jalisco', slug: 'jalisco' })).error).toBeNull();
    expect((await getSiteGroups()).data?.count).toBe(2);
    expect((await createSiteGroup({ name: 'Plants', slug: 'plants' })).error).toBeNull();
    expect((await getLocations()).data?.count).toBe(2);
    expect((await createLocation({ name: 'Rack1', slug: 'rack1' })).error).toBeNull();
    expect((await getManufacturers()).data?.count).toBe(2);
  });

  it('aggregates getOverview counts and propagates partial errors', async () => {
    mockFetch
      .mockResolvedValueOnce(okJson({ count: 10, results: [] }))
      .mockResolvedValueOnce(okJson({ count: 20, results: [] }))
      .mockResolvedValueOnce(okJson({ count: 3, results: [] }))
      .mockResolvedValueOnce(okJson({ count: 4, results: [] }));

    expect(await getOverview()).toEqual({
      devices: 10,
      ipAddresses: 20,
      prefixes: 3,
      vlans: 4,
      error: null,
    });

    mockFetch
      .mockResolvedValueOnce(okJson({ count: 10, results: [] }))
      .mockResolvedValueOnce({ ok: false, status: 403, text: vi.fn().mockResolvedValue('Forbidden') })
      .mockResolvedValueOnce(okJson({ count: 3, results: [] }))
      .mockResolvedValueOnce(okJson({ count: 4, results: [] }));

    const partial = await getOverview();
    expect(partial.ipAddresses).toBe(0);
    expect(partial.error).toContain('NetBox API 403');
  });

  it('handles HTTP failures, timeouts, and network exceptions', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 500,
      text: vi.fn().mockRejectedValue(new Error('read fail')),
    });
    expect((await getSites()).error).toBe('NetBox API 500: ');

    const abortErr = new Error('timeout');
    abortErr.name = 'AbortError';
    mockFetch.mockRejectedValueOnce(abortErr);
    expect((await getSites()).error).toBe('NetBox API request timed out');

    mockFetch.mockRejectedValueOnce(new Error('EHOSTUNREACH'));
    expect((await getSites()).error).toContain('EHOSTUNREACH');

    mockFetch.mockRejectedValueOnce('weird');
    expect((await getSites()).error).toContain('weird');
  });

  it('tests NetBox /status/ connection across all paths', async () => {
    mockFetch.mockResolvedValueOnce(okJson({ 'netbox-version': '4.1.0' }));
    expect(await testConnection()).toEqual({ ok: true, version: '4.1.0' });

    mockFetch.mockResolvedValueOnce(okJson({}));
    expect(await testConnection()).toEqual({ ok: true, version: 'unknown' });

    mockFetch.mockResolvedValueOnce({ ok: false, status: 401 });
    expect(await testConnection()).toEqual({ ok: false, error: 'HTTP 401' });

    mockFetch.mockRejectedValueOnce(new Error('socket closed'));
    expect(await testConnection()).toEqual({ ok: false, error: 'socket closed' });

    mockFetch.mockRejectedValueOnce('string err');
    expect(await testConnection()).toEqual({ ok: false, error: 'Connection failed' });
  });
});
