import { describe, it, expect, vi, beforeEach } from 'vitest';

const { createMockDgramSocket } = vi.hoisted(() => {
  const createMockDgramSocket = () => {
    const handlers: Record<string, Function[]> = {};
    return {
      on: vi.fn((event: string, handler: Function) => {
        if (!handlers[event]) handlers[event] = [];
        handlers[event].push(handler);
        return undefined;
      }),
      bind: vi.fn((cb: Function) => { setTimeout(() => cb(), 0); }),
      addMembership: vi.fn(),
      setMulticastTTL: vi.fn(),
      send: vi.fn(),
      close: vi.fn(),
      _emit: (event: string, ...args: unknown[]) => {
        handlers[event]?.forEach(h => h(...args));
      },
    };
  };
  return { createMockDgramSocket };
});

let mockSocket: ReturnType<typeof createMockDgramSocket>;
vi.mock('dgram', () => ({
  createSocket: vi.fn(() => {
    mockSocket = createMockDgramSocket();
    return mockSocket;
  }),
  default: {
    createSocket: vi.fn(() => {
      mockSocket = createMockDgramSocket();
      return mockSocket;
    }),
  },
}));

import { discoverMDNS } from '@/lib/mdns-discovery';

describe('Wave 3 mDNS pointer loop protection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('terminates without hanging on a self-referencing DNS compression pointer', async () => {
    const header = Buffer.alloc(12);
    header.writeUInt16BE(0x8400, 2);
    header.writeUInt16BE(1, 6); // 1 answer
    // Offset 12 points back to offset 12 (0xC00C infinite cycle)
    const ptrCycle = Buffer.from([0xC0, 0x0C, 0x00, 0x0C, 0x00, 0x01, 0, 0, 0, 10, 0, 2, 0xC0, 0x0C]);
    const packet = Buffer.concat([header, ptrCycle]);

    const promise = discoverMDNS(20);
    await new Promise(r => setTimeout(r, 5));
    mockSocket._emit('message', packet, { address: '192.168.2.50' });
    const services = await promise;
    expect(Array.isArray(services)).toBe(true);
  });
});
