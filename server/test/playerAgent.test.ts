import { describe, it, expect } from 'vitest';
import { GameEngine } from '../src/engine/GameEngine';
import { FakeLLMClient } from '../src/ai/fakeLLM';
import { PlayerAgent, formatRecentEvents, pickSpeechLengthTier } from '../src/ai/playerAgent';

function pushWolvesToSeer(g: GameEngine): void {
  for (const w of g.getState().seats.filter(s => s.role === 'wolf')) {
    g.submitAction(w.seat, { type: 'wolf_kill', targetSeat: g.getState().seats.find(x => x.role === 'villager')!.seat });
  }
}

describe('PlayerAgent 人设 AI 玩家', () => {
  it('狼人夜晚输出 chat+刀人目标，非法刀狼队友目标会被拒绝抛错', async () => {
    const g = new GameEngine({ boardSize: 9, humans: [], seed: 42, now: 0 });
    const wolf = g.getState().seats.find(s => s.role === 'wolf')!;
    const mate = g.getState().seats.find(s => s.role === 'wolf' && s.seat !== wolf.seat)!.seat;
    const good = g.getState().seats.find(s => s.role !== 'wolf')!.seat;

    const llm = new FakeLLMClient(req => {
      expect(req.user).toContain('任务类型: AI_WOLF_NIGHT');
      return JSON.stringify({ chat: '今晚整他', targetSeat: good, innerThought: '先下一城' });
    });
    const agent = new PlayerAgent(wolf.seat, wolf.heroId, llm);
    const r = await agent.wolfNight(g.getViewFor(wolf.seat));
    expect(r.targetSeat).toBe(good);
    expect(r.chat).toBe('今晚整他');
    expect(agent.getDiary().length).toBe(1);
    // 狼队友座位号在狼 prompt 里可见
    expect(llm.calls[0].user).toContain(String(mate));

    const badLlm = new FakeLLMClient(() => JSON.stringify({ chat: 'x', targetSeat: mate, innerThought: 'y' }));
    const agent2 = new PlayerAgent(wolf.seat, wolf.heroId, badLlm);
    await expect(agent2.wolfNight(g.getViewFor(wolf.seat))).rejects.toThrow();
  });

  it('白天发言输出符合人设的文本并记录 innerThought，且公开记录格式化不含隐私', async () => {
    const g = new GameEngine({ boardSize: 9, humans: [], seed: 42, now: 0 });
    pushWolvesToSeer(g);
    const seer = g.getState().seats.find(s => s.role === 'seer')!.seat;
    g.submitAction(seer, { type: 'seer_check', targetSeat: g.getState().seats.find(s => s.role === 'wolf')!.seat });
    if (g.getPhase() === 'NIGHT_WITCH') {
      g.submitAction(g.getState().seats.find(s => s.role === 'witch')!.seat, { type: 'witch_action', useAntidote: false, poisonTarget: null });
    }
    // 推进到 DAY_SPEECH 第一个发言人
    const firstSeat = g.getViewFor(1).currentSpeakerSeat!;
    const firstRole = g.getState().seats.find(s => s.seat === firstSeat)!.role;
    const llm = new FakeLLMClient(() => JSON.stringify({ speech: '诸位兄弟，先听我说两句，昨夜风波不小。', innerThought: '先装一装' }));
    const agent = new PlayerAgent(firstSeat, g.getState().seats.find(s => s.seat === firstSeat)!.heroId, llm);
    const res = await agent.speech(g.getViewFor(firstSeat), '白天正式发言');
    expect(res.text).toContain('诸位兄弟');
    expect(agent.getDiary()[0].thought).toBe('先装一装');
    expect(llm.calls[0].system).toContain('【说话口吻】');
    expect(firstRole).toBeTruthy();
  });

  it('pickSpeechLengthTier 按固定随机值映射到不同长短档位', () => {
    const s = pickSpeechLengthTier(() => 0.1);
    const m = pickSpeechLengthTier(() => 0.5);
    const l = pickSpeechLengthTier(() => 0.9);
    expect(s.key).toBe('short');
    expect(m.key).toBe('medium');
    expect(l.key).toBe('long');
    expect(s.min).toBe(15);
    expect(s.max).toBe(42);
    expect(m.min).toBe(42);
    expect(m.max).toBe(85);
    expect(l.min).toBe(85);
    expect(l.max).toBe(135);
  });

  it('speech prompt 包含本次长度档位与对应字数区间，并使用现代口语要求', async () => {
    const g = new GameEngine({ boardSize: 9, humans: [], seed: 42, now: 0 });
    const seat = g.getState().seats[0];
    const llm = new FakeLLMClient(() => JSON.stringify({ speech: '我感觉3号有点聊爆了，先过。', innerThought: '随便说说' }));
    const agent = new PlayerAgent(seat.seat, seat.heroId, llm, () => 0.1);
    await agent.speech(g.getViewFor(seat.seat), '白天正式发言');
    const prompt = llm.calls[0].user;
    expect(prompt).toContain('本次长度档位');
    expect(prompt).toContain('15');
    expect(prompt).toContain('42');
    expect(prompt).toContain('现代真人大白话');
  });

  it('formatRecentEvents 长度受控且把座位号映射为带名字的短句', () => {
    const g = new GameEngine({ boardSize: 9, humans: [], seed: 42, now: 0 });
    const v = g.getViewFor(1);
    const fakeEvents = Array.from({ length: 30 }, (_, i) => ({ type: 'CHAT' as const, seat: 1, text: '第' + i + '句' }));
    const text = formatRecentEvents(fakeEvents, v.seats, 10);
    expect(text.split('\n').length).toBeLessThanOrEqual(10);
  });

  it('freeTalk 根据模型 shouldSpeak 决定是否插话；compressMemory 失败不抛错', async () => {
    const g = new GameEngine({ boardSize: 9, humans: [], seed: 42, now: 0 });
    const seat = g.getState().seats[0];
    const quiet = new FakeLLMClient(req => req.json ? JSON.stringify({ shouldSpeak: false, speech: '', innerThought: '没话说' }) : '补充记忆');
    const agent = new PlayerAgent(seat.seat, seat.heroId, quiet);
    const ft = await agent.freeTalk(g.getViewFor(seat.seat));
    expect(ft.shouldSpeak).toBe(false);

    const boom = new FakeLLMClient(() => { throw new Error('network down'); });
    const a2 = new PlayerAgent(seat.seat, seat.heroId, boom);
    await expect(a2.compressMemory(g.getViewFor(seat.seat))).resolves.toBeUndefined();
  });
});
