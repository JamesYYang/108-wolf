import { z } from 'zod';
import { getHeroById } from '@wolf/shared';
import type { PlayerView, PublicEvent, PublicSeat, DiaryEntry, SpeechHintTone } from '@wolf/shared';
import type { LLMClient } from './llmGateway';
import { completeJson } from './llmGateway';
import { personaPrompt } from './personas';

export function formatRecentEvents(events: PublicEvent[], seats: PublicSeat[], limit = 18): string {
  const label = (n: number): string => {
    const s = seats.find(x => x.seat === n);
    return s ? n + '号(' + s.name + ')' : n + '号';
  };
  const lines = events.slice(-limit).map(e => {
    switch (e.type) {
      case 'NIGHT_FALL': return '— 第' + e.day + '夜降临 —';
      case 'DAY_BREAK': return '【天亮】' + (e.deadSeats.length ? e.deadSeats.map(label).join('、') + ' 出局' : '昨夜平安，无人出局');
      case 'HUNTER_SHOT': return e.targetSeat === null ? label(e.hunterSeat) + '（猎人）放弃开枪' : label(e.hunterSeat) + '（猎人）开枪带走了 ' + label(e.targetSeat);
      case 'SPEECH': return label(e.seat) + ' 发言（' + e.kind + '）：' + e.text;
      case 'CHAT': return label(e.seat) + ' 公聊插话：' + e.text;
      case 'JUDGE_QA': return label(e.questionSeat) + ' 问法官：' + e.question + ' ｜ 公孙胜答：' + e.answer;
      case 'VOTE_RESULT': return '【票型】' + e.votes.map(v => label(v.voterSeat) + '→' + (v.targetSeat === null ? '弃票' : label(v.targetSeat))).join('；');
      case 'PK_START': return '【PK】平票候选：' + e.candidates.map(label).join('、');
      case 'PEACE_DAY': return '【平安日】今日无人被放逐';
      case 'EXILE': return '【放逐】' + label(e.seat) + ' 被投出聚义厅';
      case 'GAME_OVER': return '【终局】胜方：' + (e.winner === 'wolf' ? '狼人' : '好人') + '，' + e.reason;
    }
  });
  return lines.join('\n') || '（暂无公开记录）';
}

export function pickSpeechLengthTier(rand: () => number): { key: 'short' | 'medium' | 'long'; min: number; max: number; label: string } {
  const r = rand();
  if (r < 0.32) return { key: 'short', min: 15, max: 42, label: '简短一句话表态（十几到四十字，说完就停）' };
  if (r < 0.76) return { key: 'medium', min: 42, max: 85, label: '中等长度两三句话（四五十到八十字）' };
  return { key: 'long', min: 85, max: 135, label: '稍详细一些的分析（八十五到一百三十字，把理由讲清楚，但别啰嗦）' };
}

export function speechHintToneInstruction(tone: SpeechHintTone | null): string {
  switch (tone) {
    case 'hantiao': return '本次倾向【悍跳】：优先尝试跳预言家或穿神职衣服带队；若你的底牌是好人，谨慎包装但不要编造不存在的验人结果。';
    case 'biaoshui': return '本次倾向【表水藏身份】：低调解释自己的行为、打好关系，不主动跳身份，不强行带队。';
    case 'strong': return '本次倾向【强硬找狼】：明确给出怀疑对象与逻辑质疑，表明站边态度。';
    case 'lowkey': return '本次倾向【低调观察】：简短表态、不轻易站死边、少得罪人。';
    case null: return '本次不指定倾向：根据当前局势与你的底牌，自由选择最自然的一种策略。';
  }
}

export class PlayerAgent {
  private memoryNotes = '暂无长期笔记，凭当前观察判断。';
  private readonly diary: DiaryEntry[] = [];

  constructor(
    public readonly seat: number,
    public readonly heroId: number,
    private readonly llm: LLMClient,
    private readonly rand: () => number = Math.random,
  ) {}

  getDiary(): DiaryEntry[] {
    return [...this.diary];
  }

  private pushThought(view: PlayerView, kind: string, thought: string): void {
    if (thought && thought.trim()) {
      this.diary.push({ day: view.day, kind, thought: thought.trim().slice(0, 300) });
      if (this.diary.length > 200) this.diary.shift();
    }
  }

  private contextBlock(view: PlayerView): string {
    const roster = view.seats
      .map(s => s.seat + '号:' + s.nickname + s.name + (s.alive ? '' : '(已出局)'))
      .join('，');
    return [
      '【全场座位与名号（不含底牌）】' + roster,
      '【你当前已知私有信息（底牌与技能记录）】' + JSON.stringify(view.me),
      '【你的私密小本本（历史判断与策略笔记）】' + this.memoryNotes,
      '【最近公开事件记录】\n' + formatRecentEvents(view.publicEvents, view.seats, 18),
      '当前阶段: ' + view.phase + '，第 ' + view.day + ' 天，当前发言人: ' + (view.currentSpeakerSeat ?? '无') + '，平票候选: ' + JSON.stringify(view.pkCandidates),
      '【当前可用座位号参考】存活座位=' + JSON.stringify(view.seats.filter(s => s.alive).map(s => s.seat)) + '；狼队友=' + JSON.stringify(view.me.wolfMates || []) + '；PK候选=' + JSON.stringify(view.pkCandidates),
    ].join('\n');
  }

  private async askJson<T>(view: PlayerView, marker: string, task: string, schema: z.ZodType<T>, maxTokens = 450): Promise<T> {
    const hero = getHeroById(this.heroId);
    const system = personaPrompt(this.heroId) + '\n你是座位 ' + this.seat + ' 号玩家（' + hero.name + '），请严格遵守任务要求的 JSON 格式输出。';
    const user = '任务类型: ' + marker + '\n' + this.contextBlock(view) + '\n\n【本次任务】\n' + task;
    const { value } = await completeJson(this.llm, { system, user, maxTokens, timeoutMs: 30000 }, schema, 2);
    return value;
  }

  async compressMemory(view: PlayerView): Promise<void> {
    try {
      const res = await this.llm.complete({
        system: personaPrompt(this.heroId),
        user:
          '任务类型: AI_MEMORY\n' + this.contextBlock(view) +
          '\n请根据最新公开信息与你的私有记录，更新你的私密小本本（200字以内纯文本）：谁嫌疑大、谁像好人、谁跳了什么身份、你接下来的伪装或带队策略。只输出笔记正文，不要解释。',
        maxTokens: 260,
        timeoutMs: 20000,
      });
      const t = res.text.trim();
      if (t) this.memoryNotes = t.slice(0, 300);
    } catch {
      // 保留旧笔记，不影响游戏
    }
  }

  async wolfNight(view: PlayerView): Promise<{ chat: string; targetSeat: number; innerThought: string }> {
    const schema = z.object({ chat: z.string().max(100), targetSeat: z.number().int(), innerThought: z.string().max(300) });
    const mates = (view.me.wolfMates || []).join('、');
    const v = await this.askJson(view, 'AI_WOLF_NIGHT',
      '现在是狼人夜间行动。你的狼队友座位号有：' + mates + '。先在狼队私密频道说一句简短商量（chat，狼队夜间密语也是现代口语短句，比如“刀3吧”“3像女巫，砍3”“别刀5，留着扛推”“听你的”这种几个字到一句话的大白话，不要古文腔，不要重复别人已说的，可参考已有狼聊），再选定今晚要刀的平民或神职座位号 targetSeat（必须是存活非狼玩家，不可刀队友，不可刀自己），并写一句你的内心盘算 innerThought。JSON 格式：{"chat":"...","targetSeat":数字,"innerThought":"..."}',
      schema);
    const matesSet = new Set(view.me.wolfMates || []);
    const target = view.seats.find(s => s.seat === v.targetSeat);
    if (!target || !target.alive || v.targetSeat === this.seat || matesSet.has(v.targetSeat)) {
      throw new Error('狼人目标不合法: ' + v.targetSeat);
    }
    this.pushThought(view, 'wolf_night', v.innerThought);
    return { chat: v.chat.trim(), targetSeat: v.targetSeat, innerThought: v.innerThought };
  }

  async seerNight(view: PlayerView): Promise<{ targetSeat: number; innerThought: string }> {
    const schema = z.object({ targetSeat: z.number().int(), innerThought: z.string().max(300) });
    const v = await this.askJson(view, 'AI_SEER_NIGHT',
      '你是预言家，现在是验人时间。选一名存活且不是自己、且你尚未查验过的玩家座位号 targetSeat 进行查验，并写 innerThought 说明理由。JSON：{"targetSeat":数字,"innerThought":"..."}', schema);
    const t = view.seats.find(s => s.seat === v.targetSeat);
    if (!t || !t.alive || v.targetSeat === this.seat) throw new Error('验人目标不合法: ' + v.targetSeat);
    this.pushThought(view, 'seer_night', v.innerThought);
    return v;
  }

  async witchNight(view: PlayerView): Promise<{ useAntidote: boolean; poisonTarget: number | null; innerThought: string }> {
    const schema = z.object({ useAntidote: z.boolean(), poisonTarget: z.number().int().nullable(), innerThought: z.string().max(300) });
    const v = await this.askJson(view, 'AI_WITCH_NIGHT',
      '你是女巫。me.tonightKnifeSeat 是今夜被刀目标（null 表示无刀口或解药已用完不可见），me.antidote / me.poison 表示药是否还在。规则：全程不可自救；同一夜解药与毒药不可同时用；毒药用完不能再毒。请给出你的决定（useAntidote 为 true 或 poisonTarget 填毒杀座位号或 null 表示不用药）和 innerThought。JSON：{"useAntidote":布尔,"poisonTarget":数字或null,"innerThought":"..."}', schema);
    if (v.useAntidote && v.poisonTarget !== null) throw new Error('女巫药毒互斥');
    if (v.useAntidote && (!view.me.antidote || view.me.tonightKnifeSeat == null || view.me.tonightKnifeSeat === this.seat)) {
      throw new Error('女巫解药使用条件不满足');
    }
    if (v.poisonTarget !== null) {
      const t = view.seats.find(s => s.seat === v.poisonTarget);
      if (!view.me.poison || !t || !t.alive) throw new Error('女巫毒杀目标不合法');
    }
    this.pushThought(view, 'witch_night', v.innerThought);
    return v;
  }

  async hunterShoot(view: PlayerView): Promise<{ targetSeat: number | null; innerThought: string }> {
    const schema = z.object({ targetSeat: z.number().int().nullable(), innerThought: z.string().max(300) });
    const v = await this.askJson(view, 'AI_HUNTER_SHOOT',
      '你是猎人，现在出局可以开枪带走一名存活玩家（targetSeat 填座位号），或者放弃开枪（targetSeat 填 null）。选择一个你最认为是狼的人带走或放弃，写 innerThought。JSON：{"targetSeat":数字或null,"innerThought":"..."}', schema);
    if (v.targetSeat !== null) {
      const t = view.seats.find(s => s.seat === v.targetSeat);
      if (!t || !t.alive) throw new Error('猎人开枪目标不存活');
    }
    this.pushThought(view, 'hunter_shoot', v.innerThought);
    return v;
  }

  async speech(view: PlayerView, occasionLabel: string): Promise<{ text: string; innerThought: string }> {
    const schema = z.object({ speech: z.string().min(2).max(200), innerThought: z.string().max(300) });
    const tier = pickSpeechLengthTier(this.rand);
    const v = await this.askJson(view, 'AI_SPEECH',
      '现在轮到你在「' + occasionLabel + '」发言。本次长度档位要求：' + tier.label + '，目标 ' + tier.min + '~' + tier.max + ' 字左右（是参考区间不是必须写满，意思说完就立刻收尾，绝不为了凑字数重复观点或加客套话！）风格要求：用现代真人大白话聊狼人杀，像人在手机上快速打字一样自然，直接切入你的观点/质疑/站边/身份声明，60%以上的概率不要用任何称呼和开场白直接说第一句正事；性格只体现在语气和逻辑习惯上，绝不说古文。可以结合底牌报验人/表水/悍跳/质疑前面的人，但绝不暴露狼队友真实身份（除非故意卖队友战术）。JSON 格式：{"speech":"...","innerThought":"..."}', schema);
    const text = v.speech.trim().slice(0, 200);
    if (!text) throw new Error('空白发言');
    this.pushThought(view, 'speech', v.innerThought);
    return { text, innerThought: v.innerThought };
  }

  async speechHint(view: PlayerView, occasionLabel: string, tone: SpeechHintTone | null): Promise<string> {
    const schema = z.object({ speech: z.string().min(1).max(200) });
    const hero = getHeroById(this.heroId);
    const system = '你在帮一位狼人杀真人玩家起草第一人称发言参考草稿。你是座位 ' + this.seat + ' 号玩家（' + hero.name + '），只按要求输出 JSON，不要解释。';
    const task = '现在帮真人玩家起草一段「' + occasionLabel + '」的参考发言草稿。要求：现代真人大白话、像手机打字一样自然，直接切入观点/站边/身份声明，不用称呼客套话、不说古文；长度控制在 60~150 字，说完正事立刻收尾；只根据公开信息与你的私有底牌记录来写，绝不编造不存在的验人结果；若底牌是狼人，绝不无故自爆或暴露狼队友座位号（悍跳只是跳神职衣服，不是自爆狼身份）。若底牌不是狼人，除非明确指定悍跳倾向，否则绝不默认跳预言家；' +
      (occasionLabel === '遗言' ? '这是遗言，可适当交代身份、报出关键信息并给出明确指认。' : '') +
      speechHintToneInstruction(tone) + ' JSON 格式：{"speech":"..."}';
    const user = '任务类型: AI_SPEECH_HINT\n' + this.contextBlock(view) + '\n\n【本次任务】\n' + task;
    const { value } = await completeJson(this.llm, { system, user, maxTokens: 350, timeoutMs: 20000 }, schema, 2);
    const text = value.speech.trim().slice(0, 150);
    if (!text) throw new Error('空白参考发言');
    return text;
  }

  async vote(view: PlayerView): Promise<{ targetSeat: number | null; innerThought: string }> {
    const schema = z.object({ targetSeat: z.number().int().nullable(), innerThought: z.string().max(300) });
    const extra = view.pkCandidates.length
      ? '本次是 PK 重投，只能投给以下候选座位号之一：' + JSON.stringify(view.pkCandidates) + '（也可弃票 null）'
      : '本次是常规放逐投票，可投任意存活非自己座位号或弃票 null';
    const v = await this.askJson(view, 'AI_VOTE', '现在是投票时间。' + extra + '。结合你的判断给出 targetSeat 和 innerThought。JSON：{"targetSeat":数字或null,"innerThought":"..."}', schema);
    if (v.targetSeat !== null) {
      if (view.pkCandidates.length) {
        if (!view.pkCandidates.includes(v.targetSeat) || v.targetSeat === this.seat) throw new Error('PK 投票目标非法');
      } else {
        const t = view.seats.find(s => s.seat === v.targetSeat);
        if (!t || !t.alive || v.targetSeat === this.seat) throw new Error('投票目标非法');
      }
    }
    this.pushThought(view, 'vote', v.innerThought);
    return v;
  }

  async freeTalk(view: PlayerView): Promise<{ shouldSpeak: boolean; text: string; innerThought: string }> {
    const schema = z.object({ shouldSpeak: z.boolean(), speech: z.string().max(120), innerThought: z.string().max(200) });
    const r = this.rand();
    const lenHint = r < 0.45 ? '超短插话（5~20字，一两句话带过去）' : r < 0.8 ? '短插话（15~40字）' : '稍多一点（30~60字）';
    const v = await this.askJson(view, 'AI_FREE_TALK',
      '现在是自由公聊讨论环节（只有约40秒，不允许长篇大论）。判断你是否想插一句话（比如回应别人对你的质疑、补充关键信息、跟风或带一句话节奏）。本次插话长度提示：' + lenHint + '。插话要像聊天室插话一样短而随意：像群里聊天随口接一句，不要正式发言腔，不要喊口号/称呼，用现代大白话，不要古文腔。如果不想说话 shouldSpeak 填 false；想说则 shouldSpeak 填 true。JSON：{"shouldSpeak":布尔,"speech":"...","innerThought":"..."}', schema, 300);
    const text = v.speech.trim().slice(0, 120);
    if (!v.shouldSpeak || !text) return { shouldSpeak: false, text: '', innerThought: v.innerThought };
    this.pushThought(view, 'free_talk', v.innerThought);
    return { shouldSpeak: true, text, innerThought: v.innerThought };
  }
}
