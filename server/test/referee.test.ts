import { describe, it, expect } from 'vitest';
import { GameEngine } from '../src/engine/GameEngine';
import type { PublicEvent } from '@wolf/shared';
import { FakeLLMClient } from '../src/ai/fakeLLM';
import { RefereeAI, shouldNarrate, fallbackNarration } from '../src/ai/referee';

describe('公孙胜裁判 RefereeAI', () => {
  it('shouldNarrate 只对阶段性与结果事件播报，不逐条复述发言和公聊', () => {
    expect(shouldNarrate({ type: 'NIGHT_FALL', day: 1 })).toBe(true);
    expect(shouldNarrate({ type: 'DAY_BREAK', day: 1, deadSeats: [3] })).toBe(true);
    expect(shouldNarrate({ type: 'EXILE', seat: 4 })).toBe(true);
    expect(shouldNarrate({ type: 'GAME_OVER', winner: 'good', reason: 'x', reveal: [] })).toBe(true);
    expect(shouldNarrate({ type: 'SPEECH', seat: 1, kind: 'speech', text: 'hi' })).toBe(false);
    expect(shouldNarrate({ type: 'CHAT', seat: 1, text: 'hi' })).toBe(false);
  });

  it('fallbackNarration 覆盖全部播报类型且 DAY_BREAK 不含身份', () => {
    const g = new GameEngine({ boardSize: 9, humans: [], seed: 1 });
    const seats = g.getViewFor(1).seats;
    const events: PublicEvent[] = [
      { type: 'NIGHT_FALL', day: 1 },
      { type: 'DAY_BREAK', day: 1, deadSeats: [] },
      { type: 'DAY_BREAK', day: 1, deadSeats: [2, 5] },
      { type: 'HUNTER_SHOT', hunterSeat: 3, targetSeat: 8 },
      { type: 'HUNTER_SHOT', hunterSeat: 3, targetSeat: null },
      { type: 'PK_START', candidates: [1, 2] },
      { type: 'PEACE_DAY', day: 1 },
      { type: 'EXILE', seat: 6 },
      { type: 'VOTE_RESULT', day: 1, votes: [] },
      { type: 'GAME_OVER', winner: 'wolf', reason: '屠边', reveal: [] },
    ];
    for (const ev of events) {
      const s = fallbackNarration(ev, seats);
      expect(s.length).toBeGreaterThan(4);
      expect(s).not.toContain('undefined');
    }
    expect(fallbackNarration({ type: 'DAY_BREAK', day: 1, deadSeats: [2] }, seats)).toContain('2号');
  });

  it('LLM 正常时 narrate 返回古风文本；LLM 抛错时自动回退模板不抛错', async () => {
    const g = new GameEngine({ boardSize: 9, humans: [], seed: 1 });
    const seats = g.getViewFor(1).seats;
    const ok = new FakeLLMClient(() => '月黑风高夜，诸君且闭眼入眠。');
    const r = new RefereeAI(ok);
    expect(await r.narrate({ type: 'NIGHT_FALL', day: 1 }, seats)).toBe('月黑风高夜，诸君且闭眼入眠。');

    const bad = new FakeLLMClient(() => { throw new Error('api fail'); });
    const r2 = new RefereeAI(bad);
    const s = await r2.narrate({ type: 'NIGHT_FALL', day: 1 }, seats);
    expect(s).toContain('天黑');
  });

  it('规则问答 Prompt 物理隔离：不含任何角色底牌信息，只含公开规则与问题', async () => {
    const g = new GameEngine({ boardSize: 9, humans: [], seed: 1 });
    const v = g.getViewFor(1);
    const fake = new FakeLLMClient(() => '回禀壮士，女巫全程不可自救。');
    const r = new RefereeAI(fake);
    const ans = await r.answerRuleQuestion('女巫能自救吗？', { phase: v.phase, seats: v.seats });
    expect(ans).toContain('不可自救');
    const promptStr = fake.calls[0].system + '\n' + fake.calls[0].user;
    // 不能包含 JSON 化的角色分配结构
    expect(promptStr).not.toContain('"role":"wolf"');
    expect(promptStr).toContain('屠边');
  });
});
