import { describe, it, expect, vi } from 'vitest';
import type { PlayerAction, PlayerView, ServerMessage } from '@wolf/shared';
import { FakeLLMClient } from '../src/ai/fakeLLM';
import { GameSession } from '../src/session/gameSession';
import { createRng } from '../src/engine/random';
import type { GameEngine } from '../src/engine/GameEngine';

function extractArr(user: string, label: string): number[] {
  const m = new RegExp(label + '=(\\[[^\\]]*\\])').exec(user);
  return m ? JSON.parse(m[1]) : [];
}

function smartFakeLLM(): FakeLLMClient {
  return new FakeLLMClient(req => {
    if (!req.json) {
      if (req.user.includes('REFEREE_RULE_QA')) return '女巫解药与毒药同夜只能用一样，且不可自救。';
      if (req.user.includes('AI_MEMORY')) return '继续观察3号与5号的发言。';
      return '贫道夜观天象，今夜星象变幻莫测，诸君且各安天命。';
    }
    const u = req.user;
    const alive = extractArr(u, '存活座位');
    const mates = extractArr(u, '狼队友');
    const pk = extractArr(u, 'PK候选');
    const selfMatch = /你是座位 (\d+) 号玩家/.exec(req.system || '');
    const self = selfMatch ? Number(selfMatch[1]) : 0;
    const nonWolfPool = alive.filter(x => x !== self && !mates.includes(x));
    const otherAlive = alive.filter(x => x !== self);

    if (u.includes('AI_WOLF_NIGHT')) {
      return JSON.stringify({ chat: '我看今晚就整那个好欺负的', targetSeat: nonWolfPool[0] ?? alive[0], innerThought: '趁乱先刀一个' });
    }
    if (u.includes('AI_SEER_NIGHT')) return JSON.stringify({ targetSeat: otherAlive[0], innerThought: '验一下看看' });
    if (u.includes('AI_WITCH_NIGHT')) return JSON.stringify({ useAntidote: false, poisonTarget: null, innerThought: '药先留着' });
    if (u.includes('AI_HUNTER_SHOOT')) return JSON.stringify({ targetSeat: null, innerThought: '看不清局势不开枪' });
    if (u.includes('AI_VOTE')) {
      const pool = pk.length ? pk.filter(x => x !== self) : otherAlive;
      return JSON.stringify({ targetSeat: pool[0] ?? null, innerThought: '投他试试水' });
    }
    if (u.includes('AI_FREE_TALK')) return JSON.stringify({ shouldSpeak: false, speech: '', innerThought: '先看看' });
    if (u.includes('AI_SPEECH')) return JSON.stringify({ speech: '诸位好汉，我仔细听了前面的分析，先过一轮看看票型。', innerThought: '先隐藏实力' });
    return '{}';
  });
}

function humanAutoAction(view: PlayerView): PlayerAction | null {
  if (view.phase === 'GAME_OVER') return null;
  const aliveOthers = view.seats.filter(s => s.alive && s.seat !== view.seatId).map(s => s.seat);
  switch (view.phase) {
    case 'NIGHT_WOLF':
      if (view.me.role !== 'wolf' || !view.me.alive) return null;
      if (Object.prototype.hasOwnProperty.call(view.me.wolfVotes || {}, view.seatId)) return null;
      const pool = aliveOthers.filter(x => !(view.me.wolfMates || []).includes(x));
      return pool.length ? { type: 'wolf_kill', targetSeat: pool[0] } : null;
    case 'NIGHT_SEER':
      return view.me.role === 'seer' && view.me.alive && aliveOthers.length ? { type: 'seer_check', targetSeat: aliveOthers[0] } : null;
    case 'NIGHT_WITCH':
      return view.me.role === 'witch' && view.me.alive ? { type: 'witch_action', useAntidote: false, poisonTarget: null } : null;
    case 'HUNTER_SHOOT':
      return view.me.canShoot ? { type: 'hunter_shoot', targetSeat: null } : null;
    case 'LAST_WORDS':
    case 'DAY_SPEECH':
    case 'PK_SPEECH':
      return view.currentSpeakerSeat === view.seatId ? { type: 'speech_submit', text: '我是' + view.seatId + '号，先听后发言的。' } : null;
    case 'VOTING':
      if (!view.me.alive || view.me.myVoteSubmitted) return null;
      if (view.pkCandidates.length && view.pkCandidates.includes(view.seatId)) return null;
      const vp = view.pkCandidates.length ? view.pkCandidates.filter(x => x !== view.seatId) : aliveOthers;
      return { type: 'vote', targetSeat: vp[0] ?? null };
    default:
      return null;
  }
}

describe('GameSession 联机与 AI 编排', () => {
  it('大厅管理、房主权限、AI 补位与人机标识隐藏；完整打到 GAME_OVER 且流式发言先于 SPEECH 事件到达', async () => {
    const inbox = new Map<string, ServerMessage[]>();
    const online = new Set<string>();
    const session = new GameSession({
      roomCode: '123456',
      llm: smartFakeLLM(),
      timers: { nightMs: 2000, speechMs: 2000, voteMs: 2000, freeTalkMs: 120 },
      streamDelayMs: 0,
      turnDelayMs: 0,
      judgeCooldownMs: 50,
      callbacks: {
        sendToPlayer: (pid, msg) => {
          if (!online.has(pid)) return;
          const arr = inbox.get(pid) || [];
          arr.push(structuredClone(msg));
          inbox.set(pid, arr);
          if (msg.type === 'view' && session.getStatus() === 'PLAYING') {
            const act = humanAutoAction(msg.view);
            if (act) session.submitHumanAction(pid, act);
          }
        },
        broadcast: (msg) => {
          for (const pid of online) {
            const arr = inbox.get(pid) || [];
            arr.push(structuredClone(msg));
            inbox.set(pid, arr);
          }
        },
      },
    });
    online.add('p1'); online.add('p2'); online.add('p3');
    inbox.set('p1', []); inbox.set('p2', []); inbox.set('p3', []);
    session.addPlayer('p1');
    session.addPlayer('p2');
    session.addPlayer('p3');

    // 非房主开局被拒
    session.startGame('p2');
    expect(session.getStatus()).toBe('LOBBY');

    // 大厅广播不含 isHuman
    const lobbyStr = JSON.stringify(inbox.get('p2'));
    expect(lobbyStr).not.toContain('isHuman');

    // 房主切 6 人板，真人3人 + AI 补3人开局
    session.setOptions('p1', { boardSize: 6 });
    session.startGame('p1');
    expect(session.getStatus()).toBe('PLAYING');
    expect(session.getSeatForPlayer('p1')).not.toBeNull();

    // 校验每个真人拿到的 view.seatId 不同，view JSON 不含别人 isHuman/role
    const viewMsgs = ['p1', 'p2', 'p3'].map(pid =>
      (inbox.get(pid) || []).filter(m => m.type === 'view').map(m => (m as { type: 'view'; view: PlayerView }).view)
    );
    const latestSeats = viewMsgs.map(arr => arr[0].seatId);
    expect(new Set(latestSeats).size).toBe(3);
    for (const arr of viewMsgs) {
      const v = arr[0];
      expect(v.seats).toHaveLength(6);
      expect(JSON.stringify(v.seats)).not.toContain('role');
      expect(JSON.stringify(v.seats)).not.toContain('isHuman');
    }

    await vi.waitFor(() => {
      const overCount = ['p1', 'p2', 'p3'].filter(pid =>
        (inbox.get(pid) || []).some(m => m.type === 'game_over')
      ).length;
      expect(overCount).toBe(3);
    }, { timeout: 20000 });

    // 验证终局揭晓 6 人且 isHuman 恰好 3 个，有 AI diary 条目
    const overMsg = (inbox.get('p1') || []).filter(m => m.type === 'game_over').pop() as Extract<ServerMessage, { type: 'game_over' }>;
    expect(overMsg.reveal).toHaveLength(6);
    expect(overMsg.reveal.filter(r => r.isHuman)).toHaveLength(3);
    expect(overMsg.diaries.length).toBeGreaterThan(0);

    // 验证 typewriter stream 拼接结果与随后 SPEECH 事件文本逐字一致
    const p1Msgs = inbox.get('p1')!;
    const chunksByStream = new Map<string, { seat: number | null; text: string; firstIdx: number }>();
    p1Msgs.forEach((m, idx) => {
      if (m.type === 'stream' && m.kind === 'speech' && !m.done) {
        const entry = chunksByStream.get(m.streamId) || { seat: m.seat, text: '', firstIdx: idx };
        entry.text += m.text;
        chunksByStream.set(m.streamId, entry);
      }
    });
    const speechStreams = [...chunksByStream.values()].filter(s => s.text.length >= 4);
    expect(speechStreams.length).toBeGreaterThan(0);

    const eventsMsgs = p1Msgs
      .map((m, idx) => ({ m, idx }))
      .filter((x): x is { m: Extract<ServerMessage, { type: 'events' }>; idx: number } => x.m.type === 'events');
    const hasMatchingLaterSpeech = speechStreams.some(st =>
      eventsMsgs.some(({ m, idx }) =>
        idx > st.firstIdx && m.events.some(e => e.type === 'SPEECH' && e.seat === st.seat && e.text === st.text)
      )
    );
    expect(hasMatchingLaterSpeech).toBe(true);

    const overMsgs = p1Msgs.filter((m): m is Extract<ServerMessage, { type: 'game_over' }> => m.type === 'game_over');
    expect(overMsgs.some(m => m.usage.fallbacks === 0)).toBe(true);

    session.dispose();
  }, 25000);

  it('LLM 全程故障抛错时走兜底策略照样打到 GAME_OVER，且 game_over 的 usage.fallbacks > 0', async () => {
    const overMsgs: Extract<ServerMessage, { type: 'game_over' }>[] = [];
    const deadLLM = new FakeLLMClient(() => { throw new Error('DeepSeek API down'); });
    const session = new GameSession({
      roomCode: '654321',
      llm: deadLLM,
      timers: { nightMs: 800, speechMs: 800, voteMs: 600, freeTalkMs: 60 },
      streamDelayMs: 0,
      turnDelayMs: 0,
      callbacks: {
        sendToPlayer: () => {},
        broadcast: (msg) => {
          if (msg.type === 'game_over') overMsgs.push(structuredClone(msg));
        },
      },
    });
    session.addPlayer('solo');
    session.startGame('solo'); // solo 是房主，其余 8 个席位全是 AI
    await vi.waitFor(() => {
      expect(overMsgs.length).toBeGreaterThan(0);
      expect(overMsgs.some(m => m.usage.fallbacks > 0)).toBe(true);
    }, { timeout: 30000 });
    session.dispose();
  }, 35000);

  it('掉线连接状态标记与重连恢复补发原座位 view；规则问答有冷却且产生公开事件', async () => {
    const p1Msgs: ServerMessage[] = [];
    const session = new GameSession({
      roomCode: '111222',
      llm: smartFakeLLM(),
      timers: { nightMs: 3000, speechMs: 3000, voteMs: 3000, freeTalkMs: 200 },
      streamDelayMs: 0,
      turnDelayMs: 50,
      judgeCooldownMs: 100,
      callbacks: {
        sendToPlayer: (pid, msg) => { if (pid === 'h1') p1Msgs.push(structuredClone(msg)); },
        broadcast: (msg) => { p1Msgs.push(structuredClone(msg)); },
      },
    });
    session.addPlayer('h1');
    session.setOptions('h1', { boardSize: 6, autoHostByAI: false });
    session.startGame('h1');
    const seatBefore = session.getSeatForPlayer('h1');

    session.askJudge('h1', '女巫能自救吗');
    await vi.waitFor(() => {
      expect(p1Msgs.some(m => m.type === 'events' && m.events.some(e => e.type === 'JUDGE_QA'))).toBe(true);
    }, { timeout: 5000 });
    // 冷却期内第二次拒绝（产生 error 给本人）
    p1Msgs.length = 0;
    session.askJudge('h1', '再问一次');
    expect(p1Msgs.some(m => m.type === 'error')).toBe(true);

    session.setConnected('h1', false);
    expect(session.isPlayerConnected('h1')).toBe(false);
    expect(session.reconnectPlayer('h1')).toBe(true);
    expect(session.isPlayerConnected('h1')).toBe(true);
    expect(session.getSeatForPlayer('h1')).toBe(seatBefore);
    expect(p1Msgs.some(m => m.type === 'view')).toBe(true);

    session.dispose();
  });

  it('重连收回控制权后，在途 AI 狼人托管结果被丢弃（不代本人刀人或发狼聊）', async () => {
    let matched: (() => Promise<void>) | null = null;
    for (let seed = 1; seed <= 50 && !matched; seed++) {
      let p1Seat = -1;
      let resolveWolf!: (s: string) => void;
      const p = new Promise<string>(r => { resolveWolf = r; });
      let wolfCallStarted = false;
      const llm = new FakeLLMClient(req => {
        if (req.user.includes('AI_WOLF_NIGHT')) {
          if (p1Seat > 0 && req.system.includes('你是座位 ' + p1Seat + ' 号玩家')) {
            wolfCallStarted = true;
            return p;
          }
          // 其他 AI 狼队友保持未决，避免推进夜晚阶段或污染狼聊
          return new Promise<string>(() => {});
        }
        if (!req.json) return '收到';
        return '{}';
      });
      const p1Views: PlayerView[] = [];
      const session = new GameSession({
        roomCode: '333444',
        llm,
        rng: createRng(seed),
        timers: { nightMs: 15000, speechMs: 15000, voteMs: 15000, freeTalkMs: 2000 },
        streamDelayMs: 0,
        turnDelayMs: 30,
        callbacks: {
          sendToPlayer: (pid, msg) => { if (pid === 'p1' && msg.type === 'view') p1Views.push(structuredClone(msg.view)); },
          broadcast: () => {},
        },
      });
      session.addPlayer('p1');
      session.setConnected('p1', false);
      session.startGame('p1');
      p1Seat = session.getSeatForPlayer('p1')!;
      const eng = (session as unknown as { engine: GameEngine | null }).engine!;
      const v = eng.getViewFor(p1Seat);
      if (v.phase !== 'NIGHT_WOLF' || v.me.role !== 'wolf') {
        session.dispose();
        continue;
      }
      const targetSeat = v.seats.find(s => s.alive && s.seat !== p1Seat && !(v.me.wolfMates || []).includes(s.seat))!.seat;
      matched = async () => {
        try {
          await vi.waitFor(() => { expect(wolfCallStarted).toBe(true); }, { timeout: 3000 });
          session.reconnectPlayer('p1');
          expect(session.isPlayerConnected('p1')).toBe(true);
          resolveWolf(JSON.stringify({ chat: 'AI代聊标记XYZ', targetSeat, innerThought: 'ai' }));
          await new Promise(r => setTimeout(r, 150));
          const latest = p1Views[p1Views.length - 1];
          expect(latest).toBeDefined();
          expect(Object.prototype.hasOwnProperty.call(latest.me.wolfVotes || {}, p1Seat)).toBe(false);
          expect(JSON.stringify(latest.me.wolfChat || [])).not.toContain('AI代聊标记XYZ');
          // 本人显式操作仍正常工作
          session.submitHumanAction('p1', { type: 'wolf_chat', text: '本人手动发言ABC' });
          const afterManual = p1Views[p1Views.length - 1];
          expect(JSON.stringify(afterManual.me.wolfChat || [])).toContain('本人手动发言ABC');
        } finally {
          session.dispose();
        }
      };
    }
    expect(matched).not.toBeNull();
    await matched!();
  }, 10000);
});
