import { describe, it, expect } from 'vitest';
import WebSocket from 'ws';
import type { ServerMessage } from '@wolf/shared';
import { WsServer } from '../src/net/wsServer';
import { FakeLLMClient } from '../src/ai/fakeLLM';

function makeLLM(): FakeLLMClient {
  return new FakeLLMClient(req => {
    if (!req.json) return '公孙胜：贫道开坛作法，诸君且听天命。';
    if (req.user.includes('AI_SPEECH')) return JSON.stringify({ speech: '我是 AI 好汉，大家多多关照。', innerThought: '装好人' });
    if (req.user.includes('AI_VOTE')) return JSON.stringify({ targetSeat: null, innerThought: '先弃票看风向' });
    if (req.user.includes('AI_WOLF_NIGHT')) return JSON.stringify({ chat: '先刀外围', targetSeat: null, innerThought: 'x' });
    if (req.user.includes('AI_WITCH_NIGHT')) return JSON.stringify({ useAntidote: false, poisonTarget: null, innerThought: '忍一手' });
    if (req.user.includes('AI_HUNTER_SHOOT')) return JSON.stringify({ targetSeat: null, innerThought: '不打' });
    return '{}';
  });
}

function connectClient(port: number) {
  const ws = new WebSocket('ws://127.0.0.1:' + port);
  const messages: ServerMessage[] = [];
  ws.on('message', raw => {
    try { messages.push(JSON.parse(String(raw)) as ServerMessage); } catch { /* ignore */ }
  });
  const ready = new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  const send = (obj: unknown) => ws.send(JSON.stringify(obj));
  return { ws, messages, ready, send };
}

describe('WsServer 真实 WebSocket 联机集成测试', () => {
  it('建房/加入/满员拒绝/大厅同步/开局后各自只拿到自己的私密 view', async () => {
    const server = new WsServer({ port: 0, llm: makeLLM(), timers: { nightMs: 4000, speechMs: 4000, voteMs: 4000 }, turnDelayMs: 10, streamDelayMs: 0 });
    const port = await server.start();
    try {
      const c1 = connectClient(port);
      const c2 = connectClient(port);
      await Promise.all([c1.ready, c2.ready]);

      c1.send({ type: 'create_room', boardSize: 6 });
      await viWait(() => c1.messages.some(m => m.type === 'joined' && m.isHost));
      const joined1 = c1.messages.find(m => m.type === 'joined') as Extract<ServerMessage, { type: 'joined' }>;
      const roomCode = joined1.roomCode;

      c2.send({ type: 'join_room', roomCode: '999999' });
      await viWait(() => c2.messages.some(m => m.type === 'error'));

      c2.send({ type: 'join_room', roomCode });
      await viWait(() => c2.messages.some(m => m.type === 'joined'));
      const joined2 = c2.messages.filter(m => m.type === 'joined').pop() as Extract<ServerMessage, { type: 'joined' }>;
      expect(joined2.roomCode).toBe(roomCode);

      await viWait(() => c2.messages.some(m => m.type === 'room_state' && m.members.length >= 2));
      const c1JoinedIdx = c1.messages.findIndex(m => m.type === 'joined');
      const c1StateIdx = c1.messages.findIndex(m => m.type === 'room_state');
      const c2JoinedIdx = c2.messages.findIndex(m => m.type === 'joined');
      const c2StateIdx = c2.messages.findIndex(m => m.type === 'room_state');
      expect(c1JoinedIdx).toBeGreaterThanOrEqual(0);
      expect(c1StateIdx).toBeGreaterThan(c1JoinedIdx);
      expect(c2JoinedIdx).toBeGreaterThanOrEqual(0);
      expect(c2StateIdx).toBeGreaterThan(c2JoinedIdx);
      expect(c2.messages.some(m => m.type === 'room_state' && m.members.length >= 2)).toBe(true);

      const c1ErrCount = c1.messages.filter(m => m.type === 'error').length;
      c1.ws.send('x'.repeat(9000));
      await viWait(() => c1.messages.filter(m => m.type === 'error').length > c1ErrCount);

      const extras = Array.from({ length: 5 }, () => connectClient(port));
      await Promise.all(extras.map(e => e.ready));
      for (let i = 0; i < 4; i++) extras[i].send({ type: 'join_room', roomCode });
      await viWait(() => c1.messages.some(m => m.type === 'room_state' && m.members.length === 6));
      extras[4].send({ type: 'join_room', roomCode });
      await viWait(() => extras[4].messages.some(m => m.type === 'error'));

      c1.send({ type: 'start_game' });
      await viWait(() => {
        return c1.messages.some(m => m.type === 'view') && c2.messages.some(m => m.type === 'view');
      }, 8000);

      const v1 = (c1.messages.filter(m => m.type === 'view').pop() as Extract<ServerMessage, { type: 'view' }>).view;
      const v2 = (c2.messages.filter(m => m.type === 'view').pop() as Extract<ServerMessage, { type: 'view' }>).view;
      expect(v1.seatId).not.toBe(v2.seatId);
      expect(v1.seats).toHaveLength(6);
      for (const v of [v1, v2]) {
        const seatsJson = JSON.stringify(v.seats);
        expect(seatsJson).not.toContain('"role"');
        expect(seatsJson).not.toContain('"isHuman"');
        expect(seatsJson).not.toContain('"playerId"');
      }
      expect(v1.me.role).toBeTruthy();

      c1.send({ type: 'action', action: { type: 'vote', targetSeat: 999999 } });
      const token2 = joined2.playerToken;
      c2.ws.close();
      const c2b = connectClient(port);
      await c2b.ready;
      c2b.send({ type: 'reconnect', roomCode, playerToken: token2 });
      await viWait(() => c2b.messages.some(m => m.type === 'view' && m.view.seatId === v2.seatId), 8000);

      extras.forEach(e => e.ws.close());
      c1.ws.close(); c2b.ws.close();
    } finally {
      await server.close();
    }
  }, 20000);
});

async function viWait(cond: () => boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error('viWait 超时');
    await new Promise(r => setTimeout(r, 30));
  }
}
