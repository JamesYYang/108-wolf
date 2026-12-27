import type { Faction } from '@wolf/shared';
import type { GodState } from './state';
import type { Rng } from './random';

export function checkWinner(state: GodState): { winner: Faction; reason: string } | null {
  const alive = state.seats.filter(s => s.alive);
  const wolves = alive.filter(s => s.role === 'wolf').length;
  const villagers = alive.filter(s => s.role === 'villager').length;
  const gods = alive.filter(s => s.role === 'seer' || s.role === 'witch' || s.role === 'hunter').length;
  if (wolves === 0) return { winner: 'good', reason: '所有狼人已被投出或击杀，好人阵营胜利' };
  if (villagers === 0) return { winner: 'wolf', reason: '所有平民已出局，狼人屠民胜利' };
  if (gods === 0) return { winner: 'wolf', reason: '所有神职已出局，狼人屠神胜利' };
  return null;
}

export function tallyVotes(votes: Record<number, number | null>): {
  maxVotes: number;
  topSeats: number[];
  votesList: { voterSeat: number; targetSeat: number | null }[];
} {
  const counts: Record<number, number> = {};
  const votesList = Object.entries(votes)
    .map(([k, v]) => ({ voterSeat: Number(k), targetSeat: v }))
    .sort((a, b) => a.voterSeat - b.voterSeat);
  for (const v of votesList) {
    if (v.targetSeat !== null) counts[v.targetSeat] = (counts[v.targetSeat] || 0) + 1;
  }
  let maxVotes = 0;
  for (const c of Object.values(counts)) if (c > maxVotes) maxVotes = c;
  const topSeats = maxVotes === 0
    ? []
    : Object.keys(counts).map(Number).filter(seat => counts[seat] === maxVotes).sort((a, b) => a - b);
  return { maxVotes, topSeats, votesList };
}

export function pickWolfKnifeTarget(wolfVotes: Record<number, number>, rng: Rng): number | null {
  const { maxVotes, topSeats } = tallyVotes(wolfVotes);
  if (maxVotes === 0 || topSeats.length === 0) return null;
  if (topSeats.length === 1) return topSeats[0];
  return rng.pick(topSeats);
}
