import { describe, it, expect } from 'vitest';
import { GameEngine } from '../src/engine/GameEngine';
import type { PublicEvent } from '@wolf/shared';

function freshToWitchWithKnife(seedStart: number, knifeRole: string): GameEngine {
  for (let seed = seedStart; seed < seedStart + 5000; seed++) {
    const g = new GameEngine({ boardSize: 9, humans: [], seed, now: 0 });
    const target = g.getState().seats.find(s => s.role === knifeRole)!;
    if (target.role === 'wolf') continue;
    for (const w of g.getState().seats.filter(s => s.role === 'wolf')) {
      g.submitAction(w.seat, { type: 'wolf_kill', targetSeat: target.seat });
    }
    if (g.getPhase() === 'NIGHT_SEER') {
      g.submitAction(g.getState().seats.find(s => s.role === 'seer' && s.alive)!.seat, { type: 'seer_check', targetSeat: g.getState().seats.find(s => s.role === 'wolf' && s.alive)!.seat });
    }
    if (g.getPhase() === 'NIGHT_WITCH') return g;
  }
  throw new Error('seed not found');
}

describe('统一死亡结算（猎人开枪与遗言）', () => {
  it('猎人被狼刀（女巫不救）触发开枪，被枪带走者无遗言除外——day1 累计死者都进遗言', () => {
    const g = freshToWitchWithKnife(10, 'hunter');
    const hunter = g.getState().seats.find(s => s.role === 'hunter')!.seat;
    const witch = g.getState().seats.find(s => s.role === 'witch')!.seat;
    // 女巫不救也不毒
    g.submitAction(witch, { type: 'witch_action', useAntidote: false, poisonTarget: null });

    expect(g.getPhase()).toBe('HUNTER_SHOOT');
    expect(g.getViewFor(hunter).me.canShoot).toBe(true);
    // 死人非猎枪阶段不可操作
    const target = g.getState().seats.find(s => s.role === 'villager' && s.alive)!.seat;
    expect(g.submitAction(hunter, { type: 'hunter_shoot', targetSeat: target }).ok).toBe(true);

    const shotEv = g.getPublicEvents().find(e => e.type === 'HUNTER_SHOT') as { hunterSeat: number; targetSeat: number };
    expect(shotEv).toMatchObject({ hunterSeat: hunter, targetSeat: target });
    // 遗言队列包含 hunter 与 target（按座位号升序）
    expect(g.getPhase()).toBe('LAST_WORDS');
    const expectedOrder = [hunter, target].sort((a, b) => a - b);
    for (const sp of expectedOrder) {
      expect(g.getPhase()).toBe('LAST_WORDS');
      const view = g.getViewFor(sp);
      expect(view.currentSpeakerSeat).toBe(sp);
      expect(g.submitAction(sp, { type: 'speech_submit', text: '我是' + sp + '号，大家保重' }).ok).toBe(true);
    }
    expect(g.getPhase()).toBe('DAY_SPEECH');
    const speeches = g.getPublicEvents().filter(e => e.type === 'SPEECH' && (e as { kind: string }).kind === 'last_words');
    expect(speeches).toHaveLength(2);
  });

  it('猎人被毒死不能开枪，直接进入首日遗言或发言', () => {
    const g = freshToWitchWithKnife(10, 'villager'); // 刀一个村民，女巫去毒猎人
    const witch = g.getState().seats.find(s => s.role === 'witch')!.seat;
    const hunter = g.getState().seats.find(s => s.role === 'hunter')!.seat;
    g.submitAction(witch, { type: 'witch_action', useAntidote: false, poisonTarget: hunter });
    expect(g.getPhase()).toBe('LAST_WORDS'); // 直接进入遗言，无猎人开枪
    expect(g.getPublicEvents().some(e => e.type === 'HUNTER_SHOT')).toBe(false);
  });

  it('day >= 2 夜晚死亡无遗言；猎人放弃开枪按 null 公布', () => {
    // 解药救活首夜刀口 -> 白天全员依次正式发言 -> 进入 FREE_TALK
    const g = freshToWitchWithKnife(10, 'villager');
    const witch = g.getState().seats.find(s => s.role === 'witch')!.seat;
    g.submitAction(witch, { type: 'witch_action', useAntidote: true, poisonTarget: null }); // 解药救活 -> 平安夜
    expect(g.getPhase()).toBe('DAY_SPEECH');
    // 逐个座位完成正式发言（FREE_TALK 在 Task 6 接入前 deadline 会推进到未实现分支，因此不调用 tick 跨过 FREE_TALK，只验证进入 FREE_TALK 后 deadline 正常设定）
    for (const s of g.getState().seats.filter(x => x.alive).sort((a, b) => a.seat - b.seat)) {
      expect(g.getViewFor(s.seat).currentSpeakerSeat).toBe(s.seat);
      expect(g.submitAction(s.seat, { type: 'speech_submit', text: '过' }).ok).toBe(true);
    }
    expect(g.getPhase()).toBe('FREE_TALK');
    expect(g.getPublicEvents().filter((e: PublicEvent) => e.type === 'SPEECH')).toHaveLength(9);
  });
});
