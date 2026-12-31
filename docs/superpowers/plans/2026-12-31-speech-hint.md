# AI 真人参考发言（灰字提示 + Tab 填入）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 轮到真人进行正式发言 / PK / 遗言时，AI 基于本人视角生成参考发言草稿，以浅灰幽灵文字提示在输入框内，支持 Tab 填入、换一条与倾向标签。

**Architecture:** 仿照 `ask_judge` 的定向请求-响应链路：客户端发 `request_speech_hint`，`GameSession` 校验当前回合与真人控制权后，用临时 `PlayerAgent`（不污染日记和记忆笔记）调 LLM 生成，只单发给请求玩家 `speech_hint`。前端 store 存最近一次草稿并按 turnKey 过滤过期数据，`GameScreen` 用覆盖式浅灰 ghost 层展示（不与非空正文重叠），Tab 仅在空输入框且非输入法组词时填入。

**Tech Stack:** TypeScript (ESM, strict)、Zod、Vitest（node 环境）、React 18、WebSocket (`ws`)、npm workspaces（根目录跑 `npx vitest run` / `npm test`）。

**Spec:** `docs/superpowers/specs/2026-12-31-speech-hint-design.md`

## Global Constraints

- 所有代码与命令从仓库根目录 `d:/code/cowork/wolf` 执行；路径一律用正斜杠；不要运行 `rm -rf`。
- 已在特性分支 `feat/speech-hint` 上开发（不建 worktree），每个任务完成后按步骤 commit。
- 草稿严格按本人视角 `engine.getViewFor(seat)` 生成，只通过 `callbacks.sendToPlayer(playerId, ...)` 单发给请求者，绝不进公共 feed、广播或 `stream` 消息。
- 草稿**禁止调用 `pushThought` 或写 `memoryNotes`**，不得污染结算复盘日记。
- `speech_hint.text` 必须 trim 后非空且长度 ≤ 150 字；LLM 失败用现有 `fallbackSpeech(view, rng)` 兜底（同样 ≤150 字）。
- 适用阶段仅 `DAY_SPEECH`、`PK_SPEECH`、`LAST_WORDS`，且 `currentSpeakerSeat === view.seatId` 且非 AI 托管（`!isAICtrl(seat)`）。
- Tab 填入只在 `speechText === ""`、有可用草稿、`key === "Tab"`、`!shiftKey`、非输入法组词（`!isComposing` 且 `keyCode !== 229`）时触发；其他情况绝不 `preventDefault()`。
- 前端 UI 测试不引入 DOM 测试库（vitest `environment: "node"`），交互判定逻辑一律抽成纯函数在 `shared` 或 `web` 测试。
- `GameScreen` 的 ghost 层采用**覆盖在 textarea 上层**（`pointer-events: none`）而非改 textarea 透明背景：因为 ghost 只在 `speechText` 为空时非空，永不与用户正文重叠，这样可完整保留 `.textarea-input` 原有的深色/浅色主题背景与 focus 金边样式（这是对 spec 6 节 CSS 实现的等价简化，视觉与交互效果一致）。

---

## 文件结构总览

- `shared/src/protocol.ts`：新增 `SpeechHintTone`、`speechHintToneSchema`、`request_speech_hint` / `speech_hint` 消息类型与 schema。
- `shared/src/speechHint.ts`（新建）：前后端共享的纯函数 `computeSpeechHintTurnKey`、`isSpeechHintPhase`、`isHumanSpeechHintTurn`、`shouldAcceptHintTab`。
- `shared/src/index.ts`：导出新文件 `export * from './speechHint';`（注意现有 `index.ts` 是单行无换行拼接，修改时格式化成正常多行 export）。
- `server/src/ai/playerAgent.ts`：新增 `PlayerAgent.speechHint(view, occasionLabel, tone)` 与导出的 `speechHintToneInstruction(tone)`。
- `server/src/session/gameSession.ts`：新增 `requestSpeechHint(playerId, reqId, tone)`、在途合并与冷却表、过期丢弃及生命周期清理。
- `server/src/net/wsServer.ts`：switch 增加 `case 'request_speech_hint'`。
- `web/src/state/store.ts`：`ClientGameState` 增加 `speechHint: { reqId: string; turnKey: string; text: string } | null` 并在 reducer 中维护。
- `web/src/components/GameScreen.tsx`、`web/src/App.tsx`、`web/src/styles.css`：UI、ghost、键盘与样式接线。

---

### Task 1: 协议类型、Schema 与共享纯函数

**Files:**
- Modify: `shared/src/protocol.ts`
- Create: `shared/src/speechHint.ts`
- Modify: `shared/src/index.ts`
- Test: `shared/test/protocol.test.ts`、`shared/test/speechHint.test.ts`（新建）

**Interfaces:**
- Consumes: 现有 `clientMessageSchema`、`ClientMessage`、`ServerMessage`、`PlayerView`、`Phase`（`Phase` 在 `shared/src/types.ts`，`PlayerView.phase` 类型即 `Phase`）。
- Produces:
  - `type SpeechHintTone = 'hantiao' | 'biaoshui' | 'strong' | 'lowkey'`
  - `speechHintToneSchema: z.ZodEnum<...>`
  - `ClientMessage` 新分支 `{ type: 'request_speech_hint'; reqId: string; tone: SpeechHintTone | null }`
  - `ServerMessage` 新分支 `{ type: 'speech_hint'; reqId: string; text: string }`
  - `computeSpeechHintTurnKey(view: Pick<PlayerView, 'phase' | 'day' | 'deadlineTs' | 'currentSpeakerSeat'>): string`
  - `isSpeechHintPhase(phase: PlayerView['phase']): boolean`
  - `isHumanSpeechHintTurn(view: PlayerView | null): boolean`
  - `shouldAcceptHintTab(args: { key: string; shiftKey: boolean; isComposing: boolean; keyCode?: number; speechText: string; hasHint: boolean }): boolean`

- [ ] **Step 1: 写失败的测试**

在 `shared/test/protocol.test.ts` 末尾追加：

```ts

describe('AI 参考发言协议校验', () => {
  it('接受合法的 request_speech_hint（含四种 tone 与 null）', () => {
    for (const tone of [null, 'hantiao', 'biaoshui', 'strong', 'lowkey'] as const) {
      expect(clientMessageSchema.safeParse({ type: 'request_speech_hint', reqId: 'r-1', tone }).success).toBe(true);
    }
  });

  it('拒绝非法 tone、空 reqId 与超长 reqId', () => {
    expect(clientMessageSchema.safeParse({ type: 'request_speech_hint', reqId: 'r-1', tone: 'yolo' }).success).toBe(false);
    expect(clientMessageSchema.safeParse({ type: 'request_speech_hint', reqId: '', tone: null }).success).toBe(false);
    expect(clientMessageSchema.safeParse({ type: 'request_speech_hint', reqId: 'x'.repeat(65), tone: null }).success).toBe(false);
  });
});
```

新建 `shared/test/speechHint.test.ts`：

```ts
import { describe, it, expect } from 'vitest';
import type { PlayerView } from '../src/types';
import { computeSpeechHintTurnKey, isHumanSpeechHintTurn, shouldAcceptHintTab } from '../src/speechHint';

function baseView(patch: Partial<PlayerView> = {}): PlayerView {
  return {
    seatId: 3, day: 1, phase: 'DAY_SPEECH', deadlineTs: 1000, winner: null,
    seats: [], currentSpeakerSeat: 3, pkCandidates: [], publicEvents: [],
    me: { role: 'wolf', alive: true }, ...patch,
  };
}

describe('参考发言共享纯函数', () => {
  it('isHumanSpeechHintTurn 仅在三个发言阶段且轮到本人时为 true', () => {
    expect(isHumanSpeechHintTurn(baseView({ phase: 'DAY_SPEECH' }))).toBe(true);
    expect(isHumanSpeechHintTurn(baseView({ phase: 'PK_SPEECH' }))).toBe(true);
    expect(isHumanSpeechHintTurn(baseView({ phase: 'LAST_WORDS' }))).toBe(true);
    expect(isHumanSpeechHintTurn(baseView({ phase: 'FREE_TALK' }))).toBe(false);
    expect(isHumanSpeechHintTurn(baseView({ currentSpeakerSeat: 4 }))).toBe(false);
    expect(isHumanSpeechHintTurn(baseView({ currentSpeakerSeat: null }))).toBe(false);
    expect(isHumanSpeechHintTurn(null)).toBe(false);
  });

  it('computeSpeechHintTurnKey 随阶段/天数/截止期/发言人变化', () => {
    const k = computeSpeechHintTurnKey(baseView());
    expect(k).toBe('DAY_SPEECH:1:1000:3');
    expect(computeSpeechHintTurnKey(baseView({ currentSpeakerSeat: 4 }))).not.toBe(k);
    expect(computeSpeechHintTurnKey(baseView({ deadlineTs: 2000 }))).not.toBe(k);
  });

  it('shouldAcceptHintTab 只在空框+有草稿+非组词+非Shift Tab 时通过', () => {
    const ok = { key: 'Tab', shiftKey: false, isComposing: false, speechText: '', hasHint: true };
    expect(shouldAcceptHintTab(ok)).toBe(true);
    expect(shouldAcceptHintTab({ ...ok, speechText: '我' })).toBe(false);
    expect(shouldAcceptHintTab({ ...ok, hasHint: false })).toBe(false);
    expect(shouldAcceptHintTab({ ...ok, isComposing: true })).toBe(false);
    expect(shouldAcceptHintTab({ ...ok, keyCode: 229 })).toBe(false);
    expect(shouldAcceptHintTab({ ...ok, shiftKey: true })).toBe(false);
    expect(shouldAcceptHintTab({ ...ok, key: 'Enter' })).toBe(false);
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npx vitest run shared/test/protocol.test.ts shared/test/speechHint.test.ts`
Expected: FAIL（`../src/speechHint` 模块不存在，`request_speech_hint` schema 校验失败）

- [ ] **Step 3: 实现协议与纯函数**

1. 修改 `shared/src/protocol.ts`：
   - 在 `export type ClientMessage` 之前加入：
     ```ts
     export type SpeechHintTone = 'hantiao' | 'biaoshui' | 'strong' | 'lowkey';
     export const speechHintToneSchema = z.enum(['hantiao', 'biaoshui', 'strong', 'lowkey']);
     ```
   - 在 `ClientMessage` 联合类型 `| { type: 'ask_judge'; question: string };` 的末尾分号前加一行分支（并把原分号去掉）：
     `  | { type: 'request_speech_hint'; reqId: string; tone: SpeechHintTone | null };`
   - 在 `ServerMessage` 联合类型 `| { type: 'error'; message: string };` 的分号前加：
     `  | { type: 'speech_hint'; reqId: string; text: string };`
   - 在 `clientMessageSchema` 数组中 `ask_judge` 那一项后面追加：
     `  z.object({ type: z.literal('request_speech_hint'), reqId: z.string().min(1).max(64), tone: speechHintToneSchema.nullable() }),`

2. 新建 `shared/src/speechHint.ts`：

```ts
import type { PlayerView } from './types';

export function isSpeechHintPhase(phase: PlayerView['phase']): boolean {
  return phase === 'DAY_SPEECH' || phase === 'PK_SPEECH' || phase === 'LAST_WORDS';
}

export function computeSpeechHintTurnKey(
  view: Pick<PlayerView, 'phase' | 'day' | 'deadlineTs' | 'currentSpeakerSeat'>,
): string {
  return view.phase + ':' + view.day + ':' + view.deadlineTs + ':' + view.currentSpeakerSeat;
}

export function isHumanSpeechHintTurn(view: PlayerView | null): boolean {
  return Boolean(
    view &&
    isSpeechHintPhase(view.phase) &&
    view.currentSpeakerSeat !== null &&
    view.currentSpeakerSeat === view.seatId,
  );
}

export function shouldAcceptHintTab(args: {
  key: string;
  shiftKey: boolean;
  isComposing: boolean;
  keyCode?: number;
  speechText: string;
  hasHint: boolean;
}): boolean {
  if (args.key !== 'Tab' || args.shiftKey) return false;
  if (args.isComposing || args.keyCode === 229) return false;
  return args.speechText === '' && args.hasHint;
}
```

3. 修改 `shared/src/index.ts` 为：

```ts
export * from './types';
export * from './rules';
export * from './heroes';
export * from './protocol';
export * from './speechHint';
```

- [ ] **Step 4: 跑测试确认通过**

Run: `npx vitest run shared/test/protocol.test.ts shared/test/speechHint.test.ts shared/test/heroes.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add shared/src/protocol.ts shared/src/speechHint.ts shared/src/index.ts shared/test/protocol.test.ts shared/test/speechHint.test.ts
git commit -m "feat(shared): AI 参考发言协议与回合/Tab 纯函数"
```

---

### Task 2: PlayerAgent.speechHint 生成方法

**Files:**
- Modify: `server/src/ai/playerAgent.ts`
- Test: `server/test/playerAgent.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `SpeechHintTone`；现有 `completeJson`（已从 `./llmGateway` 导入）、`getHeroById`、`this.contextBlock(view)`、`this.llm`。注意 `playerAgent.ts` 顶部当前是 `import type { PlayerView, PublicEvent, PublicSeat, DiaryEntry } from '@wolf/shared';`，把 `SpeechHintTone` 加进这个 type import。
- Produces: `PlayerAgent.speechHint(view: PlayerView, occasionLabel: string, tone: SpeechHintTone | null): Promise<string>`；导出函数 `speechHintToneInstruction(tone: SpeechHintTone | null): string`。

- [ ] **Step 1: 写失败的测试**

在 `server/test/playerAgent.test.ts` 末尾追加：

```ts

describe('PlayerAgent 参考发言草稿 speechHint', () => {
  function advanceToDaySpeech(g: GameEngine) {
    for (const w of g.getState().seats.filter(s => s.role === 'wolf')) {
      const target = g.getState().seats.find(x => x.role === 'villager')!;
      g.submitAction(w.seat, { type: 'wolf_kill', targetSeat: target.seat });
    }
    const seer = g.getState().seats.find(s => s.role === 'seer')!;
    g.submitAction(seer.seat, { type: 'seer_check', targetSeat: g.getState().seats.find(s => s.role === 'wolf')!.seat });
    if (g.getPhase() === 'NIGHT_WITCH') {
      const witch = g.getState().seats.find(s => s.role === 'witch')!;
      g.submitAction(witch.seat, { type: 'witch_action', useAntidote: false, poisonTarget: null });
    }
    return g.getViewFor(1).currentSpeakerSeat!;
  }

  it('使用中立场 system、输出≤150字文本且不写 diary / memoryNotes', async () => {
    const g = new GameEngine({ boardSize: 9, humans: [], seed: 42, now: 0 });
    const seat = advanceToDaySpeech(g);
    const heroId = g.getState().seats.find(s => s.seat === seat)!.heroId;
    const longText = '我'.repeat(180);
    const llm = new FakeLLMClient(() => JSON.stringify({ speech: longText }));
    const agent = new PlayerAgent(seat, heroId, llm);
    const text = await agent.speechHint(g.getViewFor(seat), '白天正式发言', 'strong');

    expect(text).toHaveLength(150);
    expect(agent.getDiary()).toHaveLength(0);
    expect(llm.calls).toHaveLength(1);
    expect(llm.calls[0].system).not.toContain('【说话口吻】');
    expect(llm.calls[0].system).toContain('你是座位 ' + seat + ' 号玩家');
    expect(llm.calls[0].user).toContain('任务类型: AI_SPEECH_HINT');
    expect(llm.calls[0].user).toContain('强硬找狼');
    expect(llm.calls[0].user).toContain('白天正式发言');
  });

  it('各 tone 指令映射正确，null 走局势自由发挥', () => {
    expect(speechHintToneInstruction('hantiao')).toContain('悍跳');
    expect(speechHintToneInstruction('biaoshui')).toContain('表水');
    expect(speechHintToneInstruction('strong')).toContain('强硬找狼');
    expect(speechHintToneInstruction('lowkey')).toContain('低调观察');
    expect(speechHintToneInstruction(null)).toContain('不指定倾向');
  });

  it('LLM 持续返回空白或坏 JSON 时抛错（供上层 fallback）', async () => {
    const g = new GameEngine({ boardSize: 9, humans: [], seed: 42, now: 0 });
    const seat = advanceToDaySpeech(g);
    const heroId = g.getState().seats.find(s => s.seat === seat)!.heroId;
    const llm = new FakeLLMClient(() => JSON.stringify({ speech: '   ' }));
    const agent = new PlayerAgent(seat, heroId, llm);
    await expect(agent.speechHint(g.getViewFor(seat), '白天正式发言', null)).rejects.toThrow();
  });
});
```

同时把 `server/test/playerAgent.test.ts` 第 4 行的 import 更新为：
`import { PlayerAgent, formatRecentEvents, pickSpeechLengthTier, speechHintToneInstruction } from '../src/ai/playerAgent';`

- [ ] **Step 2: 跑测试确认失败**

Run: `npx vitest run server/test/playerAgent.test.ts`
Expected: FAIL（`speechHintToneInstruction` 未导出、`agent.speechHint is not a function`）

- [ ] **Step 3: 实现 speechHint**

在 `server/src/ai/playerAgent.ts` 修改 type import：
`import type { PlayerView, PublicEvent, PublicSeat, DiaryEntry, SpeechHintTone } from '@wolf/shared';`

在 `pickSpeechLengthTier` 导出函数附近新增导出函数：

```ts
export function speechHintToneInstruction(tone: SpeechHintTone | null): string {
  switch (tone) {
    case 'hantiao': return '本次倾向【悍跳】：优先尝试跳预言家或穿神职衣服带队；若你的底牌是好人，谨慎包装但不要编造不存在的验人结果。';
    case 'biaoshui': return '本次倾向【表水藏身份】：低调解释自己的行为、打好关系，不主动跳身份，不强行带队。';
    case 'strong': return '本次倾向【强硬找狼】：明确给出怀疑对象与逻辑质疑，表明站边态度。';
    case 'lowkey': return '本次倾向【低调观察】：简短表态、不轻易站死边、少得罪人。';
    case null: return '本次不指定倾向：根据当前局势与你的底牌，自由选择最自然的一种策略。';
  }
}
```

在 `PlayerAgent` 类的 `speech(...)` 方法之后新增方法（直接放在 `speech` 方法闭合大括号后、`async vote` 前）：

```ts
  async speechHint(view: PlayerView, occasionLabel: string, tone: SpeechHintTone | null): Promise<string> {
    const schema = z.object({ speech: z.string().min(1).max(200) });
    const hero = getHeroById(this.heroId);
    const system = '你在帮一位狼人杀真人玩家起草第一人称发言参考草稿。你是座位 ' + this.seat + ' 号玩家（' + hero.name + '），只按要求输出 JSON，不要解释。';
    const task = '现在帮真人玩家起草一段「' + occasionLabel + '」的参考发言草稿。要求：现代真人大白话、像手机打字一样自然，直接切入观点/站边/身份声明，不用称呼客套话、不说古文；长度控制在 60~150 字，说完正事立刻收尾；只根据公开信息与你的私有底牌记录来写，绝不编造不存在的验人结果；若底牌是狼人，绝不无故自爆或暴露狼队友座位号（悍跳只是跳神职衣服，不是自爆狼身份）。' +
      speechHintToneInstruction(tone) + ' JSON 格式：{"speech":"..."}';
    const user = '任务类型: AI_SPEECH_HINT\n' + this.contextBlock(view) + '\n\n【本次任务】\n' + task;
    const { value } = await completeJson(this.llm, { system, user, maxTokens: 350, timeoutMs: 20000 }, schema, 2);
    const text = value.speech.trim().slice(0, 150);
    if (!text) throw new Error('空白参考发言');
    return text;
  }
```

说明：故意不用 `this.askJson`（它硬编码了 `personaPrompt(this.heroId)` 人设），也故意不调 `pushThought`。`contextBlock` 包含 `你是座位 X 号玩家` 之外的私有信息均来自传入的 `view`；`memoryNotes` 在新实例上为空字符串。

- [ ] **Step 4: 跑测试确认通过**

Run: `npx vitest run server/test/playerAgent.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add server/src/ai/playerAgent.ts server/test/playerAgent.test.ts
git commit -m "feat(ai): PlayerAgent 新增真人参考发言草稿生成 speechHint"
```

---

### Task 3: GameSession.requestSpeechHint 与 WS 路由

**Files:**
- Modify: `server/src/session/gameSession.ts`
- Modify: `server/src/net/wsServer.ts`
- Test: `server/test/speechHintSession.test.ts`（新建）
- Test: `server/test/wsServer.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `SpeechHintTone`、`computeSpeechHintTurnKey`、`isSpeechHintPhase`（从 `@wolf/shared` 导入）；Task 2 的 `PlayerAgent.speechHint`；现有 `fallbackSpeech`、`this.rng`、`this.roundId`、`this.isAICtrl(seat)`、`this.getSeatForPlayer(playerId)`。
- Produces: `GameSession.requestSpeechHint(playerId: string, reqId: string, tone: SpeechHintTone | null): void`。在 `startGame` / `restartToLobby` / `dispose` 清理相关 Map。

**实现规则（与 spec 5 节一致，细化为确定代码）：**
- turnKey 用共享 `computeSpeechHintTurnKey(view)`。在途表 key 为 `${seat}|${turnKey}|${tone ?? 'auto'}`。
- 同一在途 key 再次收到请求：**不新调 LLM**，只更新 `latestReqId = reqId`；完成后用 `latestReqId` 发送。
- 不同 tone（或 tone=null 与某 tone）允许各自在途并行；同 turnKey 内新发起（非合并）距上次新发起不足 3000ms 则忽略（新 turnKey 不受冷却限制）。
- 生成完成后的过期检查：`!this.disposed && this.engine && gen === this.roundId`，且 `getSeatForPlayer(playerId) === seat`，且重新取 `cur = this.engine.getViewFor(seat)` 满足 `isSpeechHintPhase(cur.phase)`、`computeSpeechHintTurnKey(cur) === turnKey`、`cur.currentSpeakerSeat === seat`、`!this.isAICtrl(seat)`。
- 完成后从 `hintInFlight` 删除条目，再 `sendToPlayer`。用 `finally` 确保异常时也清理条目。

- [ ] **Step 1: 写失败的测试**

新建 `server/test/speechHintSession.test.ts`：

```ts
import { describe, it, expect } from 'vitest';
import type { PlayerAction, PlayerView, ServerMessage, SpeechHintTone } from '@wolf/shared';
import { FakeLLMClient } from '../src/ai/fakeLLM';
import type { LLMRequest } from '../src/ai/llmGateway';
import { GameSession } from '../src/session/gameSession';

function nonSpeechAutoAction(view: PlayerView): PlayerAction | null {
  const aliveOthers = view.seats.filter(s => s.alive && s.seat !== view.seatId).map(s => s.seat);
  switch (view.phase) {
    case 'NIGHT_WOLF': {
      if (view.me.role !== 'wolf' || !view.me.alive) return null;
      if (Object.prototype.hasOwnProperty.call(view.me.wolfVotes || {}, view.seatId)) return null;
      const pool = aliveOthers.filter(x => !(view.me.wolfMates || []).includes(x));
      return pool.length ? { type: 'wolf_kill', targetSeat: pool[0] } : null;
    }
    case 'NIGHT_SEER':
      return view.me.role === 'seer' && view.me.alive && aliveOthers.length
        ? { type: 'seer_check', targetSeat: aliveOthers[0] } : null;
    case 'NIGHT_WITCH':
      return view.me.role === 'witch' && view.me.alive
        ? { type: 'witch_action', useAntidote: false, poisonTarget: null } : null;
    case 'HUNTER_SHOOT':
      return view.me.canShoot ? { type: 'hunter_shoot', targetSeat: null } : null;
    case 'VOTING':
      if (!view.me.alive || view.me.myVoteSubmitted) return null;
      if (view.pkCandidates.length && view.pkCandidates.includes(view.seatId)) return null;
      return { type: 'vote', targetSeat: null };
    default:
      return null;
  }
}

// 6 个真人占满 6 人板，夜晚/投票自动提交，正式发言一律停住不提交，保证稳定停在真人发言回合
function makeHumanTable(responder: (req: LLMRequest) => string | Promise<string> = () => JSON.stringify({ speech: '我听听后面怎么说，先表个水。' })) {
  const llm = new FakeLLMClient(req => {
    if (req.user.includes('AI_SPEECH_HINT')) return responder(req);
    if (!req.json) return '法官提示';
    if (req.user.includes('AI_SPEECH')) return JSON.stringify({ speech: 'AI 发言', innerThought: '想' });
    return '{}';
  });
  const inbox = new Map<string, ServerMessage[]>();
  const pids = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'];
  for (const p of pids) inbox.set(p, []);
  const session = new GameSession({
    roomCode: '654321',
    llm,
    timers: { nightMs: 30000, speechMs: 60000, voteMs: 30000, freeTalkMs: 30000 },
    streamDelayMs: 0,
    turnDelayMs: 0,
    callbacks: {
      sendToPlayer: (pid, msg) => {
        inbox.get(pid)?.push(structuredClone(msg));
        if (msg.type === 'view' && session.getStatus() === 'PLAYING') {
          const act = nonSpeechAutoAction(msg.view);
          if (act) queueMicrotask(() => session.submitHumanAction(pid, act));
        }
      },
      broadcast: () => {},
    },
  });
  for (const p of pids) session.addPlayer(p);
  session.setOptions('p1', { boardSize: 6, autoHostByAI: true });
  session.startGame('p1');
  return { session, llm, inbox, pids };
}

async function waitFor(cond: () => boolean, ms = 3000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('waitFor 超时');
    await new Promise(r => setTimeout(r, 20));
  }
}

async function reachHumanSpeaker() {
  const table = makeHumanTable();
  await waitFor(() => {
    for (const p of table.pids) {
      const vs = table.inbox.get(p)!.filter(m => m.type === 'view') as Extract<ServerMessage, { type: 'view' }>[];
      const last = vs[vs.length - 1]?.view;
      if (last && (last.phase === 'DAY_SPEECH' || last.phase === 'PK_SPEECH' || last.phase === 'LAST_WORDS') && last.currentSpeakerSeat === last.seatId) return true;
    }
    return false;
  });
  const speakerPid = table.pids.find(p => {
    const vs = table.inbox.get(p)!.filter(m => m.type === 'view') as Extract<ServerMessage, { type: 'view' }>[];
    const last = vs[vs.length - 1]?.view;
    return Boolean(last && (last.phase === 'DAY_SPEECH' || last.phase === 'PK_SPEECH' || last.phase === 'LAST_WORDS') && last.currentSpeakerSeat === last.seatId);
  })!;
  table.session.dispose();
  // 返回未 dispose 的新局用于正式测试：直接在调用处重新构造更直观
  return speakerPid;
}

async function setupAtSpeakerTurn(responder?: (req: LLMRequest) => string | Promise<string>) {
  const table = makeHumanTable(responder);
  await waitFor(() => {
    for (const p of table.pids) {
      const vs = table.inbox.get(p)!.filter(m => m.type === 'view') as Extract<ServerMessage, { type: 'view' }>[];
      const last = vs[vs.length - 1]?.view;
      if (last && (last.phase === 'DAY_SPEECH' || last.phase === 'PK_SPEECH' || last.phase === 'LAST_WORDS') && last.currentSpeakerSeat === last.seatId) return true;
    }
    return false;
  });
  const speakerPid = table.pids.find(p => {
    const vs = table.inbox.get(p)!.filter(m => m.type === 'view') as Extract<ServerMessage, { type: 'view' }>[];
    const last = vs[vs.length - 1]?.view;
    return Boolean(last && (last.phase === 'DAY_SPEECH' || last.phase === 'PK_SPEECH' || last.phase === 'LAST_WORDS') && last.currentSpeakerSeat === last.seatId);
  })!;
  for (const p of table.pids) table.inbox.get(p)!.length = 0;
  return { ...table, speakerPid };
}

describe('GameSession AI 参考发言 requestSpeechHint', () => {
  it('非当前发言人请求被忽略；当前发言人请求只单发给本人，携带匹配 reqId', async () => {
    const t = await setupAtSpeakerTurn();
    try {
      const otherPid = t.pids.find(p => p !== t.speakerPid)!;
      t.session.requestSpeechHint(otherPid, 'r-other', null);
      await new Promise(r => setTimeout(r, 80));
      expect(t.llm.calls.filter(c => c.user.includes('AI_SPEECH_HINT'))).toHaveLength(0);

      t.session.requestSpeechHint(t.speakerPid, 'r-self', 'strong');
      await waitFor(() => t.inbox.get(t.speakerPid)!.some(m => m.type === 'speech_hint'));
      const hints = t.inbox.get(t.speakerPid)!.filter(m => m.type === 'speech_hint');
      expect(hints).toHaveLength(1);
      expect(hints[0]).toMatchObject({ type: 'speech_hint', reqId: 'r-self' });
      for (const p of t.pids.filter(p => p !== t.speakerPid)) {
        expect(t.inbox.get(p)!.some(m => m.type === 'speech_hint')).toBe(false);
      }
    } finally {
      t.session.dispose();
    }
  });

  it('LLM 失败时用 fallbackSpeech 兜底仍单发草稿', async () => {
    const t = await setupAtSpeakerTurn(() => { throw new Error('LLM down'); });
    try {
      t.session.requestSpeechHint(t.speakerPid, 'r-fb', null);
      await waitFor(() => t.inbox.get(t.speakerPid)!.some(m => m.type === 'speech_hint'));
      const m = t.inbox.get(t.speakerPid)!.find(x => x.type === 'speech_hint') as Extract<ServerMessage, { type: 'speech_hint' }>;
      expect(m.reqId).toBe('r-fb');
      expect(m.text.length).toBeGreaterThan(0);
    } finally {
      t.session.dispose();
    }
  });

  it('在途相同 tone 合并并采用最新 reqId，不重复调 LLM', async () => {
    let release!: (s: string) => void;
    const gate = new Promise<string>(res => { release = res; });
    const t = await setupAtSpeakerTurn(() => gate);
    try {
      t.session.requestSpeechHint(t.speakerPid, 'r-first', null);
      t.session.requestSpeechHint(t.speakerPid, 'r-second', null);
      await waitFor(() => t.llm.calls.filter(c => c.user.includes('AI_SPEECH_HINT')).length === 1);
      release(JSON.stringify({ speech: '合并后的草稿' }));
      await waitFor(() => t.inbox.get(t.speakerPid)!.some(m => m.type === 'speech_hint'));
      await new Promise(r => setTimeout(r, 50));
      const hints = t.inbox.get(t.speakerPid)!.filter(m => m.type === 'speech_hint');
      expect(hints).toEqual([{ type: 'speech_hint', reqId: 'r-second', text: '合并后的草稿' }]);
      expect(t.llm.calls.filter(c => c.user.includes('AI_SPEECH_HINT'))).toHaveLength(1);
    } finally {
      t.session.dispose();
    }
  });

  it('生成期间玩家已提交发言导致回合变化时丢弃迟到草稿', async () => {
    let release!: (s: string) => void;
    const gate = new Promise<string>(res => { release = res; });
    const t = await setupAtSpeakerTurn(() => gate);
    try {
      t.session.requestSpeechHint(t.speakerPid, 'r-late', null);
      await waitFor(() => t.llm.calls.some(c => c.user.includes('AI_SPEECH_HINT')));
      t.session.submitHumanAction(t.speakerPid, { type: 'speech_submit', text: '我自己已经说完了。' });
      release(JSON.stringify({ speech: '迟到的草稿' }));
      await new Promise(r => setTimeout(r, 100));
      expect(t.inbox.get(t.speakerPid)!.some(m => m.type === 'speech_hint')).toBe(false);
    } finally {
      t.session.dispose();
    }
  });
});
```

注意：上面代码块里 `reachHumanSpeaker` 是多余的草稿辅助函数——**实际写入文件时请删掉 `reachHumanSpeaker` 函数（只保留 `setupAtSpeakerTurn`）**，同时删掉未使用的 `SpeechHintTone` import（若 TS noUnusedLocals 未开也不影响，但保持干净）。

- [ ] **Step 2: 跑测试确认失败**

Run: `npx vitest run server/test/speechHintSession.test.ts`
Expected: FAIL（`session.requestSpeechHint is not a function`）

- [ ] **Step 3: 实现 GameSession.requestSpeechHint 与 wsServer 路由**

1. `server/src/session/gameSession.ts`：
   - 顶部 type import 从 `@wolf/shared` 加入 `SpeechHintTone`（type），值 import 新增一行 `import { computeSpeechHintTurnKey, isSpeechHintPhase } from '@wolf/shared';`（文件第 2 行已有 `import { HEROES, getHeroById } from '@wolf/shared';`，把这两个函数合并进该行即可：`import { HEROES, getHeroById, computeSpeechHintTurnKey, isSpeechHintPhase } from '@wolf/shared';`）。
   - 在私有字段区（`private judgeCooldownMap = ...` 下方）新增：
     ```ts
     private hintInFlight = new Map<string, { latestReqId: string }>();
     private hintLastStartAt = new Map<string, number>();
     ```
   - 在 `startGame` 的 `this.judgeCooldownMap.clear();` 后加：
     `this.hintInFlight.clear(); this.hintLastStartAt.clear();`
   - 在 `restartToLobby` 的 `this.inFlight.clear();` 后加：
     `this.hintInFlight.clear(); this.hintLastStartAt.clear();`
   - 在 `dispose()` 的 `this.inFlight.clear();` 后加：
     `this.hintInFlight.clear(); this.hintLastStartAt.clear();`
   - 在 `askJudge` 方法结束后（`dispose()` 前）新增公开方法：

```ts
  requestSpeechHint(playerId: string, reqId: string, tone: SpeechHintTone | null): void {
    if (this.disposed || !this.engine || this.status !== 'PLAYING') return;
    const seat = this.getSeatForPlayer(playerId);
    if (seat === null) return;
    const view = this.engine.getViewFor(seat);
    if (!isSpeechHintPhase(view.phase) || view.currentSpeakerSeat !== seat || this.isAICtrl(seat)) return;

    const turnKey = computeSpeechHintTurnKey(view);
    const inflightKey = seat + '|' + turnKey + '|' + (tone ?? 'auto');
    const existing = this.hintInFlight.get(inflightKey);
    if (existing) {
      existing.latestReqId = reqId;
      return;
    }
    const cooldownKey = seat + '|' + turnKey;
    const now = Date.now();
    if (now - (this.hintLastStartAt.get(cooldownKey) ?? -1e15) < 3000) return;
    this.hintLastStartAt.set(cooldownKey, now);
    this.hintInFlight.set(inflightKey, { latestReqId: reqId });

    const gen = this.roundId;
    const label = view.phase === 'LAST_WORDS' ? '遗言' : view.phase === 'PK_SPEECH' ? 'PK 拉票发言' : '白天正式发言';
    const heroId = this.engine.getState().seats.find(s => s.seat === seat)?.heroId ?? 1;
    void (async () => {
      try {
        let text = '';
        try {
          const agent = new PlayerAgent(seat, heroId, this.llm);
          text = await agent.speechHint(view, label, tone);
        } catch {
          text = fallbackSpeech(view, this.rng).trim().slice(0, 150);
        }
        if (this.disposed || !this.engine || gen !== this.roundId) return;
        if (this.getSeatForPlayer(playerId) !== seat) return;
        const cur = this.engine.getViewFor(seat);
        if (!isSpeechHintPhase(cur.phase) || computeSpeechHintTurnKey(cur) !== turnKey) return;
        if (cur.currentSpeakerSeat !== seat || this.isAICtrl(seat)) return;
        const finalText = text.trim().slice(0, 150);
        if (!finalText) return;
        const entry = this.hintInFlight.get(inflightKey);
        this.callbacks.sendToPlayer(playerId, { type: 'speech_hint', reqId: entry?.latestReqId ?? reqId, text: finalText });
      } finally {
        this.hintInFlight.delete(inflightKey);
      }
    })();
  }
```

注意：在 `finally` 里删 `inflightKey` 时，如果有同 key 的新请求已在旧请求返回后进入（不可能，因为在删除前 `hintInFlight.get(inflightKey)` 一直存在，新同 key 请求只会合并不会新建），安全。

2. `server/src/net/wsServer.ts`：在 `case 'ask_judge': session.askJudge(pid, msg.question); break;` 后面加：

```ts
      case 'request_speech_hint':
        session.requestSpeechHint(pid, msg.reqId, msg.tone);
        break;
```

- [ ] **Step 4: 跑 GameSession 测试确认通过**

Run: `npx vitest run server/test/speechHintSession.test.ts server/test/gameSession.test.ts`
Expected: PASS

- [ ] **Step 5: 写 wsServer 路由集成测试并跑通**

在 `server/test/wsServer.test.ts` 末尾（文件内的 `describe` 结束前，参照现有测试写法）追加一个 `it`；先读该文件末尾确认 `viWait` 函数名与 `describe` 闭合位置。测试内容：

```ts
  it('request_speech_hint 经 WebSocket 路由只回给请求者本人', async () => {
    const llm = new FakeLLMClient(req => {
      if (!req.json) return '法官提示';
      if (req.user.includes('AI_SPEECH_HINT')) return JSON.stringify({ speech: '这条走 ws 回来啦' });
      if (req.user.includes('AI_SPEECH')) return JSON.stringify({ speech: 'AI 先过一轮', innerThought: 'x' });
      if (req.user.includes('AI_WOLF_NIGHT')) return JSON.stringify({ chat: '刀吧', targetSeat: 2, innerThought: 'x' });
      if (req.user.includes('AI_WITCH_NIGHT')) return JSON.stringify({ useAntidote: false, poisonTarget: null, innerThought: 'x' });
      if (req.user.includes('AI_HUNTER_SHOOT')) return JSON.stringify({ targetSeat: null, innerThought: 'x' });
      if (req.user.includes('AI_SEER_NIGHT')) return JSON.stringify({ targetSeat: 2, innerThought: 'x' });
      return '{}';
    });
    const server = new WsServer({ port: 0, llm, timers: { nightMs: 60000, speechMs: 60000, voteMs: 60000, freeTalkMs: 60000 }, turnDelayMs: 0, streamDelayMs: 0 });
    const port = await server.start();
    const c1 = connectClient(port);
    let stopped = false;
    try {
      await c1.ready;
      // 每收到自己的 view 自动推进夜间/投票，轮到本人正式发言则停住
      const drive = setInterval(() => {
        if (stopped) return;
        const vs = c1.messages.filter(m => m.type === 'view') as Extract<ServerMessage, { type: 'view' }>[];
        const v = vs[vs.length - 1]?.view;
        if (!v) return;
        const others = v.seats.filter(s => s.alive && s.seat !== v.seatId).map(s => s.seat);
        if (v.phase === 'NIGHT_WOLF' && v.me.role === 'wolf' && v.me.alive && !Object.prototype.hasOwnProperty.call(v.me.wolfVotes || {}, v.seatId)) {
          const pool = others.filter(x => !(v.me.wolfMates || []).includes(x));
          if (pool.length) c1.send({ type: 'action', action: { type: 'wolf_kill', targetSeat: pool[0] } });
        } else if (v.phase === 'NIGHT_SEER' && v.me.role === 'seer' && v.me.alive) {
          c1.send({ type: 'action', action: { type: 'seer_check', targetSeat: others[0] } });
        } else if (v.phase === 'NIGHT_WITCH' && v.me.role === 'witch' && v.me.alive) {
          c1.send({ type: 'action', action: { type: 'witch_action', useAntidote: false, poisonTarget: null } });
        } else if (v.phase === 'HUNTER_SHOOT' && v.me.canShoot) {
          c1.send({ type: 'action', action: { type: 'hunter_shoot', targetSeat: null } });
        } else if (v.phase === 'VOTING' && v.me.alive && !v.me.myVoteSubmitted && (!v.pkCandidates.length || !v.pkCandidates.includes(v.seatId))) {
          c1.send({ type: 'action', action: { type: 'vote', targetSeat: null } });
        }
      }, 80);

      c1.send({ type: 'create_room', boardSize: 6 });
      await viWait(() => c1.messages.some(m => m.type === 'joined'));
      c1.send({ type: 'start_game' });
      await viWait(() => {
        const vs = c1.messages.filter(m => m.type === 'view') as Extract<ServerMessage, { type: 'view' }>[];
        const v = vs[vs.length - 1]?.view;
        return Boolean(v && (v.phase === 'DAY_SPEECH' || v.phase === 'PK_SPEECH' || v.phase === 'LAST_WORDS') && v.currentSpeakerSeat === v.seatId);
      }, 15000);
      stopped = true;
      clearInterval(drive);
      await new Promise(r => setTimeout(r, 100));

      c1.send({ type: 'request_speech_hint', reqId: 'ws-r1', tone: null });
      await viWait(() => c1.messages.some(m => m.type === 'speech_hint' && m.reqId === 'ws-r1'), 10000);
      const hint = c1.messages.find(m => m.type === 'speech_hint') as Extract<ServerMessage, { type: 'speech_hint' }>;
      expect(hint.text).toBe('这条走 ws 回来啦');
    } finally {
      stopped = true;
      clearInterval(drive);
      c1.ws.close();
      await server.close();
    }
  });
```

Run: `npx vitest run server/test/wsServer.test.ts`
Expected: PASS

- [ ] **Step 6: 类型检查 server 并 Commit**

Run: `npx tsc --noEmit -p server/tsconfig.json`
Expected: 无错误退出（exit 0）

```bash
git add server/src/session/gameSession.ts server/src/net/wsServer.ts server/test/speechHintSession.test.ts server/test/wsServer.test.ts
git commit -m "feat(server): GameSession 参考发言生成与 ws 定向路由"
```

---

### Task 4: 前端 store 存储 speechHint

**Files:**
- Modify: `web/src/state/store.ts`
- Test: `web/test/store.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `computeSpeechHintTurnKey`、`isHumanSpeechHintTurn`（从 `@wolf/shared` 导入）。
- Produces: `ClientGameState.speechHint: { reqId: string; turnKey: string; text: string } | null`（初始为 `null`）。`reduceServerMessage` 负责写入和按 turnKey 清理；请求生命周期（当前最新 reqId、loading、超时）由 Task 5 的组件本地 state 管理，组件通过 `state.speechHint.reqId` 匹配自己的请求。

- [ ] **Step 1: 写失败的测试**

在 `web/test/store.test.ts` 末尾追加（文件已有 `fakeView` 辅助函数可直接复用）：

```ts

describe('speechHint reducer 处理', () => {
  it('在本人发言回合收到 speech_hint 时写入并附带当前 turnKey', () => {
    let s = { ...initialClientState, view: fakeView(3) };
    s = reduceServerMessage(s, { type: 'speech_hint', reqId: 'r1', text: '参考内容' });
    expect(s.speechHint).toEqual({ reqId: 'r1', turnKey: 'DAY_SPEECH:1:1000:3', text: '参考内容' });
  });

  it('非本人发言回合收到 speech_hint 时忽略', () => {
    let s = { ...initialClientState, view: fakeView(3) };
    s = reduceServerMessage(s, { type: 'view', view: { ...fakeView(3), currentSpeakerSeat: 4 } });
    s = reduceServerMessage(s, { type: 'speech_hint', reqId: 'r1', text: '迟到内容' });
    expect(s.speechHint).toBeNull();
  });

  it('view 回合变化（发言人/阶段/deadline 改变）时清空旧 speechHint', () => {
    let s = { ...initialClientState, view: fakeView(3) };
    s = reduceServerMessage(s, { type: 'speech_hint', reqId: 'r1', text: '参考内容' });
    s = reduceServerMessage(s, { type: 'view', view: { ...fakeView(3), currentSpeakerSeat: 4 } });
    expect(s.speechHint).toBeNull();
  });

  it('view 同回合普通事件更新不清空 speechHint', () => {
    let s = { ...initialClientState, view: fakeView(3) };
    s = reduceServerMessage(s, { type: 'speech_hint', reqId: 'r1', text: '参考内容' });
    s = reduceServerMessage(s, { type: 'view', view: { ...fakeView(3) } });
    expect(s.speechHint?.text).toBe('参考内容');
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npx vitest run web/test/store.test.ts`
Expected: FAIL（`s.speechHint` 为 undefined）

- [ ] **Step 3: 实现 store 修改**

在 `web/src/state/store.ts`：
1. 顶部第 1 行 import 拆成 value + type 两行（保留原有 type import 不变，新增一行值导入）：
   `import { computeSpeechHintTurnKey, isHumanSpeechHintTurn } from '@wolf/shared';`
2. `ClientGameState` 接口在 `lastJudgeText: string;` 下方加字段：
   `speechHint: { reqId: string; turnKey: string; text: string } | null;`
3. `initialClientState` 在 `lastJudgeText: '',` 下方加：
   `speechHint: null,`
4. `applyLocalReset` 已返回 `{ ...initialClientState, connected: state.connected }`，会自动带上 `speechHint: null`，无需改。
5. `room_state` 分支：`backToLobby` 时清空 `speechHint: backToLobby ? null : state.speechHint,`（加在 `view: backToLobby ? null : state.view,` 下方）。
6. `view` 分支：在返回对象前计算：
   `const speechHint = state.speechHint && computeSpeechHintTurnKey(state.view ?? msg.view) === computeSpeechHintTurnKey(msg.view) && state.speechHint.turnKey === computeSpeechHintTurnKey(msg.view) ? state.speechHint : null;`
   （更简洁且正确的写法：直接比对 `state.speechHint && state.speechHint.turnKey === computeSpeechHintTurnKey(msg.view) && isHumanSpeechHintTurn(msg.view)` ——**采用这行简洁版**：`const speechHint = state.speechHint && state.speechHint.turnKey === computeSpeechHintTurnKey(msg.view) && isHumanSpeechHintTurn(msg.view) ? state.speechHint : null;`，放进返回对象 `view: msg.view,` 下方。）
7. `switch (msg.type)` 中新增一个 case（放在 `case 'game_over':` 之前即可）：

```ts
    case 'speech_hint': {
      if (!state.view || !isHumanSpeechHintTurn(state.view)) return state;
      if (!msg.text.trim()) return state;
      return {
        ...state,
        speechHint: { reqId: msg.reqId, turnKey: computeSpeechHintTurnKey(state.view), text: msg.text },
      };
    }
```

- [ ] **Step 4: 跑测试确认通过**

Run: `npx vitest run web/test/store.test.ts web/test/wsUrl.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add web/src/state/store.ts web/test/store.test.ts
git commit -m "feat(web): store 支持按回合缓存 AI 参考发言"
```

---

### Task 5: 前端 GameScreen 交互与 ghost 样式接线

**Files:**
- Modify: `web/src/components/GameScreen.tsx`
- Modify: `web/src/App.tsx`
- Modify: `web/src/styles.css`

**Interfaces:**
- Consumes: Task 1 的 `SpeechHintTone`、`computeSpeechHintTurnKey`、`isHumanSpeechHintTurn`、`shouldAcceptHintTab`（从 `@wolf/shared` 导入）；Task 4 的 `state.speechHint`。
- Produces: `GameScreenProps` 新增必填回调 `onRequestSpeechHint: (reqId: string, tone: SpeechHintTone | null) => void`（唯一调用方 `App.tsx` 同步传入）。

- [ ] **Step 1: 修改 `GameScreen.tsx` 类型、import、props 与状态**

1. 修改第 1-3 行 import：

```ts
import { useEffect, useRef, useState, type CSSProperties, type UIEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { getHeroById, computeSpeechHintTurnKey, isHumanSpeechHintTurn, shouldAcceptHintTab } from '@wolf/shared';
import type { PlayerAction, PlayerView, SpeechHintTone } from '@wolf/shared';
```

2. 在 `GameScreenProps` 中 `onAskJudge: (question: string) => void;` 下方加：
   `onRequestSpeechHint: (reqId: string, tone: SpeechHintTone | null) => void;`
3. 函数参数解构改为：
   `export function GameScreen({ state, onAction, onChat, onAskJudge, onRequestSpeechHint, onRestart, onLeave }: GameScreenProps) {`
4. 在 `const [speechText, setSpeechText] = useState('');` 下方加本地参考状态：

```ts
  const [hintReq, setHintReq] = useState<{ reqId: string; turnKey: string; timedOut: boolean } | null>(null);
  const autoHintTurnRef = useRef<string | null>(null);
  const ghostRef = useRef<HTMLDivElement | null>(null);
  const speechAreaRef = useRef<HTMLTextAreaElement | null>(null);
```

5. 在现有 `useEffect(() => { setSelectedSeat(null); setSpeechText(''); }, [phase, day]);` 后面新增派生与 effect：

```ts
  const hintTurnActive = isHumanSpeechHintTurn(view ?? null);
  const hintTurnKey = view ? computeSpeechHintTurnKey(view) : '';
  const activeHintText =
    hintTurnActive &&
    hintReq &&
    hintReq.turnKey === hintTurnKey &&
    state.speechHint &&
    state.speechHint.turnKey === hintTurnKey &&
    state.speechHint.reqId === hintReq.reqId
      ? state.speechHint.text
      : '';
  const hintLoading = Boolean(hintReq && hintReq.turnKey === hintTurnKey && !hintReq.timedOut && !activeHintText);

  // 轮到本人发言时自动请求一次参考草稿
  useEffect(() => {
    if (!hintTurnActive || !hintTurnKey) return;
    if (autoHintTurnRef.current === hintTurnKey) return;
    autoHintTurnRef.current = hintTurnKey;
    const reqId = 'h_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
    setHintReq({ reqId, turnKey: hintTurnKey, timedOut: false });
    onRequestSpeechHint(reqId, null);
  }, [hintTurnActive, hintTurnKey, onRequestSpeechHint]);

  // 15 秒无响应结束 loading（超时后可手动换一条重试）
  useEffect(() => {
    if (!hintReq || hintReq.timedOut) return;
    const reqId = hintReq.reqId;
    const timer = setTimeout(() => {
      setHintReq(cur => (cur && cur.reqId === reqId ? { ...cur, timedOut: true } : cur));
    }, 15000);
    return () => clearTimeout(timer);
  }, [hintReq]);

  function makeHintReqId(): string {
    return 'h_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  }

  function triggerSpeechHint(tone: SpeechHintTone | null) {
    if (!hintTurnActive || !hintTurnKey) return;
    const reqId = makeHintReqId();
    setHintReq({ reqId, turnKey: hintTurnKey, timedOut: false });
    onRequestSpeechHint(reqId, tone);
  }

  function handleSpeechKeyDown(e: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (!activeHintText) return;
    if (!shouldAcceptHintTab({
      key: e.key,
      shiftKey: e.shiftKey,
      isComposing: e.nativeEvent.isComposing,
      keyCode: e.keyCode,
      speechText,
      hasHint: true,
    })) return;
    e.preventDefault();
    setSpeechText(activeHintText);
  }
```

注意：React 的 `KeyboardEvent` 类型在 `react` 包里导出为 `KeyboardEvent`，这里别名成 `ReactKeyboardEvent` 避免与 DOM 原生 `KeyboardEvent` 混淆。

- [ ] **Step 2: 替换正式发言 textarea 区块与按钮**

在 `GameScreen.tsx` 中找到（约 390-411 行）这段结构：

```tsx
                {view.currentSpeakerSeat === view.seatId && (
                  <>
                    <textarea
                      className="textarea-input"
                      maxLength={500}
                      placeholder={
                        view.phase === 'LAST_WORDS' ? '写下你的遗言……' :
                        view.phase === 'PK_SPEECH' ? '上台 PK，说服大家别投你……' : '发表你的正式观点（可跳身份、报验人、盘逻辑）……'
                      }
                      value={speechText}
                      onChange={e => setSpeechText(e.target.value)}
                    />
                    <div className="action-row">
```

把 `<textarea ... />` 替换为下面的包裹结构（在 `<textarea>` 后面、`<div className="action-row">` 前面插入 `.speech-hint-bar`）：

```tsx
                    <div className="speech-input-wrap">
                      {!speechText && (activeHintText || hintLoading) && (
                        <div className="speech-ghost" aria-hidden="true" ref={ghostRef}>{activeHintText || 'AI 参考起草中…'}</div>
                      )}
                      <textarea
                        ref={speechAreaRef}
                        className="textarea-input"
                        maxLength={500}
                        placeholder={
                          (!speechText && (activeHintText || hintLoading)) ? '' :
                          view.phase === 'LAST_WORDS' ? '写下你的遗言……' :
                          view.phase === 'PK_SPEECH' ? '上台 PK，说服大家别投你……' : '发表你的正式观点（可跳身份、报验人、盘逻辑）……'
                        }
                        value={speechText}
                        onChange={e => setSpeechText(e.target.value)}
                        onKeyDown={handleSpeechKeyDown}
                        onScroll={e => {
                          if (ghostRef.current) ghostRef.current.scrollTop = e.currentTarget.scrollTop;
                        }}
                      />
                    </div>
                    {(activeHintText || hintLoading || (state.speechHint && hintTurnKey && state.speechHint.turnKey !== hintTurnKey)) && (
                      <div className="speech-hint-bar">
                        {hintLoading && <span className="seat-sub">AI 参考起草中…</span>}
                        {!hintLoading && activeHintText && !speechText && <span className="seat-sub">按 Tab 填入参考</span>}
                        {!hintLoading && activeHintText && speechText && (
                          <button type="button" className="btn btn-sm" onClick={() => setSpeechText(activeHintText)}>用 AI 参考替换输入框</button>
                        )}
                        <button type="button" className="btn btn-sm" disabled={hintLoading} onClick={() => triggerSpeechHint(null)}>换一条</button>
                        {(view.me.role === 'wolf'
                          ? ([['hantiao', '悍跳'], ['biaoshui', '表水']] as [SpeechHintTone, string][])
                          : ([['strong', '强硬找狼'], ['lowkey', '低调观察']] as [SpeechHintTone, string][])
                        ).map(([tone, label]) => (
                          <button key={tone} type="button" className="btn btn-sm" disabled={hintLoading} onClick={() => triggerSpeechHint(tone)}>{label}</button>
                        ))}
                      </div>
                    )}
```

修正上面那段条件渲染：里面 `state.speechHint.turnKey !== hintTurnKey` 分支没有意义，直接简化为只在有草稿/在加载/超时过显示操作条——**将上面外层的 `{(activeHintText || ...) && (` 条件替换为 `{(activeHintText || hintReq?.turnKey === hintTurnKey) && (`**，其余内容保持不变（这样超时未收到结果时 `hintReq` 存在，也能点「换一条」重试）。

另外把 `submitSpeech()` 函数体里 `setSpeechText('');` 后面加一行 `setHintReq(null);`（防止提交后同 phase 短暂残留 loading 状态）。

- [ ] **Step 3: 修改 `App.tsx` 传参**

在 `web/src/App.tsx` 的 `<GameScreen` 属性中 `onAskJudge={question => send({ type: 'ask_judge', question })}` 下一行加：

```tsx
          onRequestSpeechHint={(reqId, tone) => send({ type: 'request_speech_hint', reqId, tone })}
```

- [ ] **Step 4: 在 `web/src/styles.css` 末尾追加样式**

```css

/* AI 参考发言 ghost 提示 */
.speech-input-wrap { position: relative; width: 100%; }
.speech-input-wrap .textarea-input { display: block; line-height: 1.5; }
.speech-ghost {
  position: absolute; inset: 0; z-index: 1; pointer-events: none;
  padding: 10px 12px; border: 1px solid transparent; font-size: 15px; line-height: 1.5;
  white-space: pre-wrap; overflow-wrap: break-word; overflow: hidden;
  color: rgba(185, 167, 138, 0.62);
}
.theme-day .speech-ghost { color: rgba(122, 99, 68, 0.62); }
.speech-hint-bar { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin: 6px 0 2px; font-size: 12px; }
```

（`.speech-ghost` 的 `padding`、`font-size`、`line-height` 与 `.text-input, .textarea-input` 的 `padding: 10px 12px; font-size: 15px` 一致，因此文字起点逐像素对齐。）

- [ ] **Step 5: 构建与类型检查验证**

Run: `npm run build:web`
Expected: `tsc --noEmit && vite build` 全部成功（exit 0）。

Run: `npm test`
Expected: 全仓库测试 PASS（含 Task 1-4 所有新测试）。

- [ ] **Step 6: Commit**

```bash
git add web/src/components/GameScreen.tsx web/src/App.tsx web/src/styles.css
git commit -m "feat(web): 真人发言输入框 AI 灰字参考与 Tab 填入交互"
```

---

### Task 6: 全分支回归验证

**Files:** 不新增代码改动（若发现回归 bug，先修复并补测试再 commit）。

**Interfaces:**
- Consumes: Task 1-5 全部成果。
- Produces: 可在 `feat/speech-hint` 上交付合并的绿色基线。

- [ ] **Step 1: 类型检查 server 与 shared**

Run: `npx tsc --noEmit -p server/tsconfig.json`
Expected: exit 0

- [ ] **Step 2: 跑全量测试**

Run: `npm test`
Expected: 所有测试文件 PASS（含既有 engine/session/pacing/wsServer 测试，没有回归）

- [ ] **Step 3: 前端生产构建**

Run: `npm run build:web`
Expected: 构建成功

- [ ] **Step 4: 人工/冒烟自测清单（由主会话在终审后执行）**

- 启动服务端与前端（或跑仓库现有冒烟脚本前先看 `scripts/smoke-ui.ts` 是否依赖真实 API Key），用真实浏览器验证：
  1. 轮到自己发言时先出现「AI 参考起草中…」，随后浅灰参考文字出现在输入框位置；
  2. 空输入框按 Tab 填入正文，正文变黑/主题正色且可继续编辑；
  3. 中文输入法候选中按 Tab 不被拦截；非空输入框按 Tab 正常切换焦点；
  4. 点「换一条」「悍跳/表水」或「强硬找狼/低调观察」能刷新参考且不改动已输入正文。

---

## 收尾说明（合并阶段遵循项目既定协作偏好）

- 全分支终审通过后：本地合并 `feat/speech-hint` 回 `master`（fast-forward 或 merge commit 均可，不 push 远端，除非用户明确要求）。
- 在 `master` 上重新跑 `npm test` 和 `npm run build:web` 确认通过后，删除本地特性分支 `feat/speech-hint`（用 `git branch -d`，禁止 `rm -rf` 与强制删除未确认改动）。
