import { loadEnvFile } from 'node:process';
import { buildLLMClientFromEnv } from '../src/ai/config';
import { GameSession } from '../src/session/gameSession';
import { createRng } from '../src/engine/random';
import type { PlayerView, PlayerAction, ServerMessage } from '@wolf/shared';

try { loadEnvFile('.env'); } catch { /* 忽略 */ }

function argVal(name: string, def: number): number {
  const i = process.argv.indexOf('--' + name);
  return i !== -1 && process.argv[i + 1] ? Number(process.argv[i + 1]) : def;
}

const boardSize = (argVal('players', 9) === 6 ? 6 : 9) as 6 | 9;
const humanCount = Math.min(boardSize - 1, Math.max(1, argVal('humans', 1)));
const rng = createRng(Date.now());

// 模拟 humanCount 个真人客户端（每人收到 view 后按简单策略自动出牌，同时把 AI 发言打印到控制台）
const inboxes = new Map<string, ServerMessage[]>();
const pids = Array.from({ length: humanCount }, (_, i) => 'human-' + (i + 1));
pids.forEach(p => inboxes.set(p, []));

function simpleHumanAction(view: PlayerView): PlayerAction | null {
  const others = view.seats.filter(s => s.alive && s.seat !== view.seatId);
  switch (view.phase) {
    case 'NIGHT_WOLF':
      if (view.me.role !== 'wolf' || !view.me.alive || Object.prototype.hasOwnProperty.call(view.me.wolfVotes || {}, view.seatId)) return null;
      const wolfPool = others.filter(s => !(view.me.wolfMates || []).includes(s.seat));
      return wolfPool.length ? { type: 'wolf_kill', targetSeat: rng.pick(wolfPool).seat } : null;
    case 'NIGHT_SEER':
      return view.me.role === 'seer' && view.me.alive && others.length ? { type: 'seer_check', targetSeat: rng.pick(others).seat } : null;
    case 'NIGHT_WITCH':
      return view.me.role === 'witch' && view.me.alive ? { type: 'witch_action', useAntidote: false, poisonTarget: null } : null;
    case 'HUNTER_SHOOT':
      return view.me.canShoot ? { type: 'hunter_shoot', targetSeat: null } : null;
    case 'LAST_WORDS':
    case 'DAY_SPEECH':
    case 'PK_SPEECH':
      return view.currentSpeakerSeat === view.seatId ? { type: 'speech_submit', text: '我是' + view.seatId + '号，且听后续分解。' } : null;
    case 'VOTING':
      if (!view.me.alive || view.me.myVoteSubmitted || (view.pkCandidates.length && view.pkCandidates.includes(view.seatId))) return null;
      const votePool = view.pkCandidates.length ? view.pkCandidates.filter(x => x !== view.seatId) : others.map(s => s.seat);
      return { type: 'vote', targetSeat: votePool.length ? rng.pick(votePool) : null };
    default:
      return null;
  }
}

let done = false;
let finishTimer: ReturnType<typeof setTimeout> | null = null;

function recordAndPrint(pid: string, msg: ServerMessage): void {
  if (!inboxes.has(pid)) return;
  inboxes.get(pid)!.push(msg);
  if (pid !== pids[0]) return;
  if (msg.type === 'stream' && msg.kind === 'judge') {
    process.stdout.write(msg.done ? '\n' : msg.text);
  }
  if (msg.type === 'events') {
    for (const e of msg.events) {
      if (e.type === 'SPEECH') console.log('[发言] ' + e.seat + '号: ' + e.text);
      if (e.type === 'CHAT') console.log('[公聊] ' + e.seat + '号: ' + e.text);
      if (e.type === 'DAY_BREAK') console.log('==> 天亮死讯: ' + (e.deadSeats.join(',') || '平安夜'));
      if (e.type === 'EXILE') console.log('==> 放逐: ' + e.seat + '号');
      if (e.type === 'GAME_OVER') console.log('==> 胜负: ' + (e.winner === 'wolf' ? '狼人' : '好人') + '，' + e.reason);
    }
  }
  if (msg.type === 'game_over') {
    if (finishTimer) clearTimeout(finishTimer);
    finishTimer = setTimeout(() => {
      if (done) return;
      done = true;
      console.log('\n===== 真身揭晓 =====');
      for (const r of msg.reveal) {
        console.log(r.seat + '号 -> ' + (r.isHuman ? '真人' : 'AI  ') + '，底牌=' + r.role);
      }
      console.log('AI 内心戏片段（各座位前 2 条）:');
      for (const d of msg.diaries) {
        for (const entry of d.entries.slice(0, 2)) {
          console.log('  ' + d.seat + '号 ' + d.heroName + '（第' + entry.day + '天 ' + entry.kind + '）: ' + entry.thought);
        }
      }
      console.log('LLM 用量与兜底统计:', JSON.stringify(msg.usage));
      console.log('公孙胜终局点评:', msg.comment);
      session.dispose();
      process.exit(0);
    }, 8000);
  }
}

const session = new GameSession({
  roomCode: '123456',
  llm: clientModeClient(),
  timers: { nightMs: 8000, speechMs: 10000, voteMs: 8000, freeTalkMs: 4000 },
  streamDelayMs: 0,
  turnDelayMs: 100,
  callbacks: {
    sendToPlayer: (pid, msg) => {
      recordAndPrint(pid, msg);
      if (msg.type === 'view' && session.getStatus() === 'PLAYING' && !done) {
        const act = simpleHumanAction(msg.view);
        if (act) setTimeout(() => { if (!done) session.submitHumanAction(pid, act); }, 40);
      }
    },
    broadcast: (msg) => {
      for (const pid of pids) recordAndPrint(pid, msg);
    },
  },
});

function clientModeClient() {
  const r = buildLLMClientFromEnv();
  console.log('当前 AI 驱动模式: ' + (r.mode === 'live' ? '真实 LLM（' + (process.env.LLM_MODEL || 'deepseek-chat') + '）' : '本地兜底（未配置 LLM_API_KEY）'));
  return r.client;
}

for (const pid of pids) session.addPlayer(pid);
// 只有 p1 是房主：固定 boardSize 已由 GameSession 默认 9，先切板子再开
session.setOptions(pids[0], { boardSize });
session.startGame(pids[0]);

const timer = setInterval(() => {
  const last = [...inboxes.values()][0];
  const overs = last.filter(m => m.type === 'game_over') as Extract<ServerMessage, { type: 'game_over' }>[];
  if (overs.length > 0) {
    clearInterval(timer);
    done = true;
    const latest = overs[overs.length - 1];
    console.log('\n===== 真身揭晓 =====');
    for (const r of latest.reveal) {
      console.log(r.seat + '号 -> ' + (r.isHuman ? '真人' : 'AI  ') + '，身份=' + r.role);
    }
    console.log('LLM 用量与兜底统计:', JSON.stringify(latest.usage));
    console.log('公孙胜终局点评:', latest.comment);
    session.dispose();
    process.exit(0);
  }
}, 300);

setTimeout(() => {
  if (!done) {
    console.error('仿真超时未完成（180秒上限）');
    session.dispose();
    process.exit(1);
  }
}, 180000).unref();
