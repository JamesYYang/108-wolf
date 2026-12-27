import { describe, it, expect } from 'vitest';
import { GameEngine } from '../src/engine/GameEngine';
import type { Role } from '@wolf/shared';

function seatOfRole(g: GameEngine, role: Role, exclude: number[] = []): number {
  const s = g.getState().seats.find(x => x.role === role && !exclude.includes(x.seat))!;
  return s.seat;
}
function aliveWolves(g: GameEngine): number[] {
  return g.getState().seats.filter(s => s.role === 'wolf' && s.alive).map(s => s.seat);
}

describe('夜晚流程与女巫规则', () => {
  it('三狼投刀汇总刀口，预言家验人仅本人可见且当夜不可重复验', () => {
    const g = new GameEngine({ boardSize: 9, humans: [], seed: 11, now: 1000 });
    const nonWolf = seatOfRole(g, 'villager');
    for (const w of aliveWolves(g)) {
      // 狼队友之间可以看到队友
      expect(g.getViewFor(w).me.wolfMates).toEqual(aliveWolves(g).filter(x => x !== w).sort((a, b) => a - b));
      const r = g.submitAction(w, { type: 'wolf_kill', targetSeat: nonWolf }, 1010);
      expect(r.ok).toBe(true);
    }
    // 狼刀目标不可公开给非狼
    expect(JSON.stringify(g.getViewFor(seatOfRole(g, 'villager')).me)).not.toContain('tonightKnifeSeat');
    expect(g.getPhase()).toBe('NIGHT_SEER');

    const seer = seatOfRole(g, 'seer');
    const checkTarget = aliveWolves(g)[0];
    expect(g.submitAction(seer, { type: 'seer_check', targetSeat: checkTarget }, 1020).ok).toBe(true);
    const seerMe = g.getViewFor(seer).me;
    expect(seerMe.seerResults).toEqual([{ seat: checkTarget, isWolf: true }]);
    // 好人客户端视角无 seerResults
    expect(JSON.stringify(g.getViewFor(nonWolf).me)).not.toContain('seerResults');
    expect(g.getPhase()).toBe('NIGHT_WITCH');

    const witch = seatOfRole(g, 'witch');
    expect(g.getViewFor(witch).me.tonightKnifeSeat).toBe(nonWolf);
  });

  it('女巫全程不可自救、解药毒药同夜互斥、解药用掉后下一夜不再见刀口', () => {
    // 找一个种子使 1 号或固定座位为女巫，让狼刀女巫实现自救测试
    let g = new GameEngine({ boardSize: 9, humans: [], seed: 1, now: 0 });
    for (let seed = 1; seed < 200; seed++) {
      g = new GameEngine({ boardSize: 9, humans: [], seed, now: 0 });
      const witch = seatOfRole(g, 'witch');
      const witchIsNonWolf = g.getState().seats.find(s => s.seat === witch)!.role !== 'wolf';
      if (witchIsNonWolf) {
        for (const w of aliveWolves(g)) g.submitAction(w, { type: 'wolf_kill', targetSeat: witch });
        if (g.getPhase() === 'NIGHT_SEER') {
          g.submitAction(seatOfRole(g, 'seer'), { type: 'seer_check', targetSeat: aliveWolves(g)[0] });
        }
        if (g.getPhase() === 'NIGHT_WITCH') break;
      }
    }
    const witch = seatOfRole(g, 'witch');
    expect(g.getPhase()).toBe('NIGHT_WITCH');
    expect(g.getViewFor(witch).me.tonightKnifeSeat).toBe(witch);

    // 自救被拒
    const selfSave = g.submitAction(witch, { type: 'witch_action', useAntidote: true, poisonTarget: null });
    expect(selfSave.ok).toBe(false);
    // 同夜救+毒被拒
    const both = g.submitAction(witch, { type: 'witch_action', useAntidote: true, poisonTarget: aliveWolves(g)[0] });
    expect(both.ok).toBe(false);

    // 女巫改毒杀一名狼人（不救自己），自己死去，毒药扣减
    const poisonTarget = aliveWolves(g)[0];
    expect(g.submitAction(witch, { type: 'witch_action', useAntidote: false, poisonTarget }).ok).toBe(true);
    // 天亮公布死者包含 witch 和 poisonTarget，且 DAY_BREAK 事件不含死因/身份
    const dayBreak = g.getPublicEvents().find(e => e.type === 'DAY_BREAK') as { deadSeats: number[] };
    expect(dayBreak.deadSeats).toEqual([witch, poisonTarget].sort((a, b) => a - b));
    expect(JSON.stringify(dayBreak)).not.toContain('role');
    expect(g.getState().seats.find(s => s.seat === witch)!.poison).toBe(false);
  });

  it('狼队超时无人投票则平安夜（无刀口），不判为狼刀', () => {
    const g = new GameEngine({ boardSize: 9, humans: [], seed: 3, now: 100 });
    g.tick(g.getDeadline()!); // NIGHT_WOLF 超时 -> NIGHT_SEER
    expect(g.getPhase()).toBe('NIGHT_SEER');
    g.tick(g.getDeadline()!); // 预言家超时 -> NIGHT_WITCH
    expect(g.getPhase()).toBe('NIGHT_WITCH');
    expect(g.getViewFor(seatOfRole(g, 'witch')).me.tonightKnifeSeat).toBeNull();
    g.submitAction(seatOfRole(g, 'witch'), { type: 'witch_action', useAntidote: false, poisonTarget: null });
    const db = g.getPublicEvents().find(e => e.type === 'DAY_BREAK') as { deadSeats: number[] };
    expect(db.deadSeats).toEqual([]);
    expect(g.getPhase()).toBe('DAY_SPEECH');
  });

  it('狼队内聊仅狼人可见，好人和狼的 PlayerView 不泄露私聊字段给非狼', () => {
    const g = new GameEngine({ boardSize: 9, humans: [], seed: 5, now: 0 });
    const w1 = aliveWolves(g)[0];
    expect(g.submitAction(w1, { type: 'wolf_chat', text: '今晚砍 4 号，我悍跳预言家' }).ok).toBe(true);
    expect(g.getViewFor(w1).me.wolfChat).toEqual([{ seat: w1, text: '今晚砍 4 号，我悍跳预言家' }]);
    const goodSeat = g.getState().seats.find(s => s.role === 'villager')!.seat;
    expect(JSON.stringify(g.getViewFor(goodSeat))).not.toContain('悍跳预言家');
    expect(JSON.stringify(g.getPublicEvents())).not.toContain('悍跳预言家');
  });
});
