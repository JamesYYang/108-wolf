import type { PlayerAction, PlayerView } from '@wolf/shared';
import type { Rng } from '../engine/random';

function aliveOthersExceptMates(view: PlayerView, selfSeat: number): number[] {
  const mates = new Set<number>(view.me.wolfMates || []);
  return view.seats
    .filter(s => s.alive && s.seat !== selfSeat && !mates.has(s.seat))
    .map(s => s.seat);
}

function aliveTargets(view: PlayerView, selfSeat: number): number[] {
  return view.seats.filter(s => s.alive && s.seat !== selfSeat).map(s => s.seat);
}

export function decideMockAction(
  view: PlayerView,
  selfSeat: number,
  rng: Rng,
  alreadyWolfChatted: boolean,
): PlayerAction | null {
  if (!view.me.alive && view.phase !== 'HUNTER_SHOOT' && view.phase !== 'LAST_WORDS') return null;

  switch (view.phase) {
    case 'NIGHT_WOLF': {
      if (view.me.role !== 'wolf' || !view.me.alive) return null;
      const targets = aliveOthersExceptMates(view, selfSeat);
      if (!alreadyWolfChatted) {
        if (!targets.length) return null;
        return { type: 'wolf_chat', text: '我提议今晚刀 ' + rng.pick(targets) + ' 号，看情况冲票。' };
      }
      const wv = view.me.wolfVotes || {};
      if (Object.prototype.hasOwnProperty.call(wv, selfSeat)) return null;
      return targets.length ? { type: 'wolf_kill', targetSeat: rng.pick(targets) } : null;
    }
    case 'NIGHT_SEER': {
      if (view.me.role !== 'seer' || !view.me.alive) return null;
      const checked = new Set((view.me.seerResults || []).map(r => r.seat));
      const candidates = aliveTargets(view, selfSeat).filter(s => !checked.has(s));
      const pool = candidates.length ? candidates : aliveTargets(view, selfSeat);
      return pool.length ? { type: 'seer_check', targetSeat: rng.pick(pool) } : null;
    }
    case 'NIGHT_WITCH': {
      if (view.me.role !== 'witch' || !view.me.alive) return null;
      const knife = view.me.tonightKnifeSeat ?? null;
      if (view.me.antidote && knife !== null && knife !== selfSeat && rng.next() < 0.7) {
        return { type: 'witch_action', useAntidote: true, poisonTarget: null };
      }
      if (view.me.poison && rng.next() < 0.2) {
        const pool = aliveTargets(view, selfSeat);
        if (pool.length) return { type: 'witch_action', useAntidote: false, poisonTarget: rng.pick(pool) };
      }
      return { type: 'witch_action', useAntidote: false, poisonTarget: null };
    }
    case 'HUNTER_SHOOT': {
      if (!view.me.canShoot) return null;
      const pool = aliveTargets(view, selfSeat);
      return { type: 'hunter_shoot', targetSeat: pool.length && rng.next() < 0.8 ? rng.pick(pool) : null };
    }
    case 'LAST_WORDS':
    case 'DAY_SPEECH':
    case 'PK_SPEECH': {
      if (view.currentSpeakerSeat !== selfSeat) return null;
      const lines = [
        '各位好汉听我说，昨夜局势未明，先听后置位逻辑。',
        '我觉得票型不会骗人，大家注意谁一直在跟风。',
        '我这张牌不怕验，过了。',
        '刚才有人发言太急了，我持保留态度。',
      ];
      return { type: 'speech_submit', text: rng.pick(lines) };
    }
    case 'VOTING': {
      if (!view.me.alive || view.me.myVoteSubmitted) return null;
      if (view.pkCandidates.length > 0 && view.pkCandidates.includes(selfSeat)) return null;
      const pool = view.pkCandidates.length > 0
        ? view.pkCandidates.filter(s => s !== selfSeat)
        : aliveTargets(view, selfSeat);
      if (rng.next() < 0.15) return { type: 'vote', targetSeat: null };
      return pool.length ? { type: 'vote', targetSeat: rng.pick(pool) } : { type: 'vote', targetSeat: null };
    }
    default:
      return null;
  }
}
