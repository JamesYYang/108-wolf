import { getHeroById } from '@wolf/shared';
import type { PlayerView, PublicSeat } from '@wolf/shared';
import type { GodState } from './state';

export function projectViewFor(state: GodState, viewerSeat: number): PlayerView {
  const viewer = state.seats.find(s => s.seat === viewerSeat);
  if (!viewer) throw new Error('Unknown viewerSeat: ' + viewerSeat);

  const seats: PublicSeat[] = state.seats.map(s => {
    const hero = getHeroById(s.heroId);
    return {
      seat: s.seat,
      heroId: s.heroId,
      star: hero.star,
      nickname: hero.nickname,
      name: hero.name,
      avatar: hero.avatar,
      alive: s.alive,
      isSpeaking:
        state.currentSpeakerSeat === s.seat &&
        (state.phase === 'LAST_WORDS' || state.phase === 'DAY_SPEECH' || state.phase === 'PK_SPEECH'),
    };
  });

  const me: PlayerView['me'] = { role: viewer.role, alive: viewer.alive };

  if (viewer.role === 'witch') {
    me.antidote = viewer.antidote;
    me.poison = viewer.poison;
    if (viewer.alive && viewer.antidote && state.phase === 'NIGHT_WITCH') {
      me.tonightKnifeSeat = state.nightKnifeSeat;
    }
  }

  if (viewer.role === 'seer') {
    me.seerResults = state.seerResults.map(r => ({ seat: r.seat, isWolf: r.isWolf }));
  }

  if (viewer.role === 'wolf' && viewer.alive) {
    me.wolfMates = state.seats
      .filter(s => s.role === 'wolf' && s.seat !== viewerSeat)
      .map(s => s.seat)
      .sort((a, b) => a - b);
    me.wolfChat = state.wolfChat
      .filter(c => c.day === state.day)
      .map(c => ({ seat: c.seat, text: c.text }));
    me.wolfVotes = { ...state.wolfVotes };
  }

  if (state.phase === 'VOTING') {
    me.myVoteSubmitted = Object.prototype.hasOwnProperty.call(state.votes, viewerSeat);
  }

  if (state.phase === 'HUNTER_SHOOT') {
    me.canShoot = state.pendingHunterSeat === viewerSeat;
  }

  return {
    seatId: viewerSeat,
    day: state.day,
    phase: state.phase,
    deadlineTs: state.deadlineTs,
    winner: state.winner,
    seats,
    currentSpeakerSeat: state.currentSpeakerSeat,
    pkCandidates: [...state.pkCandidates],
    publicEvents: structuredClone(state.publicEvents),
    me,
  };
}
