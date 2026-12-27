import type { PlayerView } from '@wolf/shared';
import type { Rng } from '../engine/random';

export function fallbackWolfTarget(view: PlayerView, selfSeat: number, rng: Rng): number {
  const mates = new Set(view.me.wolfMates || []);
  const pool = view.seats.filter(s => s.alive && s.seat !== selfSeat && !mates.has(s.seat)).map(s => s.seat);
  if (pool.length === 0) throw new Error('No valid wolf kill target in fallback');
  return rng.pick(pool);
}

export function fallbackSeerTarget(view: PlayerView, selfSeat: number, rng: Rng): number {
  const checked = new Set((view.me.seerResults || []).map(r => r.seat));
  const fresh = view.seats.filter(s => s.alive && s.seat !== selfSeat && !checked.has(s.seat)).map(s => s.seat);
  const pool = fresh.length ? fresh : view.seats.filter(s => s.alive && s.seat !== selfSeat).map(s => s.seat);
  if (!pool.length) throw new Error('No valid seer target in fallback');
  return rng.pick(pool);
}

export function fallbackVote(view: PlayerView, selfSeat: number, rng: Rng): number | null {
  if (view.pkCandidates.length > 0) {
    const pool = view.pkCandidates.filter(s => s !== selfSeat);
    return pool.length ? rng.pick(pool) : null;
  }
  const pool = view.seats.filter(s => s.alive && s.seat !== selfSeat).map(s => s.seat);
  return pool.length ? rng.pick(pool) : null;
}

export function fallbackSpeech(_view: PlayerView, rng: Rng): string {
  return rng.pick([
    '俺寻思着，今儿这事还得再听听，先不急着下定论。',
    '我这边没啥新消息，听听后面几位兄弟怎么说。',
    '大家别急着跟风，昨天谁说的话最真，心里都有一杆秤。',
    '票型比嘴皮子诚实，待会儿看大家怎么投就知道了。',
  ]);
}
