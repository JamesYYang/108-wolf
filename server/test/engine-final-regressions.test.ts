import { describe, it, expect } from 'vitest';
import { GameEngine } from '../src/engine/GameEngine';

function make9(seed = 1): GameEngine {
  return new GameEngine({ boardSize: 9, humans: [], seed, now: 1000 });
}

function roleSeats(g: GameEngine, role: string): number[] {
  return g.getState().seats.filter(s => s.role === role).map(s => s.seat);
}

function arrangeVoting(g: GameEngine): void {
  // 测试布置残局：直接布置白天投票阶段与有效截止时间
  const st = g.getState();
  st.phase = 'VOTING';
  st.pkMode = false;
  st.votes = {};
  st.deadlineTs = 60000;
}

describe('终审回归：开枪前胜负判定、亡狼视角与法官问答保护', () => {
  it('Reg 1：夜晚最后一名神职（猎人）被刀死后立即屠神胜利，不进入 HUNTER_SHOOT 且只发 1 条 GAME_OVER', () => {
    const g = make9(11);
    const st = g.getState();
    // 测试布置残局：预言家与女巫已死亡，猎人成为最后一名存活神职（女巫已死故本夜不进女巫环节）
    for (const role of ['seer', 'witch']) {
      for (const seat of roleSeats(g, role)) st.seats.find(s => s.seat === seat)!.alive = false;
    }
    const hunter = roleSeats(g, 'hunter')[0];
    for (const w of roleSeats(g, 'wolf')) {
      g.submitAction(w, { type: 'wolf_kill', targetSeat: hunter });
    }
    expect(g.getPhase()).toBe('GAME_OVER');
    expect(g.getState().winner).toBe('wolf');
    expect(g.getPublicEvents().filter(e => e.type === 'GAME_OVER')).toHaveLength(1);
    expect(g.getPublicEvents().some(e => e.type === 'HUNTER_SHOT')).toBe(false);
  });

  it('Reg 2：白天放逐最后一名神职（猎人）立即屠神胜利，不进入 HUNTER_SHOOT 且只发 1 条 GAME_OVER', () => {
    const g = make9(12);
    const st = g.getState();
    // 测试布置残局：预言家与女巫已死亡，村民仍存活，仅剩猎人为最后一名神职
    for (const role of ['seer', 'witch']) {
      for (const seat of roleSeats(g, role)) st.seats.find(s => s.seat === seat)!.alive = false;
    }
    const hunter = roleSeats(g, 'hunter')[0];
    arrangeVoting(g);
    for (const s of st.seats.filter(x => x.alive)) {
      g.submitAction(s.seat, { type: 'vote', targetSeat: hunter });
    }
    expect(g.getPhase()).toBe('GAME_OVER');
    expect(g.getState().winner).toBe('wolf');
    expect(g.getPublicEvents().filter(e => e.type === 'GAME_OVER')).toHaveLength(1);
    expect(g.getPublicEvents().some(e => e.type === 'HUNTER_SHOT')).toBe(false);
  });

  it('Reg 3：猎人放逐时有资格开枪（女巫仍存活），开枪带走最后 1 狼后好人获胜', () => {
    const g = make9(13);
    const st = g.getState();
    // 测试布置残局：预言家已死、女巫仍存活，狼仅剩最后 1 只，平民有存活
    const seer = roleSeats(g, 'seer')[0];
    st.seats.find(s => s.seat === seer)!.alive = false;
    const wolves = roleSeats(g, 'wolf');
    st.seats.find(s => s.seat === wolves[1])!.alive = false;
    st.seats.find(s => s.seat === wolves[2])!.alive = false;
    const lastWolf = wolves[0];
    const hunter = roleSeats(g, 'hunter')[0];

    arrangeVoting(g);
    for (const s of st.seats.filter(x => x.alive)) {
      g.submitAction(s.seat, { type: 'vote', targetSeat: hunter });
    }
    expect(g.getPhase()).toBe('HUNTER_SHOOT');

    const r = g.submitAction(hunter, { type: 'hunter_shoot', targetSeat: lastWolf });
    expect(r.ok).toBe(true);
    expect(g.getPhase()).toBe('GAME_OVER');
    expect(g.getState().winner).toBe('good');
    expect(g.getPublicEvents().filter(e => e.type === 'EXILE')).toHaveLength(1);
    expect(g.getPublicEvents().filter(e => e.type === 'HUNTER_SHOT')).toHaveLength(1);
    expect(g.getPublicEvents().filter(e => e.type === 'GAME_OVER')).toHaveLength(1);
  });

  it('Reg 4：死亡狼人视角不含 wolfMates/wolfChat/wolfVotes 与死后狼队密语，存活狼可见', () => {
    const g = make9(14); // 初始即 NIGHT_WOLF
    const wolves = roleSeats(g, 'wolf');
    const deadWolf = wolves[0];
    const aliveWolf = wolves[1];
    // 测试布置残局：狼座位 A 已死亡
    g.getState().seats.find(s => s.seat === deadWolf)!.alive = false;

    const marker = '死后狼队密语标记QWERTY987';
    expect(g.submitAction(aliveWolf, { type: 'wolf_chat', text: marker }).ok).toBe(true);
    const target = g.getState().seats.find(s => s.role === 'villager' && s.alive)!.seat;
    expect(g.submitAction(aliveWolf, { type: 'wolf_kill', targetSeat: target }).ok).toBe(true);

    const deadView = g.getViewFor(deadWolf);
    const deadJson = JSON.stringify(deadView);
    expect(deadJson).not.toContain('wolfChat');
    expect(deadJson).not.toContain('wolfVotes');
    expect(deadJson).not.toContain('wolfMates');
    expect(deadJson).not.toContain(marker);
    expect(deadView.me).toEqual({ role: 'wolf', alive: false });

    const aliveView = g.getViewFor(aliveWolf);
    expect(JSON.stringify(aliveView.me)).toContain(marker);
    expect(aliveView.me.wolfVotes).toEqual({ [aliveWolf]: target });
  });

  it('Reg 5：submitJudgeQa 仅允许存活提问且非 GAME_OVER 时写入，终局后拒绝且不增加事件', () => {
    const g = make9(15);
    const st = g.getState();
    // 测试布置：白天阶段与固定 deadlineTs
    st.phase = 'DAY_SPEECH';
    st.deadlineTs = 50000;
    const questioner = st.seats.find(s => s.alive)!.seat;

    expect(g.submitJudgeQa(questioner, '  今晚谁离线了？  ', '3号离线')).toBe(true);
    const qaEvents = () => g.getPublicEvents().filter(e => e.type === 'JUDGE_QA');
    expect(qaEvents()).toHaveLength(1);
    expect(qaEvents()[0]).toMatchObject({ questionSeat: questioner, question: '今晚谁离线了？', answer: '3号离线' });
    expect(st.deadlineTs).toBe(50000);

    // 超长截断到 200 字
    expect(g.submitJudgeQa(questioner, 'x'.repeat(250), '长问题')).toBe(true);
    expect(qaEvents()[1]).toMatchObject({ question: 'x'.repeat(200) });

    const beforeInvalid = g.getPublicEvents().length;
    const wolves = roleSeats(g, 'wolf');
    const deadSeat = wolves[2];
    st.seats.find(s => s.seat === deadSeat)!.alive = false;
    expect(g.submitJudgeQa(deadSeat, '死人提问', '答案')).toBe(false);
    expect(g.submitJudgeQa(questioner, '   ', '空白问题')).toBe(false);
    expect(g.submitJudgeQa(99, '不存在的座位', '答案')).toBe(false);
    expect(g.getPublicEvents().length).toBe(beforeInvalid);

    // 测试布置终局：再杀死 1 狼，通过投票放逐最后 1 狼触发 GAME_OVER
    st.seats.find(s => s.seat === wolves[0])!.alive = false;
    arrangeVoting(g);
    for (const s of st.seats.filter(x => x.alive)) {
      g.submitAction(s.seat, { type: 'vote', targetSeat: wolves[1] });
    }
    expect(g.getPhase()).toBe('GAME_OVER');
    const beforeAfterOver = g.getPublicEvents().length;
    expect(g.submitJudgeQa(questioner, '终局后提问', '不应写入')).toBe(false);
    expect(g.getPublicEvents().length).toBe(beforeAfterOver);
  });
});
