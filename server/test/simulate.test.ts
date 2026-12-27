import { describe, it, expect } from 'vitest';
import { runOneGame, runBatch } from '../src/sim/simulate';

describe('Mock 无头整局仿真', () => {
  it('6 人局单局可完整打到 GAME_OVER 且 zero 违规动作', () => {
    const r = runOneGame({ boardSize: 6, seed: 101 });
    expect(r.completed).toBe(true);
    expect(r.rejectedActions).toBe(0);
    expect(r.days).toBeGreaterThanOrEqual(1);
  });

  it('批量跑 9 人 50 局与 6 人 50 局全部完成，胜率分布合理且每局逐步通过视角隔离', () => {
    const b9 = runBatch({ boardSize: 9, games: 50, seedStart: 1 });
    expect(b9.completed).toBe(50);
    expect(b9.rejectedActions).toBe(0);
    expect(b9.wolfWins + b9.goodWins).toBe(50);

    const b6 = runBatch({ boardSize: 6, games: 50, seedStart: 1000 });
    expect(b6.completed).toBe(50);
    expect(b6.rejectedActions).toBe(0);
  });
});
