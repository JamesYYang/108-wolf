import { describe, it, expect } from 'vitest';
import { getWsUrl } from '../src/hooks/useWolfSocket';

describe('getWsUrl', () => {
  it('按协议与主机拼出 /ws 地址', () => {
    expect(getWsUrl({ protocol: 'http:', host: 'localhost:5173' })).toBe('ws://localhost:5173/ws');
    expect(getWsUrl({ protocol: 'https:', host: 'example.com' })).toBe('wss://example.com/ws');
  });
});
