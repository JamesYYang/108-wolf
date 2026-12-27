import { runBatch } from '../src/sim/simulate';

function argVal(name: string, fallback: number): number {
  const idx = process.argv.indexOf('--' + name);
  if (idx !== -1 && process.argv[idx + 1]) return Number(process.argv[idx + 1]);
  return fallback;
}

const games = argVal('games', 50);
const seedStart = argVal('seedStart', 1);
const playersArg = argVal('players', 0);

const boards: (6 | 9)[] = playersArg === 6 || playersArg === 9 ? [playersArg] : [6, 9];
for (const boardSize of boards) {
  const summary = runBatch({ boardSize, games, seedStart });
  console.log('=== ' + boardSize + ' 人板子仿真结果 ===');
  console.log('总局数: ' + summary.games + '，完成: ' + summary.completed + '，狼胜: ' + summary.wolfWins + '，好人胜: ' + summary.goodWins);
  console.log('平均天数: ' + summary.avgDays + '，违规动作拒绝次数(应为0): ' + summary.rejectedActions + '，总耗时: ' + summary.totalDurationMs + 'ms');
  if (summary.rejectedActions !== 0 || summary.completed !== summary.games) process.exitCode = 1;
}
