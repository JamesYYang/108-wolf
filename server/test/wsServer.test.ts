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

  it('request_speech_hint 经 WebSocket 路由只回给请求者本人', async () => {
    const llm = new FakeLLMClient(req => {
      if (!req.json) return '法官提示';
      if (req.user.includes('AI_SPEECH_HINT')) return JSON.stringify({ speech: '这条走 ws 回来啦' });
      if (req.user.includes('AI_SPEECH')) return JSON.stringify({ speech: 'AI 先过一轮', innerThought: 'x' });
      if (req.user.includes('AI_WOLF_NIGHT')) return JSON.stringify({ chat: '刀吧', targetSeat: 2, innerThought: 'x' });
      if (req.user.includes('AI_WITCH_NIGHT')) return JSON.stringify({ useAntidote: false, poisonTarget: null, innerThought: 'x' });
      if (req.user.includes('AI_HUNTER_SHOOT')) return JSON.stringify({ targetSeat: null, innerThought: 'x' });
      if (req.user.includes('AI_SEER_NIGHT')) return JSON.stringify({ targetSeat: 2, innerThought: 'x' });
      return '{}';
    });
    const server = new WsServer({ port: 0, llm, timers: { nightMs: 60000, speechMs: 60000, voteMs: 60000, freeTalkMs: 60000 }, turnDelayMs: 0, streamDelayMs: 0 });
    const port = await server.start();
    const c1 = connectClient(port);
    let stopped = false;
    let drive: ReturnType<typeof setInterval> | undefined;
    try {
      await c1.ready;
      // 每收到自己的 view 自动推进夜间/投票，轮到本人正式发言则停住
      drive = setInterval(() => {
        if (stopped) return;
        const vs = c1.messages.filter(m => m.type === 'view') as Extract<ServerMessage, { type: 'view' }>[];
        const v = vs[vs.length - 1]?.view;
        if (!v) return;
        const others = v.seats.filter(s => s.alive && s.seat !== v.seatId).map(s => s.seat);
        if (v.phase === 'NIGHT_WOLF' && v.me.role === 'wolf' && v.me.alive && !Object.prototype.hasOwnProperty.call(v.me.wolfVotes || {}, v.seatId)) {
          const pool = others.filter(x => !(v.me.wolfMates || []).includes(x));
          if (pool.length) c1.send({ type: 'action', action: { type: 'wolf_kill', targetSeat: pool[0] } });
        } else if (v.phase === 'NIGHT_SEER' && v.me.role === 'seer' && v.me.alive) {
          c1.send({ type: 'action', action: { type: 'seer_check', targetSeat: others[0] } });
        } else if (v.phase === 'NIGHT_WITCH' && v.me.role === 'witch' && v.me.alive) {
          c1.send({ type: 'action', action: { type: 'witch_action', useAntidote: false, poisonTarget: null } });
        } else if (v.phase === 'HUNTER_SHOOT' && v.me.canShoot) {
          c1.send({ type: 'action', action: { type: 'hunter_shoot', targetSeat: null } });
        } else if (v.phase === 'VOTING' && v.me.alive && !v.me.myVoteSubmitted && (!v.pkCandidates.length || !v.pkCandidates.includes(v.seatId))) {
          c1.send({ type: 'action', action: { type: 'vote', targetSeat: null } });
        }
      }, 80);

      c1.send({ type: 'create_room', boardSize: 6 });
      await viWait(() => c1.messages.some(m => m.type === 'joined'));
      c1.send({ type: 'start_game' });
      await viWait(() => {
        const vs = c1.messages.filter(m => m.type === 'view') as Extract<ServerMessage, { type: 'view' }>[];
        const v = vs[vs.length - 1]?.view;
        return Boolean(v && (v.phase === 'DAY_SPEECH' || v.phase === 'PK_SPEECH' || v.phase === 'LAST_WORDS') && v.currentSpeakerSeat === v.seatId);
      }, 15000);
      stopped = true;
      clearInterval(drive);
      await new Promise(r => setTimeout(r, 100));

      c1.send({ type: 'request_speech_hint', reqId: 'ws-r1', tone: null });
      await viWait(() => c1.messages.some(m => m.type === 'speech_hint' && m.reqId === 'ws-r1'), 10000);
      const hint = c1.messages.find(m => m.type === 'speech_hint') as Extract<ServerMessage, { type: 'speech_hint' }>;
      expect(hint.text).toBe('这条走 ws 回来啦');
    } finally {
      stopped = true;
      if (drive) clearInterval(drive);
      c1.ws.close();
      await server.close();
    }
  }, 30000);
});

async function viWait(cond: () => boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error('viWait 超时');
    await new Promise(r => setTimeout(r, 30));
  }
}
