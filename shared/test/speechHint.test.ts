import { describe, it, expect } from 'vitest';
import type { PlayerView } from '../src/types';
import { computeSpeechHintTurnKey, isHumanSpeechHintTurn, shouldAcceptHintTab } from '../src/speechHint';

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
