import { describe, it, expect } from 'vitest';
import { GameEngine } from '../src/engine/GameEngine';

function nightToPeacefulDay(g: GameEngine): void {
  g.tick(g.getDeadline()!); // NIGHT_WOLF -> NIGHT_SEER
  g.tick(g.getDeadline()!); // NIGHT_SEER -> NIGHT_WITCH
  const witch = g.getState().seats.find(s => s.role === 'witch' && s.alive)!;
  g.submitAction(witch.seat, { type: 'witch_action', useAntidote: false, poisonTarget: null });
  expect(g.getPhase()).toBe('DAY_SPEECH');
}

function finishDaySpeech(g: GameEngine): void {
  const order = g.getState().seats.filter(x => x.alive).map(x => x.seat).sort((a, b) => a - b);
  for (const seat of order) {
    expect(g.getViewFor(seat).currentSpeakerSeat).toBe(seat);
    expect(g.submitAction(seat, { type: 'speech_submit', text: '我过了' }).ok).toBe(true);
  }
}

function aliveSeatsList(g: GameEngine): number[] {
  return g.getState().seats.filter(s => s.alive).map(s => s.seat).sort((a, b) => a - b);
}

describe('白天投票与 PK', () => {
  it('非当前发言人不能提交正式发言；存活玩家可公聊插话；夜间不可公聊', () => {
    const g = new GameEngine({ boardSize: 9, humans: [], seed: 21, now: 0 });
    expect(g.submitChat(1, '夜里悄悄话').ok).toBe(false);
    nightToPeacefulDay(g);
    const speaker = g.getViewFor(1).currentSpeakerSeat!;
    const other = aliveSeatsList(g).find(x => x !== speaker)!;
    expect(g.submitAction(other, { type: 'speech_submit', text: '抢话' }).ok).toBe(false);
    expect(g.submitChat(other, '我是插话讨论').ok).toBe(true);
    finishDaySpeech(g);
    expect(g.getPhase()).toBe('FREE_TALK');
    g.tick(g.getDeadline()!);
    expect(g.getPhase()).toBe('VOTING');
  });

  it('投票不可改票、不可投无效目标，全员投完统一公布票型并放逐唯一最高票', () => {
    const g = new GameEngine({ boardSize: 9, humans: [], seed: 21, now: 0 });
    nightToPeacefulDay(g);
    finishDaySpeech(g);
    g.tick(g.getDeadline()!);
    const voters = aliveSeatsList(g);
    const target = g.getState().seats.find(s => s.role !== 'hunter' && s.alive)!.seat;

    expect(g.submitAction(voters[0], { type: 'vote', targetSeat: target }).ok).toBe(true);
    expect(g.getPhase()).toBe('VOTING');
    expect(g.submitAction(voters[0], { type: 'vote', targetSeat: voters[1] }).ok).toBe(false);
    expect(g.submitAction(voters[1], { type: 'vote', targetSeat: 999 }).ok).toBe(false);

    for (const v of voters.slice(1)) {
      const pick = v === voters[1] ? null : target;
      expect(g.submitAction(v, { type: 'vote', targetSeat: pick }).ok).toBe(true);
    }
    const vr = g.getPublicEvents().find(e => e.type === 'VOTE_RESULT') as { votes: { voterSeat: number }[] };
    expect(vr.votes).toHaveLength(voters.length);
    expect(g.getState().seats.find(s => s.seat === target)!.alive).toBe(false);
    expect(g.getPhase()).toBe('LAST_WORDS');
  });

  it('投票超时未投记为弃票；首轮平票进入 PK_SPEECH，非候选者不能在二轮投票，二次平票进入平安日', () => {
    const g = new GameEngine({ boardSize: 6, humans: [], seed: 21, now: 0 });
    nightToPeacefulDay(g);
    finishDaySpeech(g);
    g.tick(g.getDeadline()!);
    expect(g.getPhase()).toBe('VOTING');

    g.submitAction(3, { type: 'vote', targetSeat: 1 });
    g.submitAction(4, { type: 'vote', targetSeat: 1 });
    g.submitAction(5, { type: 'vote', targetSeat: 2 });
    g.submitAction(6, { type: 'vote', targetSeat: 2 });
    g.tick(g.getDeadline()!);

    expect(g.getPhase()).toBe('PK_SPEECH');
    expect(g.getViewFor(1).pkCandidates).toEqual([1, 2]);
    expect(g.submitAction(3, { type: 'speech_submit', text: '插不进正式发言' }).ok).toBe(false);
    g.submitAction(1, { type: 'speech_submit', text: '我是1号' });
    g.submitAction(2, { type: 'speech_submit', text: '我是2号' });

    expect(g.getPhase()).toBe('VOTING');
    expect(g.submitAction(1, { type: 'vote', targetSeat: 2 }).ok).toBe(false);
    expect(g.submitAction(2, { type: 'vote', targetSeat: 1 }).ok).toBe(false);

    g.submitAction(3, { type: 'vote', targetSeat: 1 });
    g.submitAction(4, { type: 'vote', targetSeat: 1 });
    g.submitAction(5, { type: 'vote', targetSeat: 2 });
    g.submitAction(6, { type: 'vote', targetSeat: 2 });

    expect(g.getPublicEvents().some(e => e.type === 'PEACE_DAY')).toBe(true);
    expect(g.getPhase()).toBe('NIGHT_WOLF');
    expect(g.getState().day).toBe(2);
  });

  it('day >= 2 夜晚死亡无 LAST_WORDS，直接进入 DAY_SPEECH', () => {
    const g = new GameEngine({ boardSize: 9, humans: [], seed: 21, now: 0 });
    nightToPeacefulDay(g);
    finishDaySpeech(g);
    g.tick(g.getDeadline()!);
    for (const v of aliveSeatsList(g)) {
      g.submitAction(v, { type: 'vote', targetSeat: null });
    }
    expect(g.getPublicEvents().some(e => e.type === 'PEACE_DAY')).toBe(true);
    expect(g.getPhase()).toBe('NIGHT_WOLF');
    expect(g.getState().day).toBe(2);

    const victim = g.getState().seats.find(s => s.role === 'villager' && s.alive)!.seat;
    for (const w of g.getState().seats.filter(s => s.role === 'wolf' && s.alive)) {
      g.submitAction(w.seat, { type: 'wolf_kill', targetSeat: victim });
    }
    if (g.getPhase() === 'NIGHT_SEER') {
      const seer = g.getState().seats.find(s => s.role === 'seer' && s.alive)!;
      const wolfTarget = g.getState().seats.find(s => s.role === 'wolf' && s.alive)!.seat;
      g.submitAction(seer.seat, { type: 'seer_check', targetSeat: wolfTarget });
    }
    if (g.getPhase() === 'NIGHT_WITCH') {
      const witch = g.getState().seats.find(s => s.role === 'witch' && s.alive)!;
      g.submitAction(witch.seat, { type: 'witch_action', useAntidote: false, poisonTarget: null });
    }
    expect(g.getState().seats.find(s => s.seat === victim)!.alive).toBe(false);
    expect(g.getPhase()).toBe('DAY_SPEECH');
  });
});
