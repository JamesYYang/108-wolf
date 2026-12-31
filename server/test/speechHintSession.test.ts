import { describe, it, expect } from 'vitest';
import type { PlayerAction, PlayerView, ServerMessage } from '@wolf/shared';
import { FakeLLMClient } from '../src/ai/fakeLLM';
import type { LLMRequest } from '../src/ai/llmGateway';
import { GameSession } from '../src/session/gameSession';

function nonSpeechAutoAction(view: PlayerView): PlayerAction | null {
  const aliveOthers = view.seats.filter(s => s.alive && s.seat !== view.seatId).map(s => s.seat);
  switch (view.phase) {
    case 'NIGHT_WOLF': {
      if (view.me.role !== 'wolf' || !view.me.alive) return null;
      if (Object.prototype.hasOwnProperty.call(view.me.wolfVotes || {}, view.seatId)) return null;
      const pool = aliveOthers.filter(x => !(view.me.wolfMates || []).includes(x));
      return pool.length ? { type: 'wolf_kill', targetSeat: pool[0] } : null;
    }
    case 'NIGHT_SEER':
      return view.me.role === 'seer' && view.me.alive && aliveOthers.length
        ? { type: 'seer_check', targetSeat: aliveOthers[0] } : null;
    case 'NIGHT_WITCH':
      return view.me.role === 'witch' && view.me.alive
        ? { type: 'witch_action', useAntidote: false, poisonTarget: null } : null;
    case 'HUNTER_SHOOT':
      return view.me.canShoot ? { type: 'hunter_shoot', targetSeat: null } : null;
    case 'VOTING':
      if (!view.me.alive || view.me.myVoteSubmitted) return null;
      if (view.pkCandidates.length && view.pkCandidates.includes(view.seatId)) return null;
      return { type: 'vote', targetSeat: null };
    default:
      return null;
  }
}

// 6 个真人占满 6 人板，夜晚/投票自动提交，正式发言一律停住不提交，保证稳定停在真人发言回合
function makeHumanTable(responder: (req: LLMRequest) => string | Promise<string> = () => JSON.stringify({ speech: '我听听后面怎么说，先表个水。' })) {
  const llm = new FakeLLMClient(req => {
    if (req.user.includes('AI_SPEECH_HINT')) return responder(req);
    if (!req.json) return '法官提示';
    if (req.user.includes('AI_SPEECH')) return JSON.stringify({ speech: 'AI 发言', innerThought: '想' });
    return '{}';
  });
  const inbox = new Map<string, ServerMessage[]>();
  const pids = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'];
  for (const p of pids) inbox.set(p, []);
  const session = new GameSession({
    roomCode: '654321',
    llm,
    timers: { nightMs: 30000, speechMs: 60000, voteMs: 30000, freeTalkMs: 30000 },
    streamDelayMs: 0,
    turnDelayMs: 0,
    callbacks: {
      sendToPlayer: (pid, msg) => {
        inbox.get(pid)?.push(structuredClone(msg));
        if (msg.type === 'view' && session.getStatus() === 'PLAYING') {
          const act = nonSpeechAutoAction(msg.view);
          if (act) queueMicrotask(() => session.submitHumanAction(pid, act));
        }
      },
      broadcast: () => {},
    },
  });
  for (const p of pids) session.addPlayer(p);
  session.setOptions('p1', { boardSize: 6, autoHostByAI: true });
  session.startGame('p1');
  return { session, llm, inbox, pids };
}

async function waitFor(cond: () => boolean, ms = 3000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('waitFor 超时');
    await new Promise(r => setTimeout(r, 20));
  }
}

async function setupAtSpeakerTurn(responder?: (req: LLMRequest) => string | Promise<string>) {
  const table = makeHumanTable(responder);
  await waitFor(() => {
    for (const p of table.pids) {
      const vs = table.inbox.get(p)!.filter(m => m.type === 'view') as Extract<ServerMessage, { type: 'view' }>[];
      const last = vs[vs.length - 1]?.view;
      if (last && (last.phase === 'DAY_SPEECH' || last.phase === 'PK_SPEECH' || last.phase === 'LAST_WORDS') && last.currentSpeakerSeat === last.seatId) return true;
    }
    return false;
  });
  const speakerPid = table.pids.find(p => {
    const vs = table.inbox.get(p)!.filter(m => m.type === 'view') as Extract<ServerMessage, { type: 'view' }>[];
    const last = vs[vs.length - 1]?.view;
    return Boolean(last && (last.phase === 'DAY_SPEECH' || last.phase === 'PK_SPEECH' || last.phase === 'LAST_WORDS') && last.currentSpeakerSeat === last.seatId);
  })!;
  for (const p of table.pids) table.inbox.get(p)!.length = 0;
  return { ...table, speakerPid };
}

describe('GameSession AI 参考发言 requestSpeechHint', () => {
  it('非当前发言人请求被忽略；当前发言人请求只单发给本人，携带匹配 reqId', async () => {
    const t = await setupAtSpeakerTurn();
    try {
      const otherPid = t.pids.find(p => p !== t.speakerPid)!;
      t.session.requestSpeechHint(otherPid, 'r-other', null);
      await new Promise(r => setTimeout(r, 80));
      expect(t.llm.calls.filter(c => c.user.includes('AI_SPEECH_HINT'))).toHaveLength(0);

      t.session.requestSpeechHint(t.speakerPid, 'r-self', 'strong');
      await waitFor(() => t.inbox.get(t.speakerPid)!.some(m => m.type === 'speech_hint'));
      const hints = t.inbox.get(t.speakerPid)!.filter(m => m.type === 'speech_hint');
      expect(hints).toHaveLength(1);
      expect(hints[0]).toMatchObject({ type: 'speech_hint', reqId: 'r-self' });
      for (const p of t.pids.filter(p => p !== t.speakerPid)) {
        expect(t.inbox.get(p)!.some(m => m.type === 'speech_hint')).toBe(false);
      }
    } finally {
      t.session.dispose();
    }
  });

  it('LLM 失败时用 fallbackSpeech 兜底仍单发草稿', async () => {
    const t = await setupAtSpeakerTurn(() => { throw new Error('LLM down'); });
    try {
      t.session.requestSpeechHint(t.speakerPid, 'r-fb', null);
      await waitFor(() => t.inbox.get(t.speakerPid)!.some(m => m.type === 'speech_hint'));
      const m = t.inbox.get(t.speakerPid)!.find(x => x.type === 'speech_hint') as Extract<ServerMessage, { type: 'speech_hint' }>;
      expect(m.reqId).toBe('r-fb');
      expect(m.text.length).toBeGreaterThan(0);
    } finally {
      t.session.dispose();
    }
  });

  it('首轮草稿完成后立即（<3s 冷却取消）再次同 tone=null 请求会再次调 LLM 并下发新 reqId 草稿', async () => {
    let n = 0;
    const t = await setupAtSpeakerTurn(() => {
      n++;
      return JSON.stringify({ speech: '第' + n + '条参考草稿' });
    });
    try {
      t.session.requestSpeechHint(t.speakerPid, 'r-first', null);
      await waitFor(() => t.inbox.get(t.speakerPid)!.some(m => m.type === 'speech_hint' && m.reqId === 'r-first'));
      const t0 = Date.now();
      t.session.requestSpeechHint(t.speakerPid, 'r-second', null);
      await waitFor(() => t.inbox.get(t.speakerPid)!.some(m => m.type === 'speech_hint' && m.reqId === 'r-second'));
      expect(Date.now() - t0).toBeLessThan(1000);
      expect(t.llm.calls.filter(c => c.user.includes('AI_SPEECH_HINT'))).toHaveLength(2);
      const hints = t.inbox.get(t.speakerPid)!.filter(m => m.type === 'speech_hint');
      expect(hints).toHaveLength(2);
      expect(hints[1]).toMatchObject({ type: 'speech_hint', reqId: 'r-second', text: '第2条参考草稿' });
    } finally {
      t.session.dispose();
    }
  });

  it('在途相同 tone 合并并采用最新 reqId，不重复调 LLM', async () => {
    let release!: (s: string) => void;
    const gate = new Promise<string>(res => { release = res; });
    const t = await setupAtSpeakerTurn(() => gate);
    try {
      t.session.requestSpeechHint(t.speakerPid, 'r-first', null);
      t.session.requestSpeechHint(t.speakerPid, 'r-second', null);
      await waitFor(() => t.llm.calls.filter(c => c.user.includes('AI_SPEECH_HINT')).length === 1);
      release(JSON.stringify({ speech: '合并后的草稿' }));
      await waitFor(() => t.inbox.get(t.speakerPid)!.some(m => m.type === 'speech_hint'));
      await new Promise(r => setTimeout(r, 50));
      const hints = t.inbox.get(t.speakerPid)!.filter(m => m.type === 'speech_hint');
      expect(hints).toEqual([{ type: 'speech_hint', reqId: 'r-second', text: '合并后的草稿' }]);
      expect(t.llm.calls.filter(c => c.user.includes('AI_SPEECH_HINT'))).toHaveLength(1);
    } finally {
      t.session.dispose();
    }
  });

  it('生成期间玩家已提交发言导致回合变化时丢弃迟到草稿', async () => {
    let release!: (s: string) => void;
    const gate = new Promise<string>(res => { release = res; });
    const t = await setupAtSpeakerTurn(() => gate);
    try {
      t.session.requestSpeechHint(t.speakerPid, 'r-late', null);
      await waitFor(() => t.llm.calls.some(c => c.user.includes('AI_SPEECH_HINT')));
      t.session.submitHumanAction(t.speakerPid, { type: 'speech_submit', text: '我自己已经说完了。' });
      release(JSON.stringify({ speech: '迟到的草稿' }));
      await new Promise(r => setTimeout(r, 100));
      expect(t.inbox.get(t.speakerPid)!.some(m => m.type === 'speech_hint')).toBe(false);
    } finally {
      t.session.dispose();
    }
  });
});
