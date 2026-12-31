import { describe, it, expect } from 'vitest';
import type { PlayerView } from '../src/types';
import { computeSpeechHintTurnKey, deriveSpeechHintDisplay, isHumanSpeechHintTurn, shouldAcceptHintTab } from '../src/speechHint';
import type { LatchedSpeechHint } from '../src/speechHint';

function baseView(patch: Partial<PlayerView> = {}): PlayerView {
  return {
    seatId: 3, day: 1, phase: 'DAY_SPEECH', deadlineTs: 1000, winner: null,
    seats: [], currentSpeakerSeat: 3, pkCandidates: [], publicEvents: [],
    me: { role: 'wolf', alive: true }, ...patch,
  };
}

describe('参考发言共享纯函数', () => {
  it('isHumanSpeechHintTurn 仅在三个发言阶段且轮到本人时为 true', () => {
    expect(isHumanSpeechHintTurn(baseView({ phase: 'DAY_SPEECH' }))).toBe(true);
    expect(isHumanSpeechHintTurn(baseView({ phase: 'PK_SPEECH' }))).toBe(true);
    expect(isHumanSpeechHintTurn(baseView({ phase: 'LAST_WORDS' }))).toBe(true);
    expect(isHumanSpeechHintTurn(baseView({ phase: 'FREE_TALK' }))).toBe(false);
    expect(isHumanSpeechHintTurn(baseView({ currentSpeakerSeat: 4 }))).toBe(false);
    expect(isHumanSpeechHintTurn(baseView({ currentSpeakerSeat: null }))).toBe(false);
    expect(isHumanSpeechHintTurn(null)).toBe(false);
  });

  it('computeSpeechHintTurnKey 随阶段/天数/截止期/发言人变化', () => {
    const k = computeSpeechHintTurnKey(baseView());
    expect(k).toBe('DAY_SPEECH:1:1000:3');
    expect(computeSpeechHintTurnKey(baseView({ currentSpeakerSeat: 4 }))).not.toBe(k);
    expect(computeSpeechHintTurnKey(baseView({ deadlineTs: 2000 }))).not.toBe(k);
  });

  it('shouldAcceptHintTab 只在空框+有草稿+非组词+非Shift Tab 时通过', () => {
    const ok = { key: 'Tab', shiftKey: false, isComposing: false, speechText: '', hasHint: true };
    expect(shouldAcceptHintTab(ok)).toBe(true);
    expect(shouldAcceptHintTab({ ...ok, speechText: '我' })).toBe(false);
    expect(shouldAcceptHintTab({ ...ok, hasHint: false })).toBe(false);
    expect(shouldAcceptHintTab({ ...ok, isComposing: true })).toBe(false);
    expect(shouldAcceptHintTab({ ...ok, keyCode: 229 })).toBe(false);
    expect(shouldAcceptHintTab({ ...ok, shiftKey: true })).toBe(false);
    expect(shouldAcceptHintTab({ ...ok, key: 'Enter' })).toBe(false);
  });
});

describe('deriveSpeechHintDisplay', () => {
  const turnKey = 'DAY_SPEECH:1:1000:3';
  const nextTurnKey = 'DAY_SPEECH:1:2000:3';
  const draftA = { reqId: 'A', turnKey, text: '草稿A' };
  const draftB = { reqId: 'B', turnKey, text: '草稿B' };
  const latchedA: LatchedSpeechHint = { reqId: 'A', turnKey, text: '草稿A' };

  it('B 在途且已有 A 草稿 latch 时保留显示 A 且 loading=true', () => {
    const r = deriveSpeechHintDisplay({
      turnActive: true,
      turnKey,
      hintReq: { reqId: 'B', turnKey, timedOut: false },
      stateHint: draftA,
      latchedHint: latchedA,
    });
    expect(r).toEqual({ matchingCurrentText: '', displayText: '草稿A', loading: true });
  });

  it('B 响应到达后显示 B 且 loading=false，latch 更新为 B 后依然稳定', () => {
    const r1 = deriveSpeechHintDisplay({
      turnActive: true,
      turnKey,
      hintReq: { reqId: 'B', turnKey, timedOut: false },
      stateHint: draftB,
      latchedHint: latchedA,
    });
    expect(r1).toEqual({ matchingCurrentText: '草稿B', displayText: '草稿B', loading: false });

    const latchedB: LatchedSpeechHint = { reqId: 'B', turnKey, text: '草稿B' };
    const r2 = deriveSpeechHintDisplay({
      turnActive: true,
      turnKey,
      hintReq: { reqId: 'B', turnKey, timedOut: false },
      stateHint: draftB,
      latchedHint: latchedB,
    });
    expect(r2).toEqual({ matchingCurrentText: '草稿B', displayText: '草稿B', loading: false });
  });

  it('B 已显示并 latch 后，迟到的旧 A 响应覆盖 stateHint 不会抹掉 B 或把 loading 翻回 true', () => {
    const latchedB: LatchedSpeechHint = { reqId: 'B', turnKey, text: '草稿B' };
    const r = deriveSpeechHintDisplay({
      turnActive: true,
      turnKey,
      hintReq: { reqId: 'B', turnKey, timedOut: false },
      stateHint: draftA,
      latchedHint: latchedB,
    });
    expect(r).toEqual({ matchingCurrentText: '', displayText: '草稿B', loading: false });
  });

  it('turnKey 变化（或回合不再激活）时不展示旧回合 latch，且不显示不匹配的 stateHint', () => {
    const r1 = deriveSpeechHintDisplay({
      turnActive: true,
      turnKey: nextTurnKey,
      hintReq: { reqId: 'C', turnKey: nextTurnKey, timedOut: false },
      stateHint: draftA,
      latchedHint: latchedA,
    });
    expect(r1).toEqual({ matchingCurrentText: '', displayText: '', loading: true });

    const r2 = deriveSpeechHintDisplay({
      turnActive: false,
      turnKey: nextTurnKey,
      hintReq: { reqId: 'B', turnKey, timedOut: false },
      stateHint: draftB,
      latchedHint: { reqId: 'B', turnKey, text: '草稿B' },
    });
    expect(r2).toEqual({ matchingCurrentText: '', displayText: '', loading: false });
  });
});
