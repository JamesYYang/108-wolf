import { describe, it, expect } from 'vitest';
import { getWsUrl, shouldAutoReconnect, readUrlRoomCode } from '../src/hooks/useWolfSocket';

describe('getWsUrl', () => {
  it('按协议与主机拼出 /ws 地址', () => {
    expect(getWsUrl({ protocol: 'http:', host: 'localhost:5173' })).toBe('ws://localhost:5173/ws');
    expect(getWsUrl({ protocol: 'https:', host: 'example.com' })).toBe('wss://example.com/ws');
  });
});

describe('readUrlRoomCode / shouldAutoReconnect（URL 房号优先于旧 sessionStorage）', () => {
  it('readUrlRoomCode 解析非空 room 参数，空值或缺失返回 null', () => {
    expect(readUrlRoomCode('?room=222222')).toBe('222222');
    expect(readUrlRoomCode('?foo=1&room=333333')).toBe('333333');
    expect(readUrlRoomCode('room=444444')).toBe('444444');
    expect(readUrlRoomCode('?room=')).toBeNull();
    expect(readUrlRoomCode('?foo=1')).toBeNull();
    expect(readUrlRoomCode('')).toBeNull();
  });

  it('shouldAutoReconnect 仅在无冲突 URL 房号且有有效旧凭证时返回 true', () => {
    expect(shouldAutoReconnect('111111', 'tok-12345678', null)).toBe(true);
    expect(shouldAutoReconnect('111111', 'tok-12345678', '')).toBe(true);
    expect(shouldAutoReconnect('111111', 'tok-12345678', '111111')).toBe(true);
    // 邀请链接指向房 B，旧凭证是房 A：拒绝自动重连
    expect(shouldAutoReconnect('111111', 'tok-12345678', '222222')).toBe(false);
    expect(shouldAutoReconnect(null, 'tok-12345678', null)).toBe(false);
    expect(shouldAutoReconnect('', 'tok-12345678', null)).toBe(false);
    expect(shouldAutoReconnect('111111', null, null)).toBe(false);
    expect(shouldAutoReconnect('111111', 'short', null)).toBe(false);
  });
});
