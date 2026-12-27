import type { Role, TimerConfig } from './types';

export const BOARD_PRESETS: Record<6 | 9, Role[]> = {
  9: ['wolf', 'wolf', 'wolf', 'seer', 'witch', 'hunter', 'villager', 'villager', 'villager'],
  6: ['wolf', 'wolf', 'seer', 'witch', 'villager', 'villager'],
};

export const DEFAULT_TIMERS: TimerConfig = {
  nightMs: 45000,
  speechMs: 120000,
  voteMs: 30000,
  freeTalkMs: 40000,
};

export const JUDGE_PUBLIC_RULES_TEXT = [
  '本局为屠边局：狼人杀光所有平民或所有神职即获胜；好人投出所有狼人即获胜（同时满足时好人优先）。',
  '狼人夜间共同刀一人，不可自刀；白天轮流发言后可自由讨论并投票，最高票者放逐，平票进入 PK 发言后重投，再平票或全员弃票则平安日。',
  '预言家每晚查验一名存活玩家得知其是好人还是狼人。',
  '女巫有一瓶解药和一瓶毒药，全程不可自救，同一夜解药与毒药只能择一使用，解药用掉后夜晚不再获知刀口。',
  '猎人被狼刀或被投票放逐出局时可开枪带走一人（也可放弃），被女巫毒死则不能开枪。',
  '夜晚死亡不公布死因与身份；仅首日（首夜及第一天白天）出局者有遗言，次日起出局者无遗言。',
  '本游戏采用梁山好汉名号与座位，名号与狼人杀底牌完全随机组合，不代表任何阵营。',
].join('\n');
