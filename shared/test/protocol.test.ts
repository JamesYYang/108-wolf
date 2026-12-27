import { describe, it, expect } from 'vitest';
import { clientMessageSchema } from '../src/protocol';

describe('联机协议客户端消息校验', () => {
  it('接受合法 create/join/action/chat/ask_judge 消息', () => {
    expect(clientMessageSchema.safeParse({ type: 'create_room', boardSize: 9 }).success).toBe(true);
    expect(clientMessageSchema.safeParse({ type: 'join_room', roomCode: '123456' }).success).toBe(true);
    expect(clientMessageSchema.safeParse({
      type: 'action', action: { type: 'wolf_kill', targetSeat: 3 },
    }).success).toBe(true);
    expect(clientMessageSchema.safeParse({ type: 'chat', text: '大家好' }).success).toBe(true);
    expect(clientMessageSchema.safeParse({ type: 'ask_judge', question: '女巫能自救吗' }).success).toBe(true);
  });

  it('拒绝非法板子、越界文本与未知类型', () => {
    expect(clientMessageSchema.safeParse({ type: 'create_room', boardSize: 7 }).success).toBe(false);
    expect(clientMessageSchema.safeParse({ type: 'chat', text: '' }).success).toBe(false);
    expect(clientMessageSchema.safeParse({ type: 'chat', text: 'x'.repeat(301) }).success).toBe(false);
    expect(clientMessageSchema.safeParse({ type: 'hack_seat', seat: 5 }).success).toBe(false);
    expect(clientMessageSchema.safeParse({ type: 'action', action: { type: 'vote' } }).success).toBe(false);
  });

  it('action 内 PlayerAction 各分支按结构严格校验', () => {
    expect(clientMessageSchema.safeParse({ type: 'action', action: { type: 'witch_action', useAntidote: true, poisonTarget: null } }).success).toBe(true);
    expect(clientMessageSchema.safeParse({ type: 'action', action: { type: 'hunter_shoot', targetSeat: null } }).success).toBe(true);
    expect(clientMessageSchema.safeParse({ type: 'action', action: { type: 'wolf_kill', targetSeat: -1 } }).success).toBe(false);
  });
});
