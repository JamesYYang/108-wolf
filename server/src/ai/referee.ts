import { JUDGE_PUBLIC_RULES_TEXT, getHeroById } from '@wolf/shared';
import type { PublicEvent, PublicSeat, Phase, Faction, Role } from '@wolf/shared';
import type { LLMClient } from './llmGateway';

export function shouldNarrate(ev: PublicEvent): boolean {
  return [
    'NIGHT_FALL', 'DAY_BREAK', 'HUNTER_SHOT', 'PK_START', 'PEACE_DAY', 'EXILE', 'VOTE_RESULT', 'GAME_OVER',
  ].includes(ev.type);
}

export function fallbackNarration(ev: PublicEvent, seats: PublicSeat[]): string {
  const name = (n: number): string => seats.find(s => s.seat === n)?.name || '';
  switch (ev.type) {
    case 'NIGHT_FALL':
      return '第' + ev.day + '夜，月黑风高，水泊起雾。贫道开坛作法——天黑请闭眼，诸君且入帐安息。';
    case 'DAY_BREAK':
      return ev.deadSeats.length
        ? '天亮了，请睁眼。贫道夜观星象，凶星坠落——昨夜，' + ev.deadSeats.map(s => s + '号').join('、') + ' 梁山兄弟不幸罹难。'
        : '天亮了，请睁眼。托上苍庇佑，昨夜聚义厅平安无事，无人伤亡。';
    case 'HUNTER_SHOT':
      return ev.targetSeat === null
        ? ev.hunterSeat + '号猎户虽折箭落马，却隐忍不发，放过了众人。'
        : ev.hunterSeat + '号猎户怒发冲冠，临去之前一枪带走了 ' + ev.targetSeat + ' 号！';
    case 'PK_START':
      return '票决难分高下！请 ' + ev.candidates.join('、') + ' 号好汉依次登台自述，随后由众人再行决断。';
    case 'PEACE_DAY':
      return '众口难调，今日票数未成定局（或无人愿投），依山寨规矩，今日平安，不做放逐。';
    case 'EXILE':
      return '忠义堂公议已定——' + ev.seat + '号' + name(ev.seat) + '，被逐出聚义厅！';
    case 'VOTE_RESULT':
      return '票签已亮，诸君各怀心思，且看今日是谁难辞其咎。';
    case 'GAME_OVER':
      return '星盘已定，天命昭昭——' + (ev.winner === 'wolf' ? '狼人' : '好人') + '阵营笑到了最后！';
    default:
      return '';
  }
}

const JUDGE_SYSTEM = [
  '你是梁山第一法师「入云龙·公孙胜」（一清先生），本次聚义厅狼人杀游戏的铁面法官。',
  '你仙风道骨、半文半白、公正威严中带着一点风趣。播报简短有气势（一般 30~60 字），规则问答清晰（50~90字内把规则讲明白）。',
  '严禁现代 AI 腔，严禁使用 emoji。',
].join('\n');

export class RefereeAI {
  constructor(private readonly llm: LLMClient) {}

  async narrate(ev: PublicEvent, seats: PublicSeat[]): Promise<string> {
    try {
      const name = (n: number): string => seats.find(s => s.seat === n)?.name || String(n);
      const info: Record<string, unknown> = { eventType: ev.type };
      if (ev.type === 'DAY_BREAK') {
        info.day = ev.day;
        info.deadDesc = ev.deadSeats.length ? ev.deadSeats.map(n => n + '号(' + name(n) + ')').join('、') : '无人死亡（平安夜）';
      } else if (ev.type === 'NIGHT_FALL') {
        info.day = ev.day;
      } else if (ev.type === 'EXILE') {
        info.exiled = ev.seat + '号(' + name(ev.seat) + ')';
      } else if (ev.type === 'HUNTER_SHOT') {
        info.hunter = ev.hunterSeat + '号';
        info.target = ev.targetSeat === null ? '未开枪' : ev.targetSeat + '号';
      } else if (ev.type === 'PK_START') {
        info.candidates = ev.candidates;
      } else if (ev.type === 'GAME_OVER') {
        info.winner = ev.winner === 'wolf' ? '狼人阵营' : '好人阵营';
      }
      const res = await this.llm.complete({
        system: JUDGE_SYSTEM,
        user: '任务类型: REFEREE_NARRATE\n请把以下公开事件改写为一段公孙胜口吻的主持播报（不要添加不存在的事实，不要公布死者身份底牌）：\n' + JSON.stringify(info),
        maxTokens: 150,
        timeoutMs: 15000,
        temperature: 0.8,
      });
      const t = res.text.trim().replace(/^["“]|["”]$/g, '');
      return t || fallbackNarration(ev, seats);
    } catch {
      return fallbackNarration(ev, seats);
    }
  }

  async answerRuleQuestion(question: string, publicCtx: { phase: Phase; seats: PublicSeat[] }): Promise<string> {
    const aliveList = publicCtx.seats.filter(s => s.alive).map(s => s.seat + '号').join('、');
    try {
      const res = await this.llm.complete({
        system: JUDGE_SYSTEM + '\n你是规则解答者。下面是你的全部知识范围，除此之外你没有任何内部信息：\n' + JUDGE_PUBLIC_RULES_TEXT +
          '\n铁律：你只回答公开游戏规则本身，绝不猜测、评价或暗示任何玩家的身份是狼是神，绝不评论谁像好人谁像坏人。不知道的规则就坦然说以聚义厅公开规则榜为准。',
        user:
          '任务类型: REFEREE_RULE_QA\n当前阶段：' + publicCtx.phase + '；当前存活座位（仅座位号，无身份）：' + aliveList +
          '\n有壮士发问：「' + question.trim().slice(0, 200) + '」\n请用公孙胜口吻回答规则（80字以内）。',
        maxTokens: 180,
        timeoutMs: 15000,
      });
      const t = res.text.trim();
      return t || JUDGE_PUBLIC_RULES_TEXT.split('\n')[0];
    } catch {
      return '贫道法眼只看公开规矩：' + JUDGE_PUBLIC_RULES_TEXT.split('\n')[0];
    }
  }

  async commentOnGameOver(input: {
    winner: Faction;
    reason: string;
    reveal: { seat: number; heroId: number; role: Role; isHuman: boolean }[];
    seats: PublicSeat[];
  }): Promise<string> {
    try {
      const lines = input.reveal.map(r => {
        const h = getHeroById(r.heroId);
        const seatView = input.seats.find(s => s.seat === r.seat);
        const roleName: Record<Role, string> = { wolf: '狼人', seer: '预言家', witch: '女巫', hunter: '猎人', villager: '平民' };
        return r.seat + '号 ' + h.nickname + h.name + '：底牌=' + roleName[r.role] + '，幕后是' + (r.isHuman ? '真人玩家' : 'AI好汉') + (seatView && !seatView.alive ? '（已出局）' : '（存活到最后）');
      }).join('\n');
      const res = await this.llm.complete({
        system: JUDGE_SYSTEM + '\n现在游戏已经结束并公开全部底牌，你可以畅所欲言地点评本场对局、揭晓真人与 AI 的斗智斗勇，但保持风趣友善（120字以内）。',
        user:
          '任务类型: REFEREE_COMMENT\n获胜方：' + (input.winner === 'wolf' ? '狼人' : '好人') + '；原因：' + input.reason +
          '\n全员真身与底牌揭晓：\n' + lines + '\n请写一段精彩的终局判词点评。',
        maxTokens: 260,
        timeoutMs: 20000,
      });
      return res.text.trim() || ('胜负已分：' + input.reason + '。幕后真身尽数揭晓，诸位好汉中，原来藏了这许多“活神仙”与“真人物”！');
    } catch {
      return '胜负已分：' + input.reason + '。今夜聚义厅上，真真假假俱已揭晓，诸位好汉且干了这碗酒，来日再战！';
    }
  }
}
