import { BOARD_PRESETS, DEFAULT_TIMERS, HEROES, getHeroById } from '@wolf/shared';
import type { PlayerAction, PublicEvent, SubmitResult, TimerConfig, Phase, Faction } from '@wolf/shared';
import { createRng } from './random';
import type { Rng } from './random';
import type { GodState, InternalSeat } from './state';
import { checkWinner } from './rulesMath';
import { projectViewFor } from './view';

export interface CreateGameConfig {
  boardSize: 6 | 9;
  humans: { playerId: string }[];
  seed?: number;
  timers?: Partial<TimerConfig>;
  now?: number;
}

export class GameEngine {
  private state: GodState;
  private readonly timers: TimerConfig;
  private readonly rng: Rng;
  private clock: number;

  constructor(config: CreateGameConfig) {
    const n = config.boardSize;
    if (config.humans.length > n) throw new Error('humans count exceeds boardSize');
    this.rng = createRng(config.seed ?? Date.now());
    this.clock = config.now ?? Date.now();
    this.timers = { ...DEFAULT_TIMERS, ...config.timers };

    // 1) 玩家池（真人 + 补位 AI），洗牌分配到座位 1..n
    const pool = config.humans.map(h => ({ playerId: h.playerId, isHuman: true }));
    for (let i = pool.length; i < n; i++) pool.push({ playerId: 'ai-' + i, isHuman: false });
    const shuffledPlayers = this.rng.shuffle(pool);

    // 2) 梁山名号洗牌（互不相同）
    const heroIds = this.rng.shuffle(HEROES.map(h => h.id)).slice(0, n);
    // 3) 底牌洗牌
    const roles = this.rng.shuffle(BOARD_PRESETS[n]);

    const seats: InternalSeat[] = [];
    for (let seatNo = 1; seatNo <= n; seatNo++) {
      const p = shuffledPlayers[seatNo - 1];
      const role = roles[seatNo - 1];
      seats.push({
        seat: seatNo,
        playerId: p.playerId,
        isHuman: p.isHuman,
        heroId: heroIds[seatNo - 1],
        role,
        alive: true,
        antidote: role === 'witch',
        poison: role === 'witch',
      });
    }

    this.state = {
      boardSize: n,
      day: 1,
      phase: 'NIGHT_WOLF',
      deadlineTs: null,
      winner: null,
      winReason: '',
      seats,
      publicEvents: [],
      wolfVotes: {},
      wolfChat: [],
      nightKnifeSeat: null,
      nightAntidoteUsed: false,
      nightPoisonSeat: null,
      nightChecked: false,
      nightWitchDone: false,
      seerResults: [],
      speechQueue: [],
      currentSpeakerSeat: null,
      votes: {},
      pkMode: false,
      pkCandidates: [],
      pendingHunterSeat: null,
      hunterShotUsed: false,
      resolutionDead: [],
      afterDeathTarget: null,
    };

    this.beginNight();
  }

  getPhase(): Phase { return this.state.phase; }
  getState(): GodState { return this.state; }
  getDeadline(): number | null { return this.state.deadlineTs; }
  getPublicEvents(): PublicEvent[] { return this.state.publicEvents; }
  getViewFor(seatId: number): ReturnType<typeof projectViewFor> { return projectViewFor(this.state, seatId); }

  submitAction(seat: number, action: PlayerAction, now?: number): SubmitResult {
    if (now !== undefined) this.touchClock(now);
    const startIdx = this.state.publicEvents.length;
    if (this.state.phase === 'GAME_OVER') return { ok: false, error: '游戏已结束' };
    let err: string | null = null;
    switch (action.type) {
      default:
        err = '当前阶段不支持该动作（或分支尚未接入）';
    }
    if (err) return { ok: false, error: err };
    return { ok: true, events: this.state.publicEvents.slice(startIdx) };
  }

  submitChat(seat: number, text: string, now?: number): SubmitResult {
    if (now !== undefined) this.touchClock(now);
    const startIdx = this.state.publicEvents.length;
    if (this.state.phase === 'GAME_OVER') return { ok: false, error: '游戏已结束' };
    const s = this.getSeat(seat);
    if (!s || !s.alive) return { ok: false, error: '只有存活玩家可以发言' };
    if (this.state.phase !== 'DAY_SPEECH' && this.state.phase !== 'FREE_TALK' && this.state.phase !== 'PK_SPEECH') {
      return { ok: false, error: '当前阶段不可公聊插话' };
    }
    const trimmed = text.trim().slice(0, 300);
    if (!trimmed) return { ok: false, error: '发言不能为空' };
    this.emit({ type: 'CHAT', seat, text: trimmed });
    return { ok: true, events: this.state.publicEvents.slice(startIdx) };
  }

  submitJudgeQa(questionSeat: number, question: string, answer: string): void {
    this.emit({ type: 'JUDGE_QA', questionSeat, question: question.trim().slice(0, 200), answer });
  }

  tick(now: number): PublicEvent[] {
    this.touchClock(now);
    const startIdx = this.state.publicEvents.length;
    if (this.state.phase === 'GAME_OVER' || this.state.deadlineTs === null) return [];
    if (this.clock < this.state.deadlineTs) return [];
    // 后续任务在 switch 中添加各超时分支
    return this.state.publicEvents.slice(startIdx);
  }

  protected emit(e: PublicEvent): void {
    this.state.publicEvents.push(e);
  }

  protected touchClock(now: number): void {
    if (now > this.clock) this.clock = now;
  }

  protected getSeat(seat: number): InternalSeat | undefined {
    return this.state.seats.find(s => s.seat === seat);
  }

  protected aliveSeats(): InternalSeat[] {
    return this.state.seats.filter(s => s.alive).sort((a, b) => a.seat - b.seat);
  }

  protected beginNight(): void {
    this.state.phase = 'NIGHT_WOLF';
    this.state.wolfVotes = {};
    this.state.nightKnifeSeat = null;
    this.state.nightAntidoteUsed = false;
    this.state.nightPoisonSeat = null;
    this.state.nightChecked = false;
    this.state.nightWitchDone = false;
    this.state.votes = {};
    this.state.pkMode = false;
    this.state.pkCandidates = [];
    this.state.currentSpeakerSeat = null;
    this.state.deadlineTs = this.clock + this.timers.nightMs;
    this.emit({ type: 'NIGHT_FALL', day: this.state.day });
  }

  protected enterGameOver(): boolean {
    const w = checkWinner(this.state);
    if (!w) return false;
    this.state.winner = w.winner as Faction;
    this.state.winReason = w.reason;
    this.state.phase = 'GAME_OVER';
    this.state.deadlineTs = null;
    this.state.currentSpeakerSeat = null;
    this.state.pendingHunterSeat = null;
    const reveal = this.state.seats
      .slice()
      .sort((a, b) => a.seat - b.seat)
      .map(s => ({ seat: s.seat, heroId: s.heroId, role: s.role, isHuman: s.isHuman }));
    this.emit({ type: 'GAME_OVER', winner: w.winner, reason: w.reason, reveal });
    return true;
  }

  protected heroName(seat: number): string {
    const s = this.getSeat(seat);
    return s ? getHeroById(s.heroId).name : String(seat);
  }
}
