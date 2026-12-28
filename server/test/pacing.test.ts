import { describe, it, expect } from 'vitest';
import type { ServerMessage } from '@wolf/shared';
import { FakeLLMClient } from '../src/ai/fakeLLM';
import { GameSession } from '../src/session/gameSession';
import { createRng } from '../src/engine/random';

type StreamInternals = {
  streamDelayMs: number;
  turnDelayMs: number;
  streamText: (seat: number | null, kind: 'judge' | 'speech' | 'chat', text: string, gen: number) => Promise<void>;
};

function internals(session: GameSession): StreamInternals {
  return session as unknown as StreamInternals;
}

function makeSession(opts: { streamDelayMs?: number; turnDelayMs?: number; seed?: number }) {
  const messages: { at: number; msg: ServerMessage }[] = [];
  const session = new GameSession({
    roomCode: '888001',
    llm: new FakeLLMClient(() => '{}'),
    rng: createRng(opts.seed ?? 20261228),
    ...(opts.streamDelayMs !== undefined ? { streamDelayMs: opts.streamDelayMs } : {}),
    ...(opts.turnDelayMs !== undefined ? { turnDelayMs: opts.turnDelayMs } : {}),
    callbacks: {
      sendToPlayer: () => {},
      broadcast: (msg) => { messages.push({ at: performance.now(), msg }); },
    },
  });
  return { session, messages };
}

describe('GameSession 拟人打字与发言节奏', () => {
  it('未显式配置时默认 streamDelayMs=130、turnDelayMs=1800', () => {
    const { session } = makeSession({});
    try {
      expect(internals(session).streamDelayMs).toBe(130);
      expect(internals(session).turnDelayMs).toBe(1800);
    } finally {
      session.dispose();
    }
  });

  it('streamDelayMs>0 时发言按 2~3 字小片推送，拼接等于原文且跨墙钟时间打字', async () => {
    const { session, messages } = makeSession({ streamDelayMs: 100, turnDelayMs: 0 });
    try {
      const text = '诸位好汉且听我一言，昨夜刀光剑影，今日桌上定有妖孽藏身，且容我慢慢道来其中的蹊跷之处。';
      const start = performance.now();
      await internals(session).streamText(1, 'speech', text, 0);
      const elapsed = performance.now() - start;

      const nonDone = messages.map(x => x.msg).filter((m): m is Extract<ServerMessage, { type: 'stream' }> => m.type === 'stream' && !m.done);
      const done = messages.map(x => x.msg).filter((m): m is Extract<ServerMessage, { type: 'stream' }> => m.type === 'stream' && m.done);
      expect(nonDone.length).toBeGreaterThan(10);
      for (const c of nonDone) {
        expect([2, 3]).toContain([...c.text].length);
      }
      expect(nonDone.map(c => c.text).join('')).toBe(text);
      expect(done).toHaveLength(1);
      expect(done[0]).toMatchObject({ text: '', done: true });

      const chunkTimes = messages.filter(x => x.msg.type === 'stream' && !x.msg.done).map(x => x.at);
      const span = chunkTimes[chunkTimes.length - 1] - chunkTimes[0];
      expect(span).toBeGreaterThanOrEqual(200);
      expect(elapsed).toBeLessThan(10000);
    } finally {
      session.dispose();
    }
  }, 15000);

  it('法官旁白打字节奏比正式发言更轻快', async () => {
    const text = '天黑请闭眼，夜色笼罩梁山，狼人悄然出动寻找今晚的目标。';
    const judgeRun = makeSession({ streamDelayMs: 150, seed: 777 });
    const speechRun = makeSession({ streamDelayMs: 150, seed: 777 });
    try {
      const t0 = performance.now();
      await internals(judgeRun.session).streamText(null, 'judge', text, 0);
      const judgeMs = performance.now() - t0;

      const t1 = performance.now();
      await internals(speechRun.session).streamText(2, 'speech', text, 0);
      const speechMs = performance.now() - t1;

      expect(judgeMs).toBeLessThan(speechMs * 0.85);
    } finally {
      judgeRun.session.dispose();
      speechRun.session.dispose();
    }
  }, 15000);

  it('streamDelayMs===0 快速模式无睡眠连发至多50字非空分片并以空文本 done 收尾', async () => {
    const { session, messages } = makeSession({ streamDelayMs: 0, turnDelayMs: 0 });
    try {
      const text = '疾风知劲草，板荡识忠臣。'.repeat(15);
      const start = performance.now();
      await internals(session).streamText(3, 'speech', text, 0);
      const elapsed = performance.now() - start;

      const streamMsgs = messages.map(x => x.msg).filter((m): m is Extract<ServerMessage, { type: 'stream' }> => m.type === 'stream');
      const nonDone = streamMsgs.filter(m => !m.done);
      expect(nonDone.length).toBeGreaterThan(0);
      for (const c of nonDone) {
        expect(c.text.length).toBeGreaterThan(0);
        expect([...c.text].length).toBeLessThanOrEqual(50);
      }
      expect(nonDone.map(c => c.text).join('')).toBe(text);
      expect(streamMsgs[streamMsgs.length - 1]).toMatchObject({ text: '', done: true });
      expect(elapsed).toBeLessThan(500);
    } finally {
      session.dispose();
    }
  });

  it('流式中途 roundId 变更时立即中止且不发送过期 done 帧', async () => {
    const { session, messages } = makeSession({ streamDelayMs: 60, turnDelayMs: 0 });
    try {
      const run = internals(session).streamText(null, 'judge', '夜色深沉，各位梁山好汉务必小心身边的狼人。'.repeat(4), 0);
      setTimeout(() => {
        (session as unknown as { roundId: number }).roundId += 1;
      }, 50);
      await run;
      const streamMsgs = messages.map(x => x.msg).filter((m): m is Extract<ServerMessage, { type: 'stream' }> => m.type === 'stream');
      expect(streamMsgs.length).toBeGreaterThan(0);
      expect(streamMsgs.every(m => !m.done)).toBe(true);
    } finally {
      session.dispose();
    }
  });
});
