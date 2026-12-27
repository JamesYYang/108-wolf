import { z } from 'zod';
import { getHeroById } from '@wolf/shared';
import type { PlayerView, PublicEvent, PublicSeat, DiaryEntry } from '@wolf/shared';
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

export class PlayerAgent {
  private memoryNotes = '暂无长期笔记，凭当前观察判断。';
  private readonly diary: DiaryEntry[] = [];

  constructor(
    public readonly seat: number,
    public readonly heroId: number,
    private readonly llm: LLMClient,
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
      '现在是狼人夜间行动。你的狼队友座位号有：' + mates + '。先在狼队私密频道说一句简短商量（chat，1句话，不要重复别人已说的，可参考已有狼聊），再选定今晚要刀的平民或神职座位号 targetSeat（必须是存活非狼玩家，不可刀队友，不可刀自己），并写一句你的内心盘算 innerThought。JSON 格式：{"chat":"...","targetSeat":数字,"innerThought":"..."}',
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
    const v = await this.askJson(view, 'AI_SPEECH',
      '现在轮到你在「' + occasionLabel + '」发言。请结合你的底牌、已知信息、前面人的发言和你的梁山人设发言（80~150字，自然口语，像真人桌游玩家，不要背书）。策略提示：好人可分析逻辑、适度跳身份报信息或藏身份；狼人可表水、带节奏、悍跳或搅浑水，但发言中绝不能暴露狼队友真实身份给好人（除非你决定悍跳卖队友）。JSON：{"speech":"公开发言内容","innerThought":"你的真实想法"}', schema);
    const text = v.speech.trim().slice(0, 200);
    if (!text) throw new Error('空白发言');
    this.pushThought(view, 'speech', v.innerThought);
    return { text, innerThought: v.innerThought };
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
    const v = await this.askJson(view, 'AI_FREE_TALK',
      '现在是自由公聊讨论环节（只有约40秒，不允许长篇大论）。判断你是否想插一句话（比如回应别人对你的质疑、补充关键信息、跟风或带一句话节奏）。如果不想说话 shouldSpeak 填 false；想说则 shouldSpeak 填 true 并给一句简短口语（15~60字）。JSON：{"shouldSpeak":布尔,"speech":"...","innerThought":"..."}', schema, 300);
    const text = v.speech.trim().slice(0, 120);
    if (!v.shouldSpeak || !text) return { shouldSpeak: false, text: '', innerThought: v.innerThought };
    this.pushThought(view, 'free_talk', v.innerThought);
    return { shouldSpeak: true, text, innerThought: v.innerThought };
  }
}
