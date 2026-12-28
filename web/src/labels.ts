import type { Role, Phase, PlayerView } from '@wolf/shared';

export const ROLE_LABELS: Record<Role, string> = {
  wolf: '狼人',
  seer: '预言家',
  witch: '女巫',
  hunter: '猎人',
  villager: '平民',
};

export const PHASE_LABELS: Record<Phase, string> = {
  NIGHT_WOLF: '黑夜 · 狼人行凶',
  NIGHT_SEER: '黑夜 · 天眼查验',
  NIGHT_WITCH: '黑夜 · 巫者施药',
  DAY_SPEECH: '白天 · 轮流议事',
  FREE_TALK: '白天 · 自由公聊',
  VOTING: '白天 · 公决投票',
  PK_SPEECH: '白天 · 巅峰 PK',
  LAST_WORDS: '遗言时刻',
  HUNTER_SHOOT: '猎枪决击',
  GAME_OVER: '终局 · 真身揭晓',
};

export function roleHint(role: Role): string {
  switch (role) {
    case 'wolf': return '夜里与狼队友合谋刀一人；白天隐藏身份带节奏，把好人投出去。';
    case 'seer': return '每晚可查验一名存活玩家的阵营（好人或狼人），把握时机报出验人结果带队。';
    case 'witch': return '有一瓶解药和一瓶毒药（全程不可自救、同夜药毒互斥）；解药用掉后夜晚不再见刀口。';
    case 'hunter': return '被狼刀或被放逐出局时可开枪带走一人；若被女巫毒死则不能开枪。';
    case 'villager': return '没有特殊技能，仔细听发言、抓逻辑漏洞，投票找出所有狼人。';
  }
}

export function phaseHint(view: PlayerView): string {
  switch (view.phase) {
    case 'NIGHT_WOLF': return view.me.role === 'wolf' && view.me.alive ? '与你的人商量今夜刀谁（可在狼队频道密聊）' : '夜色深沉，狼人正在行动……';
    case 'NIGHT_SEER': return view.me.role === 'seer' && view.me.alive ? '请选择一名存活玩家查验其阵营' : '预言家正在查验星象……';
    case 'NIGHT_WITCH': return view.me.role === 'witch' && view.me.alive ? '决定是否使用解药或毒药（本夜只能选其一）' : '女巫正在斟酌药瓶……';
    case 'DAY_SPEECH': return view.currentSpeakerSeat === view.seatId ? '轮到你了！请在下方发表正式看法' : '正在依次听各位好汉发言（你也可在公聊插话）';
    case 'FREE_TALK': return '自由讨论时间，抓紧交换情报与质疑（可问公孙胜规则）';
    case 'VOTING': return '点击座位选择你要投出的人，或选择弃票';
    case 'PK_SPEECH': return view.currentSpeakerSeat === view.seatId ? '轮到你上台 PK 拉票！' : '平票候选者依次陈述，非候选者稍后重投';
    case 'LAST_WORDS': return view.currentSpeakerSeat === view.seatId ? '请留下你的最后遗言' : '出局者正在留下最后的话……';
    case 'HUNTER_SHOOT': return view.me.canShoot ? '你已出局，可开枪带走一名你最怀疑的人' : '猎人正在决定是否放枪……';
    case 'GAME_OVER': return '胜负已定，真身揭晓';
  }
}

export function heroLabel(seatNo: number, seats?: { seat: number; nickname: string; name: string }[]): string {
  const s = seats?.find(x => x.seat === seatNo);
  return s ? seatNo + '号·' + s.nickname + s.name : seatNo + '号';
}
