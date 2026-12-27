import { GameEngine } from '../engine/GameEngine';
import { createRng } from '../engine/random';
import { decideMockAction } from './mockPolicy';
import type { Faction } from '@wolf/shared';

export interface GameRunResult {
  completed: boolean;
  winner: Faction | null;
  days: number;
  steps: number;
  rejectedActions: number;
  durationMs: number;
}

export interface BatchSummary {
  boardSize: number;
  games: number;
  completed: number;
  wolfWins: number;
  goodWins: number;
  avgDays: number;
  rejectedActions: number;
  totalDurationMs: number;
}

export function runOneGame(options: { boardSize: 6 | 9; seed: number; maxSteps?: number }): GameRunResult {
  const startWall = performance.now();
  const engine = new GameEngine({ boardSize: options.boardSize, humans: [], seed: options.seed });
  const rng = createRng(options.seed ^ 0x9e3779b9);
  const maxSteps = options.maxSteps ?? 20000;
  let steps = 0;
  let rejectedActions = 0;
  let wolfChattedDay = 1;
  const wolfChatted = new Set<number>();

  while (engine.getPhase() !== 'GAME_OVER' && steps < maxSteps) {
    if (wolfChattedDay !== engine.getState().day) {
      wolfChattedDay = engine.getState().day;
      wolfChatted.clear();
    }
    let acted = false;
    const seatsToTry = engine.getState().seats.map(s => s.seat);

    for (const seat of seatsToTry) {
      const phase = engine.getPhase();
      if (phase === 'GAME_OVER') break;
      if (phase !== 'NIGHT_WOLF' && phase !== 'NIGHT_SEER' && phase !== 'NIGHT_WITCH' && phase !== 'HUNTER_SHOOT' && phase !== 'LAST_WORDS' && phase !== 'DAY_SPEECH' && phase !== 'PK_SPEECH' && phase !== 'VOTING') {
        continue;
      }
      const view = engine.getViewFor(seat);
      const canTry =
        (view.phase === 'NIGHT_WOLF' && view.me.role === 'wolf' && view.me.alive) ||
        (view.phase === 'NIGHT_SEER' && view.me.role === 'seer' && view.me.alive) ||
        (view.phase === 'NIGHT_WITCH' && view.me.role === 'witch' && view.me.alive) ||
        (view.phase === 'HUNTER_SHOOT' && view.me.canShoot) ||
        ((view.phase === 'LAST_WORDS' || view.phase === 'DAY_SPEECH' || view.phase === 'PK_SPEECH') && view.currentSpeakerSeat === seat) ||
        (view.phase === 'VOTING' && view.me.alive && !view.me.myVoteSubmitted);
      if (!canTry) continue;

      const alreadyChatted = view.phase === 'NIGHT_WOLF' && wolfChatted.has(seat);
      const action = decideMockAction(view, seat, rng, alreadyChatted);
      if (!action) continue;
      const res = engine.submitAction(seat, action);
      steps++;
      if (action.type === 'wolf_chat') wolfChatted.add(seat);
      if (!res.ok) rejectedActions++;
      acted = true;
      break;
    }

    if (!acted && engine.getPhase() !== 'GAME_OVER') {
      const deadline = engine.getDeadline();
      if (deadline === null) break;
      engine.tick(deadline);
      steps++;
    }
  }

  const st = engine.getState();
  return {
    completed: engine.getPhase() === 'GAME_OVER',
    winner: st.winner,
    days: st.day,
    steps,
    rejectedActions,
    durationMs: performance.now() - startWall,
  };
}

export function runBatch(options: { boardSize: 6 | 9; games: number; seedStart?: number }): BatchSummary {
  let completed = 0;
  let wolfWins = 0;
  let goodWins = 0;
  let daysSum = 0;
  let rejectedActions = 0;
  const t0 = performance.now();
  for (let i = 0; i < options.games; i++) {
    const r = runOneGame({ boardSize: options.boardSize, seed: (options.seedStart ?? 1) + i });
    if (r.completed) completed++;
    if (r.winner === 'wolf') wolfWins++;
    if (r.winner === 'good') goodWins++;
    daysSum += r.days;
    rejectedActions += r.rejectedActions;
  }
  return {
    boardSize: options.boardSize,
    games: options.games,
    completed,
    wolfWins,
    goodWins,
    avgDays: options.games ? Number((daysSum / options.games).toFixed(2)) : 0,
    rejectedActions,
    totalDurationMs: Math.round(performance.now() - t0),
  };
}
