import { describe, it, expect } from 'vitest';
import { createRng } from '../src/engine/random';
import { checkWinner, tallyVotes, pickWolfKnifeTarget } from '../src/engine/rulesMath';
import type { GodState, InternalSeat } from '../src/engine/state';
import type { Role } from '@wolf/shared';

function makeState(roles: Record<number, Role>, deadSeats: number[] = []): GodState {
  const seats: InternalSeat[] = Object.entries(roles).map(([k, role]) => {
    const seat = Number(k);
    return {
      seat, playerId: 'p' + seat, isHuman: true, heroId: seat, role,
      alive: !deadSeats.includes(seat), antidote: role === 'witch', poison: role === 'witch',
    };
  });
  return {
    boardSize: 9, day: 1, phase: 'NIGHT_WOLF', deadlineTs: null, winner: null, winReason: '',
    seats, publicEvents: [], wolfVotes: {}, wolfChat: [], nightKnifeSeat: null,
    nightAntidoteUsed: false, nightPoisonSeat: null, nightChecked: false, nightWitchDone: false,
    seerResults: [], speechQueue: [], currentSpeakerSeat: null, votes: {}, pkMode: false,
    pkCandidates: [], pendingHunterSeat: null, hunterShotUsed: false, resolutionDead: [], afterDeathTarget: null,
  };
}

describe('rulesMath', () => {
  it('createRng 同种子结果一致，shuffle 不改原数组', () => {
    const a = createRng(42);
    const b = createRng(42);
    expect([a.next(), a.next(), a.int(10)]).toEqual([b.next(), b.next(), b.int(10)]);
    const src = [1, 2, 3, 4, 5];
    const out = createRng(7).shuffle(src);
    expect(src).toEqual([1, 2, 3, 4, 5]);
    expect([...out].sort((x, y) => x - y)).toEqual([1, 2, 3, 4, 5]);
  });

  it('屠边胜负：狼死光好人胜，民死光或神死光狼胜', () => {
    // 3狼、预女猎3神、3民
    const roles = { 1: 'wolf', 2: 'wolf', 3: 'wolf', 4: 'seer', 5: 'witch', 6: 'hunter', 7: 'villager', 8: 'villager', 9: 'villager' } as Record<number, Role>;
    expect(checkWinner(makeState(roles))).toBeNull();
    expect(checkWinner(makeState(roles, [1, 2]))).toBeNull();
    expect(checkWinner(makeState(roles, [1, 2, 3]))?.winner).toBe('good');
    expect(checkWinner(makeState(roles, [7, 8, 9]))?.winner).toBe('wolf');
    expect(checkWinner(makeState(roles, [4, 5, 6]))?.winner).toBe('wolf');
  });

  it('同时满足双方条件时好人优先', () => {
    const s = makeState(
      { 1: 'wolf', 2: 'wolf', 3: 'seer', 4: 'villager', 5: 'villager', 6: 'villager' } as Record<number, Role>,
      [1, 2, 3],
    );
    expect(checkWinner(s)?.winner).toBe('good');
  });

  it('tallyVotes 最高票平票返回多个 topSeats，全弃票 maxVotes=0 且 topSeats 为空', () => {
    expect(tallyVotes({ 1: 2, 2: 2, 3: 4, 4: null })).toEqual({
      maxVotes: 2, topSeats: [2], votesList: [{ voterSeat: 1, targetSeat: 2 }, { voterSeat: 2, targetSeat: 2 }, { voterSeat: 3, targetSeat: 4 }, { voterSeat: 4, targetSeat: null }],
    });
    expect(tallyVotes({ 1: 3, 2: 4 })).toMatchObject({ maxVotes: 1, topSeats: [3, 4] });
    expect(tallyVotes({ 1: null, 2: null })).toMatchObject({ maxVotes: 0, topSeats: [] });
  });

  it('pickWolfKnifeTarget 多数决、平票取自并列最高票、空票为 null', () => {
    const rng = createRng(1);
    expect(pickWolfKnifeTarget({}, rng)).toBeNull();
    expect(pickWolfKnifeTarget({ 1: 5, 2: 5, 3: 7 }, rng)).toBe(5);
    for (let i = 0; i < 30; i++) {
      expect([6, 9]).toContain(pickWolfKnifeTarget({ 1: 6, 2: 9, 3: 9, 4: 6 }, rng));
    }
  });
});
