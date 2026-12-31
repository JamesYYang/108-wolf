import { randomUUID } from 'node:crypto';
import { HEROES, getHeroById, computeSpeechHintTurnKey, isSpeechHintPhase } from '@wolf/shared';
import type {
  PlayerAction, PublicEvent, ServerMessage, TimerConfig, RoomStatus, LobbyMemberView, GameOverSummaryData, DiaryEntry, SpeechHintTone,
} from '@wolf/shared';
import { GameEngine } from '../engine/GameEngine';
import { createRng } from '../engine/random';
import type { Rng } from '../engine/random';
import type { LLMClient } from '../ai/llmGateway';
import { LLMGateway } from '../ai/llmGateway';
import { FakeLLMClient } from '../ai/fakeLLM';
import { PlayerAgent } from '../ai/playerAgent';
import { RefereeAI, shouldNarrate } from '../ai/referee';
import { fallbackWolfTarget, fallbackSeerTarget, fallbackVote, fallbackSpeech } from '../ai/fallback';

export interface SessionCallbacks {
  sendToPlayer(playerId: string, msg: ServerMessage): void;
  broadcast(msg: ServerMessage): void;
}

export interface GameSessionOptions {
  roomCode: string;
  llm: LLMClient;
  callbacks: SessionCallbacks;
  rng?: Rng;
  timers?: Partial<TimerConfig>;
  streamDelayMs?: number;
  turnDelayMs?: number;
  judgeCooldownMs?: number;
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export class GameSession {
  private readonly roomCode: string;
  private readonly llm: LLMClient;
  private readonly callbacks: SessionCallbacks;
  private readonly rng: Rng;
  private readonly timers: Partial<TimerConfig>;
  private readonly streamDelayMs: number;
  private readonly turnDelayMs: number;
  private readonly judgeCooldownMs: number;
  private readonly referee: RefereeAI;

  private status: RoomStatus = 'LOBBY';
  private boardSize: 6 | 9 = 9;
  private autoHostByAI = true;
  private deadFullView = false;

  private members: { playerId: string; heroId: number }[] = [];
  private hostPlayerId: string | null = null;
  private connected = new Set<string>();

  private engine: GameEngine | null = null;
  private agents = new Map<number, PlayerAgent>();

  private publicCursor = 0;
  private roundId = 0;
  private disposed = false;

  private timerHandle: ReturnType<typeof setTimeout> | null = null;
  private extraTimers = new Set<ReturnType<typeof setTimeout>>();
  private inFlight = new Set<string>();
  private freeTalkPlanKey: string | null = null;
  private judgeChain: Promise<void> = Promise.resolve();
  private judgeCooldownMap = new Map<string, number>();
  private hintInFlight = new Map<string, { latestReqId: string }>();
  private hintLastStartAt = new Map<string, number>();
  private fallbacks = 0;
  private baselineUsage = { promptTokens: 0, completionTokens: 0, calls: 0 };
  private gameOverHandled = false;
  private lastGameOverSummary: GameOverSummaryData | null = null;

  constructor(options: GameSessionOptions) {
    this.roomCode = options.roomCode;
    this.llm = options.llm;
    this.callbacks = options.callbacks;
    this.rng = options.rng ?? createRng(Date.now());
    this.timers = options.timers ?? {};
    this.streamDelayMs = options.streamDelayMs ?? 130;
    this.turnDelayMs = options.turnDelayMs ?? 1800;
    this.judgeCooldownMs = options.judgeCooldownMs ?? 10000;
    this.referee = new RefereeAI(options.llm);
  }

  getStatus(): RoomStatus { return this.status; }
  getBoardSize(): 6 | 9 { return this.boardSize; }
  getMemberCount(): number { return this.members.length; }
  getHostPlayerId(): string | null { return this.hostPlayerId; }
  isPlayerConnected(playerId: string): boolean { return this.connected.has(playerId); }

  hasPlayer(playerId: string): boolean {
    return this.members.some(m => m.playerId === playerId);
  }

  getSeatForPlayer(playerId: string): number | null {
    if (!this.engine) return null;
    return this.engine.getState().seats.find(s => s.isHuman && s.playerId === playerId)?.seat ?? null;
  }

  addPlayer(playerId: string): boolean {
    if (this.disposed) return false;
    if (this.status !== 'LOBBY') return this.hasPlayer(playerId);
    if (this.members.some(m => m.playerId === playerId)) {
      this.connected.add(playerId);
      this.broadcastRoomState();
      return true;
    }
    if (this.members.length >= this.boardSize) return false;
    const used = new Set(this.members.map(m => m.heroId));
    const candidates = HEROES.filter(h => !used.has(h.id));
    const heroId = this.rng.pick(candidates.length ? candidates : HEROES).id;
    this.members.push({ playerId, heroId });
    this.connected.add(playerId);
    if (!this.hostPlayerId) this.hostPlayerId = playerId;
    this.broadcastRoomState();
    return true;
  }

  removePlayer(playerId: string): void {
    this.connected.delete(playerId);
    if (this.status === 'LOBBY') {
      this.members = this.members.filter(m => m.playerId !== playerId);
      if (this.hostPlayerId === playerId) this.hostPlayerId = this.members[0]?.playerId ?? null;
      this.broadcastRoomState();
    } else if (this.status === 'PLAYING') {
      this.pumpAI();
    }
  }

  setConnected(playerId: string, connected: boolean): void {
    if (connected) this.connected.add(playerId);
    else {
      this.connected.delete(playerId);
      if (this.status === 'PLAYING') this.pumpAI();
    }
  }

  reconnectPlayer(playerId: string): boolean {
    if (!this.hasPlayer(playerId)) return false;
    this.connected.add(playerId);
    this.broadcastRoomState();
    if (this.engine) {
      const seat = this.getSeatForPlayer(playerId);
      if (seat !== null) {
        this.callbacks.sendToPlayer(playerId, { type: 'view', view: this.engine.getViewFor(seat) });
      }
      if (this.status === 'GAME_OVER' && this.lastGameOverSummary) {
        this.callbacks.sendToPlayer(playerId, { type: 'game_over', ...this.lastGameOverSummary });
      }
    }
    return true;
  }

  setOptions(playerId: string, opts: { boardSize?: 6 | 9; autoHostByAI?: boolean; deadFullView?: boolean }): void {
    if (this.status !== 'LOBBY' || playerId !== this.hostPlayerId) {
      this.callbacks.sendToPlayer(playerId, { type: 'error', message: '只有房主可以在等待大厅修改房间设置' });
      return;
    }
    if (opts.boardSize !== undefined) {
      if (opts.boardSize < this.members.length) {
        this.callbacks.sendToPlayer(playerId, { type: 'error', message: '当前已加入人数超过该板子人数，无法切换' });
        return;
      }
      this.boardSize = opts.boardSize;
    }
    if (opts.autoHostByAI !== undefined) this.autoHostByAI = opts.autoHostByAI;
    if (opts.deadFullView !== undefined) this.deadFullView = opts.deadFullView;
    this.broadcastRoomState();
  }

  startGame(playerId: string): void {
    if (playerId !== this.hostPlayerId) {
      this.callbacks.sendToPlayer(playerId, { type: 'error', message: '只有房主可以开始游戏' });
      return;
    }
    if (this.status !== 'LOBBY') return;
    if (this.members.length > this.boardSize) {
      this.callbacks.sendToPlayer(playerId, { type: 'error', message: '人数超过板子上限' });
      return;
    }
    this.clearAllTimers();
    this.roundId++;
    this.inFlight.clear();
    this.agents.clear();
    this.fallbacks = 0;
    this.gameOverHandled = false;
    this.lastGameOverSummary = null;
    this.judgeCooldownMap.clear();
    this.hintInFlight.clear(); this.hintLastStartAt.clear();
    this.judgeChain = Promise.resolve();
    this.freeTalkPlanKey = null;
    this.publicCursor = 0;

    this.baselineUsage = this.readGatewayUsage();
    this.engine = new GameEngine({
      boardSize: this.boardSize,
      humans: this.members.map(m => ({ playerId: m.playerId })),
      timers: this.timers,
      seed: Math.floor(this.rng.next() * 1000000000),
    });
    this.status = 'PLAYING';
    this.broadcastRoomState();
    this.afterEngineStep();
  }

  restartToLobby(playerId: string): void {
    if (this.status !== 'GAME_OVER' || playerId !== this.hostPlayerId) {
      this.callbacks.sendToPlayer(playerId, { type: 'error', message: '只有房主可以在终局后重开回大厅' });
      return;
    }
    this.clearAllTimers();
    this.roundId++;
    this.engine = null;
    this.status = 'LOBBY';
    this.inFlight.clear();
    this.hintInFlight.clear(); this.hintLastStartAt.clear();
    this.agents.clear();
    this.publicCursor = 0;
    this.gameOverHandled = false;
    this.lastGameOverSummary = null;
    this.members = this.members.filter(m => this.connected.has(m.playerId));
    if (!this.members.some(m => m.playerId === this.hostPlayerId)) {
      this.hostPlayerId = this.members[0]?.playerId ?? null;
    }
    this.broadcastRoomState();
  }

  submitHumanAction(playerId: string, action: PlayerAction): void {
    if (this.disposed || !this.engine || this.status !== 'PLAYING') {
      this.callbacks.sendToPlayer(playerId, { type: 'error', message: '当前不在对局中' });
      return;
    }
    const seat = this.getSeatForPlayer(playerId);
    if (seat === null) return;
    const res = this.engine.submitAction(seat, action, Date.now());
    if (!res.ok) {
      this.callbacks.sendToPlayer(playerId, { type: 'error', message: res.error });
      return;
    }
    this.afterEngineStep();
  }

  submitHumanChat(playerId: string, text: string): void {
    if (this.disposed || !this.engine || this.status !== 'PLAYING') return;
    const seat = this.getSeatForPlayer(playerId);
    if (seat === null) return;
    const res = this.engine.submitChat(seat, text, Date.now());
    if (!res.ok) {
      this.callbacks.sendToPlayer(playerId, { type: 'error', message: res.error });
      return;
    }
    this.afterEngineStep();
  }

  askJudge(playerId: string, question: string): void {
    if (this.disposed || !this.engine || this.status !== 'PLAYING') {
      this.callbacks.sendToPlayer(playerId, { type: 'error', message: '当前阶段不能向法官提问' });
      return;
    }
    const seat = this.getSeatForPlayer(playerId);
    if (seat === null) return;
    const view = this.engine.getViewFor(seat);
    if (!view.me.alive) {
      this.callbacks.sendToPlayer(playerId, { type: 'error', message: '出局玩家不能向法官提问' });
      return;
    }
    const now = Date.now();
    if (now - (this.judgeCooldownMap.get(playerId) ?? -1e15) < this.judgeCooldownMs) {
      this.callbacks.sendToPlayer(playerId, { type: 'error', message: '提问太频繁，请稍后再问公孙胜' });
      return;
    }
    const trimmed = question.trim().slice(0, 200);
    if (!trimmed) return;
    this.judgeCooldownMap.set(playerId, now);
    const gen = this.roundId;
    const phaseAtAsk = view.phase;
    const seatsAtAsk = view.seats;
    void (async () => {
      try {
        const answer = await this.referee.answerRuleQuestion(trimmed, { phase: phaseAtAsk, seats: seatsAtAsk });
        if (this.disposed || gen !== this.roundId || !this.engine) return;
        if (this.engine.submitJudgeQa(seat, trimmed, answer)) this.afterEngineStep();
      } catch {
        // RefereeAI 内部已有兜底，这里仅防御意外异常
      }
    })();
  }

  requestSpeechHint(playerId: string, reqId: string, tone: SpeechHintTone | null): void {
    if (this.disposed || !this.engine || this.status !== 'PLAYING') return;
    const seat = this.getSeatForPlayer(playerId);
    if (seat === null) return;
    const view = this.engine.getViewFor(seat);
    if (!isSpeechHintPhase(view.phase) || view.currentSpeakerSeat !== seat || this.isAICtrl(seat)) return;

    const turnKey = computeSpeechHintTurnKey(view);
    const inflightKey = seat + '|' + turnKey + '|' + (tone ?? 'auto');
    const existing = this.hintInFlight.get(inflightKey);
    if (existing) {
      existing.latestReqId = reqId;
      return;
    }
    const cooldownKey = seat + '|' + turnKey;
    const now = Date.now();
    if (now - (this.hintLastStartAt.get(cooldownKey) ?? -1e15) < 3000) return;
    this.hintLastStartAt.set(cooldownKey, now);
    this.hintInFlight.set(inflightKey, { latestReqId: reqId });

    const gen = this.roundId;
    const label = view.phase === 'LAST_WORDS' ? '遗言' : view.phase === 'PK_SPEECH' ? 'PK 拉票发言' : '白天正式发言';
    const heroId = this.engine.getState().seats.find(s => s.seat === seat)?.heroId ?? 1;
    void (async () => {
      try {
        let text = '';
        try {
          const agent = new PlayerAgent(seat, heroId, this.llm);
          text = await agent.speechHint(view, label, tone);
        } catch {
          text = fallbackSpeech(view, this.rng).trim().slice(0, 150);
        }
        if (this.disposed || !this.engine || gen !== this.roundId) return;
        if (this.getSeatForPlayer(playerId) !== seat) return;
        const cur = this.engine.getViewFor(seat);
        if (!isSpeechHintPhase(cur.phase) || computeSpeechHintTurnKey(cur) !== turnKey) return;
        if (cur.currentSpeakerSeat !== seat || this.isAICtrl(seat)) return;
        const finalText = text.trim().slice(0, 150);
        if (!finalText) return;
        const entry = this.hintInFlight.get(inflightKey);
        this.callbacks.sendToPlayer(playerId, { type: 'speech_hint', reqId: entry?.latestReqId ?? reqId, text: finalText });
      } finally {
        this.hintInFlight.delete(inflightKey);
      }
    })();
  }

  dispose(): void {
    this.disposed = true;
    this.roundId++;
    this.clearAllTimers();
    this.inFlight.clear();
    this.hintInFlight.clear(); this.hintLastStartAt.clear();
  }

  private clearAllTimers(): void {
    if (this.timerHandle) {
      clearTimeout(this.timerHandle);
      this.timerHandle = null;
    }
    for (const h of this.extraTimers) clearTimeout(h);
    this.extraTimers.clear();
    this.freeTalkPlanKey = null;
  }

  private lobbyMembersView(): LobbyMemberView[] {
    return this.members.map((m, i) => {
      const h = getHeroById(m.heroId);
      return { key: String(i + 1), heroId: m.heroId, nickname: h.nickname, name: h.name };
    });
  }

  private broadcastRoomState(): void {
    // room_state 内含接收者专属的 isHost，逐个发送给成员（绝不带 playerId / isHuman）
    for (const m of this.members) {
      if (!this.connected.has(m.playerId)) continue;
      this.callbacks.sendToPlayer(m.playerId, {
        type: 'room_state',
        roomCode: this.roomCode,
        status: this.status,
        boardSize: this.boardSize,
        autoHostByAI: this.autoHostByAI,
        deadFullView: this.deadFullView,
        isHost: m.playerId === this.hostPlayerId,
        members: this.lobbyMembersView(),
      });
    }
  }

  private isAICtrl(seatNo: number): boolean {
    if (!this.engine) return false;
    const s = this.engine.getState().seats.find(x => x.seat === seatNo);
    if (!s) return false;
    if (!s.isHuman) return true;
    if (this.autoHostByAI && !this.connected.has(s.playerId)) return true;
    return false;
  }

  private getAgent(seatNo: number): PlayerAgent {
    let a = this.agents.get(seatNo);
    if (!a) {
      const s = this.engine!.getState().seats.find(x => x.seat === seatNo)!;
      a = new PlayerAgent(seatNo, s.heroId, this.llm);
      this.agents.set(seatNo, a);
    }
    return a;
  }

  private afterEngineStep(): void {
    if (this.disposed || !this.engine) return;
    const eng = this.engine;
    const all = eng.getPublicEvents();
    const fresh = all.slice(this.publicCursor);
    this.publicCursor = all.length;

    if (fresh.length) {
      this.callbacks.broadcast({ type: 'events', events: structuredClone(fresh) as PublicEvent[] });
    }

    if (eng.getPhase() === 'GAME_OVER') {
      this.handleGameOverOnce();
      return;
    }

    const gen = this.roundId;
    const publicSeats = eng.getViewFor(eng.getState().seats[0].seat).seats;
    for (const ev of fresh) {
      if (!shouldNarrate(ev)) continue;
      const evCopy = structuredClone(ev);
      this.judgeChain = this.judgeChain.then(async () => {
        if (this.disposed || gen !== this.roundId) return;
        const text = await this.referee.narrate(evCopy, publicSeats);
        if (this.disposed || gen !== this.roundId || !text) return;
        await this.streamText(null, 'judge', text, gen);
      }).catch(() => {});
    }

    if (fresh.some(e => e.type === 'NIGHT_FALL')) {
      for (const s of eng.getState().seats) {
        if (s.alive && this.isAICtrl(s.seat)) {
          void this.getAgent(s.seat).compressMemory(eng.getViewFor(s.seat));
        }
      }
    }

    this.pushViews();

    if (eng.getPhase() !== 'FREE_TALK') {
      for (const h of this.extraTimers) clearTimeout(h);
      this.extraTimers.clear();
      this.freeTalkPlanKey = null;
    }

    if (this.timerHandle) clearTimeout(this.timerHandle);
    this.timerHandle = null;
    const dl = eng.getDeadline();
    if (dl !== null) {
      this.timerHandle = setTimeout(() => {
        this.timerHandle = null;
        if (this.disposed || !this.engine || this.engine.getPhase() === 'GAME_OVER') return;
        this.engine.tick(Date.now());
        this.afterEngineStep();
      }, Math.max(10, dl - Date.now()));
    }

    this.pumpAI();
  }

  private pushViews(): void {
    if (!this.engine) return;
    const eng = this.engine;
    for (const m of this.members) {
      if (!this.connected.has(m.playerId)) continue;
      const seat = this.getSeatForPlayer(m.playerId);
      if (seat !== null) {
        this.callbacks.sendToPlayer(m.playerId, { type: 'view', view: eng.getViewFor(seat) });
      }
    }
  }

  private handleGameOverOnce(): void {
    if (this.gameOverHandled || !this.engine) return;
    this.gameOverHandled = true;
    this.clearAllTimers();
    this.status = 'GAME_OVER';
    this.broadcastRoomState();
    this.pushViews();

    const eng = this.engine;
    const goEv = [...eng.getPublicEvents()].reverse().find(e => e.type === 'GAME_OVER') as Extract<PublicEvent, { type: 'GAME_OVER' }> | undefined;
    const reveal = goEv
      ? goEv.reveal
      : eng.getState().seats.map(s => ({ seat: s.seat, heroId: s.heroId, role: s.role, isHuman: s.isHuman }));

    const diaries: GameOverSummaryData['diaries'] = [];
    const sortedAgents = [...this.agents.entries()].sort((a, b) => a[0] - b[0]);
    for (const [seat, agent] of sortedAgents) {
      const entries = agent.getDiary();
      if (entries.length > 0) {
        const s = eng.getState().seats.find(x => x.seat === seat)!;
        diaries.push({ seat, heroName: getHeroById(s.heroId).name, entries: entries as DiaryEntry[] });
      }
    }

    const curUsage = this.readGatewayUsage();

    const baseSummary: GameOverSummaryData = {
      reveal,
      diaries,
      usage: {
        promptTokens: Math.max(0, curUsage.promptTokens - this.baselineUsage.promptTokens),
        completionTokens: Math.max(0, curUsage.completionTokens - this.baselineUsage.completionTokens),
        calls: Math.max(0, curUsage.calls - this.baselineUsage.calls),
        fallbacks: this.fallbacks,
      },
      comment: '胜负已分，公孙胜正在掐指复盘，判词即刻呈上……',
    };
    this.lastGameOverSummary = baseSummary;
    this.callbacks.broadcast({ type: 'game_over', ...baseSummary });

    const gen = this.roundId;
    void (async () => {
      try {
        const winner = goEv ? goEv.winner : (reveal.filter(r => r.role === 'wolf').length ? 'wolf' : 'good');
        const reason = goEv ? goEv.reason : '对局结束';
        const comment = await this.referee.commentOnGameOver({
          winner: winner as 'wolf' | 'good',
          reason,
          reveal,
          seats: eng.getViewFor(1).seats,
        });
        if (this.disposed || gen !== this.roundId || !this.lastGameOverSummary) return;
        this.lastGameOverSummary = { ...this.lastGameOverSummary, comment };
        this.callbacks.broadcast({ type: 'game_over', ...this.lastGameOverSummary });
      } catch {
        // 保留兜底判词
      }
    })();
  }

  private async streamText(seat: number | null, kind: 'judge' | 'speech' | 'chat', text: string, gen: number): Promise<void> {
    const streamId = randomUUID();
    const chars = [...text];
    if (this.streamDelayMs <= 0) {
      for (let i = 0; i < chars.length; i += 50) {
        if (this.disposed || gen !== this.roundId) return;
        const piece = chars.slice(i, i + 50).join('');
        this.callbacks.broadcast({ type: 'stream', streamId, kind, seat, text: piece, done: false });
      }
    } else {
      let i = 0;
      while (i < chars.length) {
        if (this.disposed || gen !== this.roundId) return;
        const step = this.rng.next() < 0.5 ? 2 : 3;
        const piece = chars.slice(i, i + step).join('');
        i += step;
        this.callbacks.broadcast({ type: 'stream', streamId, kind, seat, text: piece, done: false });
        const delay = kind === 'judge'
          ? Math.round(this.streamDelayMs * 0.6)
          : Math.round(this.streamDelayMs * (0.85 + this.rng.next() * 0.35));
        await sleep(delay);
      }
    }
    if (!this.disposed && gen === this.roundId) {
      this.callbacks.broadcast({ type: 'stream', streamId, kind, seat, text: '', done: true });
    }
  }

  private readGatewayUsage(): { promptTokens: number; completionTokens: number; calls: number } {
    if (this.llm instanceof LLMGateway) return { ...this.llm.getUsage() };
    if (this.llm instanceof FakeLLMClient) return { ...this.llm.usage };
    return { promptTokens: 0, completionTokens: 0, calls: 0 };
  }

  private isFresh(gen: number, phase: string, deadline: number | null, seat?: number): boolean {
    return !this.disposed && gen === this.roundId && this.engine !== null &&
      this.engine.getPhase() === phase && this.engine.getDeadline() === deadline &&
      (seat === undefined || this.isAICtrl(seat));
  }

  private launchAi(key: string, work: () => Promise<void>): void {
    if (this.inFlight.has(key) || this.disposed) return;
    this.inFlight.add(key);
    void (async () => {
      try {
        await work();
      } catch {
        // 防御意外错误，确保 finally 释放 inFlight 并推进 pump
      } finally {
        this.inFlight.delete(key);
        if (!this.disposed) this.afterEngineStep();
      }
    })();
  }

  private pumpAI(): void {
    if (!this.engine || this.disposed || this.status !== 'PLAYING') return;
    const eng = this.engine;
    const phase = eng.getPhase();
    if (phase === 'GAME_OVER') return;
    const gen = this.roundId;
    const deadline = eng.getDeadline();

    if (phase === 'NIGHT_WOLF') {
      for (const s of eng.getState().seats) {
        if (!s.alive || s.role !== 'wolf' || !this.isAICtrl(s.seat)) continue;
        const wv = eng.getViewFor(s.seat).me.wolfVotes || {};
        if (Object.prototype.hasOwnProperty.call(wv, s.seat)) continue;
        const key = gen + ':' + phase + ':' + s.seat + ':' + deadline;
        this.launchAi(key, async () => {
          if (this.turnDelayMs > 0) await sleep(this.turnDelayMs * (0.7 + this.rng.next() * 0.9));
          if (!this.isFresh(gen, phase, deadline, s.seat)) return;
          let targetSeat: number;
          let chat = '';
          try {
            const r = await this.getAgent(s.seat).wolfNight(eng.getViewFor(s.seat));
            targetSeat = r.targetSeat;
            chat = r.chat;
          } catch {
            if (!this.isFresh(gen, phase, deadline, s.seat)) return;
            targetSeat = fallbackWolfTarget(eng.getViewFor(s.seat), s.seat, this.rng);
            this.fallbacks++;
          }
          if (!this.isFresh(gen, phase, deadline, s.seat)) return;
          if (chat) eng.submitAction(s.seat, { type: 'wolf_chat', text: chat }, Date.now());
          if (!this.isFresh(gen, phase, deadline, s.seat)) return;
          const nowWv = eng.getViewFor(s.seat).me.wolfVotes || {};
          if (eng.getPhase() === 'NIGHT_WOLF' && !Object.prototype.hasOwnProperty.call(nowWv, s.seat)) {
            eng.submitAction(s.seat, { type: 'wolf_kill', targetSeat }, Date.now());
          }
        });
      }
      return;
    }

    if (phase === 'NIGHT_SEER' || phase === 'NIGHT_WITCH' || phase === 'HUNTER_SHOOT') {
      const targetRole = phase === 'NIGHT_SEER' ? 'seer' : phase === 'NIGHT_WITCH' ? 'witch' : 'hunter';
      const hunterSeat = eng.getState().pendingHunterSeat;
      const seats = phase === 'HUNTER_SHOOT'
        ? (hunterSeat !== null ? [hunterSeat] : [])
        : eng.getState().seats.filter(s => s.alive && s.role === targetRole && this.isAICtrl(s.seat)).map(s => s.seat);
      for (const seat of seats) {
        if (!this.isAICtrl(seat)) continue;
        const key = gen + ':' + phase + ':' + seat + ':' + deadline;
        this.launchAi(key, async () => {
          if (this.turnDelayMs > 0) await sleep(this.turnDelayMs * (0.7 + this.rng.next() * 0.9));
          if (!this.isFresh(gen, phase, deadline, seat)) return;
          const view = eng.getViewFor(seat);
          if (phase === 'NIGHT_SEER') {
            let action: PlayerAction;
            try {
              action = { type: 'seer_check', targetSeat: (await this.getAgent(seat).seerNight(view)).targetSeat };
            } catch {
              if (!this.isFresh(gen, phase, deadline, seat)) return;
              action = { type: 'seer_check', targetSeat: fallbackSeerTarget(view, seat, this.rng) };
              this.fallbacks++;
            }
            if (this.isFresh(gen, phase, deadline, seat)) eng.submitAction(seat, action, Date.now());
          } else if (phase === 'NIGHT_WITCH') {
            let action: PlayerAction = { type: 'witch_action', useAntidote: false, poisonTarget: null };
            try {
              const w = await this.getAgent(seat).witchNight(view);
              action = { type: 'witch_action', useAntidote: w.useAntidote, poisonTarget: w.poisonTarget };
            } catch {
              if (!this.isFresh(gen, phase, deadline, seat)) return;
              this.fallbacks++;
            }
            if (this.isFresh(gen, phase, deadline, seat)) eng.submitAction(seat, action, Date.now());
          } else {
            let target: number | null = null;
            try {
              target = (await this.getAgent(seat).hunterShoot(view)).targetSeat;
            } catch {
              if (!this.isFresh(gen, phase, deadline, seat)) return;
              this.fallbacks++;
            }
            if (this.isFresh(gen, phase, deadline, seat)) eng.submitAction(seat, { type: 'hunter_shoot', targetSeat: target }, Date.now());
          }
        });
      }
      return;
    }

    if (phase === 'LAST_WORDS' || phase === 'DAY_SPEECH' || phase === 'PK_SPEECH') {
      const speaker = eng.getViewFor(1).currentSpeakerSeat;
      if (speaker === null || !this.isAICtrl(speaker)) return;
      const key = gen + ':' + phase + ':' + speaker + ':' + deadline;
      this.launchAi(key, async () => {
        if (this.turnDelayMs > 0) await sleep(this.turnDelayMs * (0.7 + this.rng.next() * 0.9));
        if (!this.isFresh(gen, phase, deadline, speaker)) return;
        const label = phase === 'LAST_WORDS' ? '遗言' : phase === 'PK_SPEECH' ? 'PK 拉票发言' : '白天正式发言';
        let text = '';
        try {
          text = (await this.getAgent(speaker).speech(eng.getViewFor(speaker), label)).text;
        } catch {
          if (!this.isFresh(gen, phase, deadline, speaker)) return;
          text = fallbackSpeech(eng.getViewFor(speaker), this.rng);
          this.fallbacks++;
        }
        if (!text || !this.isFresh(gen, phase, deadline, speaker)) return;
        if (eng.getViewFor(speaker).currentSpeakerSeat !== speaker) return;
        await this.streamText(speaker, 'speech', text, gen);
        if (!this.isFresh(gen, phase, deadline, speaker) || !this.isAICtrl(speaker)) return;
        if (eng.getViewFor(speaker).currentSpeakerSeat !== speaker) return;
        eng.submitAction(speaker, { type: 'speech_submit', text }, Date.now());
      });
      return;
    }

    if (phase === 'VOTING') {
      const pk = eng.getViewFor(1).pkCandidates;
      for (const s of eng.getState().seats) {
        if (!s.alive || !this.isAICtrl(s.seat)) continue;
        if (pk.length > 0 && pk.includes(s.seat)) continue;
        if (eng.getViewFor(s.seat).me.myVoteSubmitted) continue;
        const key = gen + ':' + phase + ':' + s.seat + ':' + deadline;
        this.launchAi(key, async () => {
          if (this.turnDelayMs > 0) await sleep(this.turnDelayMs * (0.7 + this.rng.next() * 0.9));
          if (!this.isFresh(gen, phase, deadline, s.seat)) return;
          const v = eng.getViewFor(s.seat);
          if (v.me.myVoteSubmitted) return;
          let target: number | null = null;
          try {
            target = (await this.getAgent(s.seat).vote(v)).targetSeat;
          } catch {
            if (!this.isFresh(gen, phase, deadline, s.seat)) return;
            target = fallbackVote(eng.getViewFor(s.seat), s.seat, this.rng);
            this.fallbacks++;
          }
          if (!this.isFresh(gen, phase, deadline, s.seat)) return;
          if (eng.getViewFor(s.seat).me.myVoteSubmitted) return;
          if (!this.isFresh(gen, phase, deadline, s.seat)) return;
          eng.submitAction(s.seat, { type: 'vote', targetSeat: target }, Date.now());
        });
      }
      return;
    }

    if (phase === 'FREE_TALK') {
      const fk = gen + ':' + (deadline ?? 0);
      if (this.freeTalkPlanKey === fk) return;
      this.freeTalkPlanKey = fk;
      const rem = Math.max(120, (deadline ?? Date.now() + 40000) - Date.now());
      const scheduleSlot = (ms: number, slotIndex: number) => {
        const h = setTimeout(() => {
          this.extraTimers.delete(h);
          void this.runFreeTalkSlot(gen, slotIndex);
        }, Math.max(15, ms));
        this.extraTimers.add(h);
      };
      scheduleSlot(rem * 0.2, 0);
      scheduleSlot(rem * 0.5, 1);
    }
  }

  private async runFreeTalkSlot(gen: number, slotIndex: number): Promise<void> {
    if (!this.engine || this.disposed || gen !== this.roundId || this.engine.getPhase() !== 'FREE_TALK') return;
    const eng = this.engine;
    const cands = eng.getState().seats.filter(s => s.alive && this.isAICtrl(s.seat)).map(s => s.seat);
    if (!cands.length) return;
    const seat = this.rng.pick(cands);
    try {
      const r = await this.getAgent(seat).freeTalk(eng.getViewFor(seat));
      if (!r.shouldSpeak || !r.text) return;
      if (this.disposed || gen !== this.roundId || eng.getPhase() !== 'FREE_TALK' || !this.isAICtrl(seat)) return;
      await this.streamText(seat, 'chat', r.text, gen);
      if (this.disposed || gen !== this.roundId || eng.getPhase() !== 'FREE_TALK' || !this.isAICtrl(seat)) return;
      eng.submitChat(seat, r.text, Date.now());
      this.afterEngineStep();
    } catch {
      // 自由讨论插话失败直接略过，不刷屏
    }
  }
}
