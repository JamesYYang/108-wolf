import { describe, it, expect } from 'vitest';
import { GameEngine } from '../src/engine/GameEngine';
import { projectViewFor } from '../src/engine/view';
import { BOARD_PRESETS } from '@wolf/shared';

function findSeatByRole(engine: GameEngine, role: string): number {
  const s = engine.getState().seats.find(x => x.role === role);
  if (!s) throw new Error('no role ' + role);
  return s.seat;
}

describe('GameEngine 初始化与视角隔离', () => {
  it('9 人开局：座位 1..9、名号不重复、底牌符合板子、狼人不可见非狼底牌', () => {
    const humans = [{ playerId: 'h1' }, { playerId: 'h2' }, { playerId: 'h3' }];
    const engine = new GameEngine({ boardSize: 9, humans, seed: 42, now: 1000 });
    const st = engine.getState();
    expect(st.seats).toHaveLength(9);
    expect(st.seats.map(s => s.seat)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(new Set(st.seats.map(s => s.heroId)).size).toBe(9);
    const expectedRoles = [...BOARD_PRESETS[9]].sort();
    expect(st.seats.map(s => s.role).sort()).toEqual(expectedRoles);
    expect(st.seats.filter(s => s.isHuman)).toHaveLength(3);
    expect(st.phase).toBe('NIGHT_WOLF');
    expect(st.deadlineTs).toBe(1000 + 45000);

    const wolfSeat = findSeatByRole(engine, 'wolf');
    const vWolf = engine.getViewFor(wolfSeat);
    expect(vWolf.me.wolfMates).toHaveLength(2);
    for (const m of vWolf.me.wolfMates!) {
      expect(st.seats.find(s => s.seat === m)?.role).toBe('wolf');
    }

    // 普通村民视角：JSON 中不含他人 role 字段、不含 isHuman、不含 playerId、不含女巫药状态
    const villagerSeat = findSeatByRole(engine, 'villager');
    const vVillager = projectViewFor(st, villagerSeat);
    const json = JSON.stringify(vVillager);
    expect(json).not.toContain('"isHuman"');
    expect(json).not.toContain('"playerId"');
    expect(json).not.toContain('wolfMates');
    expect(json).not.toContain('tonightKnifeSeat');
    expect(json).not.toContain('antidote');
    expect(vVillager.me).toEqual({ role: 'villager', alive: true });
    for (const s of vVillager.seats) {
      expect(Object.keys(s).sort()).toEqual(['alive', 'avatar', 'heroId', 'isSpeaking', 'name', 'nickname', 'seat', 'star']);
    }
  });
});
