import { BOARD_PRESETS, DEFAULT_TIMERS, HEROES, getHeroById } from '@wolf/shared';
import type { PlayerAction, PublicEvent, SubmitResult, TimerConfig, Phase, Faction } from '@wolf/shared';
import { createRng } from './random';
import type { Rng } from './random';
import { checkWinner, pickWolfKnifeTarget, tallyVotes } from './rulesMath';
import type { GodState, InternalSeat, DeathCauseInfo } from './state';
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
      case 'wolf_chat':
        err = this.handleWolfChat(seat, action.text);
        break;
      case 'wolf_kill':
        err = this.handleWolfKill(seat, action.targetSeat);
        break;
      case 'seer_check':
        err = this.handleSeerCheck(seat, action.targetSeat);
        break;
      case 'witch_action':
        err = this.handleWitchAction(seat, action.useAntidote, action.poisonTarget);
        break;
      case 'hunter_shoot':
        err = this.handleHunterShoot(seat, action.targetSeat);
        break;
      case 'speech_submit':
        err = this.handleSpeechSubmit(seat, action.text);
        break;
      case 'vote':
        err = this.handleVote(seat, action.targetSeat);
        break;
      default:
        err = '当前阶段不支持该动作';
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

  submitJudgeQa(questionSeat: number, question: string, answer: string): boolean {
    if (this.state.phase === 'GAME_OVER') return false;
    const s = this.getSeat(questionSeat);
    if (!s || !s.alive) return false;
    const trimmed = question.trim().slice(0, 200);
    if (!trimmed) return false;
    this.emit({ type: 'JUDGE_QA', questionSeat, question: trimmed, answer });
    return true;
  }

  tick(now: number): PublicEvent[] {
    this.touchClock(now);
    const startIdx = this.state.publicEvents.length;
    if (this.state.phase === 'GAME_OVER' || this.state.deadlineTs === null) return [];
    if (this.clock < this.state.deadlineTs) return [];
    switch (this.state.phase) {
      case 'NIGHT_WOLF':
        this.afterWolf();
        break;
      case 'NIGHT_SEER':
        this.afterSeer();
        break;
      case 'NIGHT_WITCH':
        this.resolveNight();
        break;
      case 'HUNTER_SHOOT':
        this.finishHunterShot(null);
        break;
      case 'LAST_WORDS':
      case 'DAY_SPEECH':
        if (this.state.currentSpeakerSeat !== null) {
          this.emit({
            type: 'SPEECH',
            seat: this.state.currentSpeakerSeat,
            kind: this.state.phase === 'LAST_WORDS' ? 'last_words' : 'speech',
            text: this.state.phase === 'LAST_WORDS' ? '（超时未发表遗言）' : '（发言超时，主持人收尾）',
          });
          this.advanceCurrentSpeechQueue();
        }
        break;
      case 'PK_SPEECH':
        if (this.state.currentSpeakerSeat !== null) {
          this.emit({ type: 'SPEECH', seat: this.state.currentSpeakerSeat, kind: 'pk', text: '（发言超时，主持人收尾）' });
          this.advanceCurrentSpeechQueue();
        }
        break;
      case 'FREE_TALK':
        this.startVoting(false);
        break;
      case 'VOTING':
        this.resolveVotes();
        break;
      default:
        break;
    }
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

  private handleWolfChat(seat: number, text: string): string | null {
    if (this.state.phase !== 'NIGHT_WOLF') return '当前不是狼人行动阶段';
    const s = this.getSeat(seat);
    if (!s || !s.alive || s.role !== 'wolf') return '只有存活狼人可以发言';
    const trimmed = text.trim().slice(0, 200);
    if (!trimmed) return '狼队发言不能为空';
    this.state.wolfChat.push({ seat, day: this.state.day, text: trimmed });
    return null;
  }

  private handleWolfKill(seat: number, targetSeat: number): string | null {
    if (this.state.phase !== 'NIGHT_WOLF') return '当前不是狼人刀人阶段';
    const s = this.getSeat(seat);
    if (!s || !s.alive || s.role !== 'wolf') return '只有存活狼人可以刀人';
    const t = this.getSeat(targetSeat);
    if (!t || !t.alive) return '刀人目标必须存活';
    if (t.role === 'wolf') return '狼人不可自刀或刀队友';
    this.state.wolfVotes[seat] = targetSeat;
    const wolvesAlive = this.aliveSeats().filter(x => x.role === 'wolf');
    const allVoted = wolvesAlive.every(w => Object.prototype.hasOwnProperty.call(this.state.wolfVotes, w.seat));
    if (allVoted) this.afterWolf();
    return null;
  }

  private afterWolf(): void {
    this.state.nightKnifeSeat = pickWolfKnifeTarget(this.state.wolfVotes, this.rng);
    if (this.aliveSeats().some(s => s.role === 'seer')) {
      this.state.phase = 'NIGHT_SEER';
      this.state.deadlineTs = this.clock + this.timers.nightMs;
    } else {
      this.afterSeer();
    }
  }

  private handleSeerCheck(seat: number, targetSeat: number): string | null {
    if (this.state.phase !== 'NIGHT_SEER') return '当前不是预言家验人阶段';
    const s = this.getSeat(seat);
    if (!s || !s.alive || s.role !== 'seer') return '只有存活预言家可以验人';
    if (this.state.nightChecked) return '本夜已查验';
    const t = this.getSeat(targetSeat);
    if (!t || !t.alive) return '验人目标必须存活';
    if (targetSeat === seat) return '不可查验自己';
    this.state.nightChecked = true;
    this.state.seerResults.push({ seat: targetSeat, isWolf: t.role === 'wolf' });
    this.afterSeer();
    return null;
  }

  private afterSeer(): void {
    if (this.aliveSeats().some(s => s.role === 'witch')) {
      this.state.phase = 'NIGHT_WITCH';
      this.state.deadlineTs = this.clock + this.timers.nightMs;
    } else {
      this.resolveNight();
    }
  }

  private handleWitchAction(seat: number, useAntidote: boolean, poisonTarget: number | null): string | null {
    if (this.state.phase !== 'NIGHT_WITCH') return '当前不是女巫行动阶段';
    const s = this.getSeat(seat);
    if (!s || !s.alive || s.role !== 'witch') return '只有存活女巫可以行动';
    if (this.state.nightWitchDone) return '本夜已行动';
    if (useAntidote && poisonTarget !== null) return '同一夜解药与毒药不可同时使用';
    if (useAntidote) {
      if (!s.antidote) return '解药已用完';
      if (this.state.nightKnifeSeat === null) return '今夜没有刀口，不能使用解药';
      if (this.state.nightKnifeSeat === seat) return '女巫全程不可自救';
    }
    if (poisonTarget !== null) {
      if (!s.poison) return '毒药已用完';
      const t = this.getSeat(poisonTarget);
      if (!t || !t.alive) return '毒杀目标必须存活';
    }
    if (useAntidote) {
      s.antidote = false;
      this.state.nightAntidoteUsed = true;
    }
    if (poisonTarget !== null) {
      s.poison = false;
      this.state.nightPoisonSeat = poisonTarget;
    }
    this.state.nightWitchDone = true;
    this.resolveNight();
    return null;
  }

  private resolveNight(): void {
    const deadMap = new Map<number, DeathCauseInfo>();
    if (this.state.nightKnifeSeat !== null && !this.state.nightAntidoteUsed) {
      deadMap.set(this.state.nightKnifeSeat, { seat: this.state.nightKnifeSeat, poisoned: false });
    }
    if (this.state.nightPoisonSeat !== null) {
      deadMap.set(this.state.nightPoisonSeat, { seat: this.state.nightPoisonSeat, poisoned: true });
    }
    const dead = [...deadMap.values()].sort((a, b) => a.seat - b.seat);
    for (const d of dead) {
      const s = this.getSeat(d.seat);
      if (s) s.alive = false;
    }
    this.emit({ type: 'DAY_BREAK', day: this.state.day, deadSeats: dead.map(d => d.seat) });
    this.enterDeathResolution(dead, 'DAY_SPEECH');
  }

  private enterDeathResolution(dead: DeathCauseInfo[], after: 'DAY_SPEECH' | 'NEXT_NIGHT'): void {
    this.state.resolutionDead = [...dead];
    this.state.afterDeathTarget = after;
    if (this.enterGameOver()) return;
    this.startHunterOrAfter();
  }

  private startHunterOrAfter(): void {
    if (!this.state.hunterShotUsed) {
      const hunterDeath = this.state.resolutionDead.find(d => {
        const s = this.getSeat(d.seat);
        return s?.role === 'hunter' && !d.poisoned;
      });
      if (hunterDeath) {
        this.state.hunterShotUsed = true;
        this.state.pendingHunterSeat = hunterDeath.seat;
        this.state.phase = 'HUNTER_SHOOT';
        this.state.currentSpeakerSeat = null;
        this.state.deadlineTs = this.clock + this.timers.voteMs;
        return;
      }
    }
    this.finishHunterStage();
  }

  private handleHunterShoot(seat: number, targetSeat: number | null): string | null {
    if (this.state.phase !== 'HUNTER_SHOOT' || this.state.pendingHunterSeat !== seat) return '当前不由你开枪';
    if (targetSeat !== null) {
      const t = this.getSeat(targetSeat);
      if (!t || !t.alive) return '开枪目标必须是存活玩家';
    }
    this.finishHunterShot(targetSeat);
    return null;
  }

  private finishHunterShot(targetSeat: number | null): void {
    const hunterSeat = this.state.pendingHunterSeat;
    if (hunterSeat === null) return;
    this.state.pendingHunterSeat = null;
    this.emit({ type: 'HUNTER_SHOT', hunterSeat, targetSeat });
    if (targetSeat !== null) {
      const t = this.getSeat(targetSeat);
      if (t && t.alive) {
        t.alive = false;
        this.state.resolutionDead.push({ seat: targetSeat, poisoned: false });
        this.state.resolutionDead.sort((a, b) => a.seat - b.seat);
      }
    }
    this.finishHunterStage();
  }

  private finishHunterStage(): void {
    if (this.enterGameOver()) return;
    if (this.state.day === 1 && this.state.resolutionDead.length > 0) {
      this.state.speechQueue = [...new Set(this.state.resolutionDead.map(d => d.seat))].sort((a, b) => a - b);
      this.advanceToNextSpeakerInQueue('LAST_WORDS');
      return;
    }
    this.finishAfterDeath();
  }

  private advanceToNextSpeakerInQueue(phase: 'LAST_WORDS' | 'DAY_SPEECH'): void {
    if (this.state.speechQueue.length === 0) {
      this.finishAfterDeath();
      return;
    }
    this.state.phase = phase;
    this.state.currentSpeakerSeat = this.state.speechQueue[0];
    this.state.deadlineTs = this.clock + this.timers.speechMs;
  }

  private handleSpeechSubmit(seat: number, text: string): string | null {
    if (this.state.phase !== 'LAST_WORDS' && this.state.phase !== 'DAY_SPEECH' && this.state.phase !== 'PK_SPEECH') {
      return '当前阶段不可提交正式发言';
    }
    if (seat !== this.state.currentSpeakerSeat) return '还没轮到你发言';
    const trimmed = text.trim().slice(0, 500);
    if (!trimmed) return '发言不能为空';
    const kind = this.state.phase === 'LAST_WORDS' ? 'last_words' : this.state.phase === 'PK_SPEECH' ? 'pk' : 'speech';
    this.emit({ type: 'SPEECH', seat, kind, text: trimmed });
    this.advanceCurrentSpeechQueue();
    return null;
  }

  private advanceCurrentSpeechQueue(): void {
    this.state.speechQueue.shift();
    if (this.state.speechQueue.length > 0) {
      this.state.currentSpeakerSeat = this.state.speechQueue[0];
      this.state.deadlineTs = this.clock + this.timers.speechMs;
      return;
    }
    this.state.currentSpeakerSeat = null;
    if (this.state.phase === 'LAST_WORDS') {
      this.finishAfterDeath();
    } else if (this.state.phase === 'DAY_SPEECH') {
      this.startFreeTalk();
    } else if (this.state.phase === 'PK_SPEECH') {
      this.startVoting(true);
    }
  }

  private startDaySpeech(): void {
    this.state.votes = {};
    this.state.pkMode = false;
    this.state.pkCandidates = [];
    this.state.speechQueue = this.aliveSeats().map(s => s.seat);
    if (this.state.speechQueue.length === 0) {
      this.enterGameOver();
      return;
    }
    this.state.phase = 'DAY_SPEECH';
    this.state.currentSpeakerSeat = this.state.speechQueue[0];
    this.state.deadlineTs = this.clock + this.timers.speechMs;
  }

  private startFreeTalk(): void {
    this.state.phase = 'FREE_TALK';
    this.state.currentSpeakerSeat = null;
    this.state.deadlineTs = this.clock + this.timers.freeTalkMs;
  }

  private finishAfterDeath(): void {
    const target = this.state.afterDeathTarget ?? 'DAY_SPEECH';
    this.state.resolutionDead = [];
    this.state.afterDeathTarget = null;
    if (this.enterGameOver()) return;
    if (target === 'DAY_SPEECH') this.startDaySpeech();
    else this.startNextNight();
  }

  private startNextNight(): void {
    this.state.day += 1;
    this.beginNight();
  }

  private startVoting(isPk: boolean): void {
    this.state.phase = 'VOTING';
    this.state.pkMode = isPk;
    this.state.votes = {};
    this.state.currentSpeakerSeat = null;
    this.state.deadlineTs = this.clock + this.timers.voteMs;
  }

  private eligibleVoters(): number[] {
    return this.aliveSeats()
      .map(s => s.seat)
      .filter(seat => !(this.state.pkMode && this.state.pkCandidates.includes(seat)));
  }

  private handleVote(seat: number, targetSeat: number | null): string | null {
    if (this.state.phase !== 'VOTING') return '当前不是投票阶段';
    const s = this.getSeat(seat);
    if (!s || !s.alive) return '只有存活玩家可以投票';
    if (Object.prototype.hasOwnProperty.call(this.state.votes, seat)) return '已投票，不可更改';
    if (this.state.pkMode && this.state.pkCandidates.includes(seat)) return 'PK 候选者本轮不能投票';
    if (targetSeat !== null) {
      const t = this.getSeat(targetSeat);
      if (!t || !t.alive) return '投票目标必须存活';
      if (this.state.pkMode && !this.state.pkCandidates.includes(targetSeat)) return '本轮只能投给 PK 候选者';
    }
    this.state.votes[seat] = targetSeat;
    const expected = this.eligibleVoters();
    const allVoted = expected.every(v => Object.prototype.hasOwnProperty.call(this.state.votes, v));
    if (allVoted) this.resolveVotes();
    return null;
  }

  private resolveVotes(): void {
    for (const v of this.eligibleVoters()) {
      if (!Object.prototype.hasOwnProperty.call(this.state.votes, v)) this.state.votes[v] = null;
    }
    const { votesList, topSeats } = tallyVotes(this.state.votes);
    this.emit({ type: 'VOTE_RESULT', day: this.state.day, votes: votesList });
    const wasPk = this.state.pkMode;

    if (topSeats.length === 1) {
      const exiled = topSeats[0];
      this.state.votes = {};
      this.state.pkMode = false;
      this.state.pkCandidates = [];
      const target = this.getSeat(exiled);
      if (target) target.alive = false;
      this.emit({ type: 'EXILE', seat: exiled });
      this.enterDeathResolution([{ seat: exiled, poisoned: false }], 'NEXT_NIGHT');
      return;
    }

    if (!wasPk && topSeats.length >= 2) {
      this.state.pkMode = true;
      this.state.pkCandidates = [...topSeats];
      this.state.votes = {};
      this.emit({ type: 'PK_START', candidates: [...topSeats] });
      this.state.speechQueue = [...topSeats];
      this.state.phase = 'PK_SPEECH';
      this.state.currentSpeakerSeat = this.state.speechQueue[0];
      this.state.deadlineTs = this.clock + this.timers.speechMs;
      return;
    }

    // 二次平票或全员弃票 -> 平安日进入下一夜
    this.state.votes = {};
    this.state.pkMode = false;
    this.state.pkCandidates = [];
    this.emit({ type: 'PEACE_DAY', day: this.state.day });
    this.startNextNight();
  }
}
