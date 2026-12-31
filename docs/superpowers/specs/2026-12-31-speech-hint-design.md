## AI 真人参考发言（灰字提示 + Tab 填入）设计文档

日期：2026-12-31
分支：`feat/speech-hint`
状态：已与需求方确认方案

### 1. 目标与范围

真人玩家打字发言耗时，打断游戏节奏。轮到真人进行单独正式发言时，由 AI 基于该真人**本人视角**生成一段第一人称参考发言，以浅灰幽灵文字形式提示在输入框内，玩家可一键（Tab）填入后修改或直接发送，也可忽略它自己打字。

**范围内（In Scope）**
- 阶段：仅 `DAY_SPEECH`、`PK_SPEECH`、`LAST_WORDS`，且 `view.currentSpeakerSeat === view.seatId`（确实轮到该真人本人发言，AI 托管的座位不触发）。
- 呈现：输入框内浅灰幽灵文字（不写入 `speechText` 正文）+ 下方轻量操作条：`Tab 填入`、`换一条`、倾向标签（狼人：「悍跳」「表水」；非狼人：「强硬找狼」「低调观察」）。
- 调整：点击倾向标签或「换一条」会重新请求生成，新草稿覆盖旧参考（不碰 `speechText`）。

**范围外（YAGNI，本期不做）**
- 自由公聊（`FREE_TALK`）插话、夜间狼队私聊（`wolf_chat`）、投票/夜间行动推荐。
- 提前预取（在当前回合开始前预生成下一发言人的草稿）。避免漏掉上一位刚发表的正式发言导致逻辑过时。
- 一次生成多条候选并行切换、流式输出参考草稿（草稿是一次性原子替换的参考物，一次性返回更简单）。

### 2. 方案选型

采用**方案 A：仿照 `ask_judge` 的定向请求-响应链路**。

- 不复用广播事件流或 `PlayerView` 快照：草稿属于一次性、仅请求者可见的辅助信息，放进 view 会被高频快照覆盖或产生同步歧义，也不应出现在公共 feed / 流式消息里。
- 权限天然隔离：服务端用 `engine.getViewFor(请求者座位)` 构造 LLM 上下文，只包含该真人的底牌与私有技能信息（狼队友、验人结果、药等）与公开事件，绝不泄露其他玩家私有信息；草稿只通过 `callbacks.sendToPlayer(playerId, ...)` 单发给请求者本人。
- 否决纯前端直连 LLM：避免 API Key 暴露到浏览器。

### 3. 通信协议（`shared/src/protocol.ts`）

新增倾向枚举（Zod 与 TS 类型共用）：

```ts
export type SpeechHintTone = 'hantiao' | 'biaoshui' | 'strong' | 'lowkey';
// z.enum(['hantiao', 'biaoshui', 'strong', 'lowkey'])
```

`ClientMessage` 新增成员（同步加入 `clientMessageSchema`）：
```ts
| { type: 'request_speech_hint'; reqId: string; tone: SpeechHintTone | null }
// schema: { type: z.literal('request_speech_hint'), reqId: z.string().min(1).max(64), tone: speechHintToneSchema.nullable() }
```

`ServerMessage` 新增成员：
```ts
| { type: 'speech_hint'; reqId: string; text: string }
```
注意：`ServerMessage` 当前只有 TS 类型无统一 zod schema，本次沿用现状只加类型。服务端单发前保证 `text` 为非空且已截断到 ≤150 字。

### 4. AI 生成接口（`server/src/ai/playerAgent.ts`）

在 `PlayerAgent` 新增方法（不改动现有 `speech()` 行为）：

```ts
async speechHint(view: PlayerView, occasionLabel: string, tone: SpeechHintTone | null): Promise<string>
```

- **不复用座位 `getAgent(seat)` 的实例状态**：会话为请求单独构造临时 `new PlayerAgent(seat, s.heroId, this.llm)`（或静态/独立函数），避免把草稿生成写进该座位的 `memoryNotes` 或 `diary`。
- **不调用 `pushThought()`**：真人的参考草稿绝不能作为 `innerThought` 混入结算复盘日记（`GameOverSummaryData.diaries`）。schema 只要求 `{ speech: string }`（`min(1).max(200)`），不产出 `innerThought`。
- **system 提示**：不套 `personaPrompt` 的强人设，改为通用「你在帮一位狼人杀真人玩家起草第一人称发言草稿」的中立说明，减少草稿带有浓重 AI 角色腔的问题。上下文块仍使用 `view`（座位表、`view.me` 私有信息、最近公开事件 `formatRecentEvents(view.publicEvents, view.seats, 18)`、当前阶段与平票候选）。若复用 `contextBlock` 私有方法，临时实例的 `memoryNotes` 天然为空。
- **task 提示要点**（marker 用 `AI_SPEECH_HINT`）：
  - 场合标签：`白天正式发言` / `PK 拉票发言` / `遗言`。
  - 现代真人大白话、手机打字口吻、直接说正事、不要称呼客套与古文腔；控制在 60~150 字、精简有信息量；`LAST_WORDS` 可适当交代身份与指认。
  - 结合 `view.me.role` 与已有公开信息，不编造不存在的验人结果；非狼牌绝不默认悍跳预言家（除非用户选了对应倾向或局势自然需要）。
  - 狼牌时除非选择了 `biaoshui`（表水藏身份）等明确避战倾向，绝不无故自爆或暴露狼队友真实座位号。
  - `tone` 映射指令：
    - `hantiao`：悍跳路线，优先尝试跳预言家或穿神职衣服带队（结合自身底牌合理包装）。
    - `biaoshui`：表水藏身份路线，低调解释自己的行为、打好关系，不主动跳身份不强行带队。
    - `strong`：强硬找狼路线，明确给出怀疑对象与逻辑质疑、表明站边态度。
    - `lowkey`：低调观察路线，简短表态、不轻易站死边、少得罪人。
    - `null`：根据当前局势与底牌自由选择最自然的一种策略。
  - JSON 格式 `{"speech":"..."}`，经 `completeJson(..., schema, 2)` 校验，结果 `trim().slice(0, 150)`，为空则抛错走兜底。

### 5. 会话与 WebSocket 服务端

**`server/src/net/wsServer.ts`**
- 在客户端消息 switch 中增加 `case 'request_speech_hint'` → `session.requestSpeechHint(pid, msg.reqId, msg.tone)`。

**`server/src/session/gameSession.ts`**
新增公开方法 `requestSpeechHint(playerId: string, reqId: string, tone: SpeechHintTone | null): void`：

1. **前置校验（同步，不满足直接静默忽略，不回 error 打扰玩家）**
   - 未销毁、引擎存在、房间处于对局中。
   - 通过 `playerId` 找到座位 `seat`；座位存在、存活或处于 `LAST_WORDS` 允许的状态（由 `view.currentSpeakerSeat === seat` 兜底判断）。
   - `phase` 属于 `DAY_SPEECH | PK_SPEECH | LAST_WORDS`。
   - `eng.getViewFor(seat)` 满足 `view.currentSpeakerSeat === seat`，且 `!this.isAICtrl(seat)`（不是 AI 托管座位）。
2. **限流与并发去重**
   - 记录每座位在途请求 key：`${day}:${phase}:${deadlineTs}:${currentSpeakerSeat}`（turnKey）。若该 turnKey 已有在途请求且 `tone` 相同，直接忽略重复自动请求（前端重连/重渲染重发不会翻倍调用 LLM）。
   - 手动「换一条」或切换倾向（不同 `tone` 或带 `refresh: true`？——**简化为后端按 `reqId` 区分：同 turnKey 同 tone 且非新 reqId 忽略**过于复杂，采用简单规则：对每座位记录最近一次请求完成/发起时间戳，手动触发冷却 3 秒；但首次自动请求不受冷却限制）。**最终规则（明确无歧义）**：
     - 自动请求（前端每 turnKey 只自动发一次）与手动请求共用同一路由 `requestSpeechHint`。
     - 每座位维护 `hintInflight: Set<string>`（key 为 `turnKey|tone ?? 'auto'`），同 key 在途则忽略。
     - 每座位维护 `lastHintReqAt: number`，距上次请求发起不足 3000ms 时忽略（新回合 `turnKey` 变化时跳过此冷却，保证轮到真人立即可自动生成）。
3. **异步生成与过期丢弃**
   - 快照当前 `turnKey`、`gen`（代次计数，断局/重开自增的现有机制）与 `deadline`。
   - 构造临时 `PlayerAgent` 调 `speechHint(viewSnapshot, label, tone)`；`catch` 时用现有 `fallbackSpeech(viewSnapshot, this.rng)` 兜底，`fallbackSpeech` 结果同样截断到 150 字以内。
   - 返回时再次校验：会话未销毁、`gen` 未变、当前 `phase/deadlineTs/currentSpeakerSeat` 与快照一致、该座位仍是人类控制（未掉线被 AI 接管——若已变 `isAICtrl` 则丢弃）。
   - 全部通过后 `this.callbacks.sendToPlayer(playerId, { type: 'speech_hint', reqId, text })`。不回传草稿失败错误事件，前端靠本地超时提示。

**断线托管注意**：真人的托管判定走现有 `isAICtrl(seat)`；若请求发出后玩家掉线转 AI 托管，丢弃草稿即可。

### 6. 前端状态与交互（`web/src/`）

**`useWolfSocket.ts` / `App.tsx` / `GameScreen.tsx` 接线**
- 在 socket hook 中暴露 `sendRaw(msg: ClientMessage)` 或专用 `requestSpeechHint(reqId: string, tone: SpeechHintTone | null)` 方法，并在消息分发处把 `type === 'speech_hint'` 的消息通过回调（或 store 字段 `speechHint: { reqId: string; text: string; turnKey: string } | null`）交给 UI。推荐放进 `state/store.ts`：
  - state 增加 `speechHint: { reqId: string; turnKey: string; text: string } | null`、`speechHintLoading: boolean`（loading 也可由组件本地维护，放 store 更简单）。
  - 收到 `view` 消息时，若 `turnKey(view)` 与当前 `speechHint.turnKey` 不同，自动清空 `speechHint`（防止上回合草稿残留）。
  - 收到 `speech_hint` 消息时，仅当组件层传入的当前 `turnKey` 匹配才写入——由于 store reducer 不一定持有最新 view，可在 store 内用当前缓存的 `view`（检查 store 是否已存 view；若已存则直接比对 `turnKey(state.view)`，匹配才写入并置 loading=false）。

**自动触发（组件 effect）**
- 在 `GameScreen.tsx` 中计算 `turnKey = view ? view.phase + ':' + view.day + ':' + view.deadlineTs + ':' + view.currentSpeakerSeat : ''`。
- 用 `useRef<string>` 记录本组件已自动请求过的 turnKey：当满足阶段条件、`view.currentSpeakerSeat === view.seatId`、且未请求过该 turnKey 时，生成 `reqId = crypto.randomUUID ? crypto.randomUUID() : ...`（项目内简单唯一串即可），发送 `{ type: 'request_speech_hint', reqId, tone: null }` 并标记该 turnKey 已自动请求。
- 切换发言座位或重连后同一 turnKey 不会重复自动请求（`reqId` 最新值存 ref/state，收到的 `speech_hint.reqId` 必须等于最近一次请求的 reqId 才采用，避免「换一条」在途时旧响应后到覆盖新草稿——这是必须处理的竞态）。

**展示与键盘行为**
- 在现有 `<textarea className="textarea-input">` 外包一层相对定位容器：
  - 镜像 ghost 层（`aria-hidden="true"`，与 textarea 完全相同的字体、字号、行高、padding、border、宽度、`white-space: pre-wrap; word-break: break-word`），当 `speechText` 为空且当前 turnKey 的参考已到达时，显示参考全文（浅灰色，如 `opacity: 0.42` 或主题变量灰，保证昼夜主题可读）。textarea 本身背景设为透明（仅在有 ghost 文本时），`onScroll` 同步镜像层 `scrollTop`。
  - 当输入框为空且正在加载时，ghost 层位置显示浅灰「AI 参考起草中…」（若 `speechText` 非空则不覆盖 placeholder，loading 提示显示在下方操作条里）。
- 下方小操作条（仅 `speechText` 为空或有参考时展示全部按钮；有参考时高亮可用）：
  - 参考就绪时：显示倾向按钮（狼人：「悍跳」「表水」；非狼：「强硬」「低调」，点击即以对应 `tone` 发新请求并更新 `reqId`）和「换一条」（以 `tone: null` 重新请求）。加载期间这些按钮禁用防连点（冷却与按钮禁用双保险）。草稿就绪但用户已开始打字时，仍保留「Tab 追加/替换」不喧宾夺主——**明确规则：此时操作条只保留「填入参考」（点击后填入正文）按钮，不响应 Tab 全局键**。
- **Tab 键规则（`onKeyDown`）**：
  1. 仅处理 `e.key === 'Tab' && !e.shiftKey`。
  2. 若 `e.nativeEvent.isComposing` 或 `e.keyCode === 229`（中文输入法候选/组词中），**直接 return 不拦截**。
  3. 仅当 `speechText === ''` 且当前 turnKey 有可用参考草稿时：`e.preventDefault()`，`setSpeechText(hintText)`（填入正文，光标移到末尾由 React 默认或手动 `setSelectionRange` 处理），清空参考展示（已变成正文），用户可直接编辑或点发送。
  4. 其他情况一律不调用 `preventDefault()`（Tab 正常切换焦点）。
- 点击「发表正式发言 / PK / 遗言」提交后，清空本地参考 state（现有 `setSpeechText('')` 同时清理参考 ref 与 reqId）。

### 7. 错误与边界处理汇总

| 场景 | 行为 |
|---|---|
| LLM 超时/报错/schema 校验失败 | 服务端用 `fallbackSpeech` 兜底后仍单发 `speech_hint`；若兜底也为空则不发，前端 loading 约 15 秒超时自动消失并允许手动重试 |
| LLM 返回时回合已推进/已投票进入下一阶段 | 服务端校验 `phase/deadlineTs/currentSpeakerSeat` 不一致直接丢弃；前端也校验 `turnKey` 匹配 |
| 多真人同房，A 在发言 | 只有轮到发言的那个真人的客户端满足条件并请求；服务端也只给请求座位单发，其他玩家无感知 |
| AI 托管座位 | `isAICtrl(seat)` 为 true 时服务端拒绝生成 |
| 断线重连 | 若重连后仍处于自己的发言回合，组件重新挂载后会重新触发一次自动请求（旧在途响应的 reqId 若不匹配新请求会被前端忽略；后端同 turnKey 同 tone 在途去重可能直接忽略重连后的重复请求，导致前端多等一个旧请求周期——**修正：后端在途去重忽略重复请求时，若收到了不同 reqId，记录该玩家最新 reqId，在途完成后回给最新 reqId**，保证重连后能收到结果） |

**上面修正项的落地简化**：后端为每座位记录 `latestReqIdByTurn: Map<turnKey, string>`。同 turnKey 同 tone 在途时收到新 reqId：更新该 key 对应的 `reqId`（最新者胜）；请求完成时把结果发给当前记录的 `playerId`（校验该 playerId 仍占用该座位）并使用最新 `reqId`。若不同 tone 的新请求到来，允许并行发起（手动换一条/换倾向），前端只采用最后发出的 `reqId` 对应的响应，旧响应自然被前端忽略，无需后端复杂取消。

### 8. 测试计划

1. **协议测试**（`shared/test/protocol.test.ts`）：合法 `request_speech_hint`（含 `tone: null` 与四种枚举）通过 schema；非法 `tone`、空 `reqId`、超长 `reqId` 被拒绝。
2. **`PlayerAgent.speechHint` 单测**：mock LLM 返回固定 JSON，断言返回截断到 150 字的文本、不写入 diary（`getDiary()` 长度不变）、prompt 中包含对应 tone 指令且不包含强 persona 古文要求；非法/空 JSON 走抛错。
3. **`GameSession` 单测**（`server/test/gameSession.test.ts` 或新增测试文件）：
   - 非发言阶段 / 非当前发言人请求被忽略，不调用 LLM 也不回消息。
   - AI 托管座位请求被拒绝。
   - 轮到真人发言时请求：`sendToPlayer` 仅对该 `playerId` 发送一次 `speech_hint`，其他玩家收不到；内容来自本人视角。
   - LLM reject 时回退 `fallbackSpeech` 仍单发成功。
   - LLM 未完成时推进阶段或结束对局，延迟 resolve 后**不发送**草稿。
   - 同 turnKey 同 tone 在途时换 reqId 重发：只调一次 LLM，但响应使用最新 reqId。
4. **前端测试**（Vitest，组件逻辑抽成纯函数便于测）：
   - 抽纯函数 `shouldAcceptHintTab({ key, shiftKey, isComposing, speechText, hasHint })`：空框非组词返回 true；非空框、Shift+Tab、isComposing、无草稿均返回 false。
   - store reducer 测试：`speech_hint` 消息仅在 `turnKey` 与当前缓存 view 匹配时写入；`view` 更新导致 turnKey 变化时清空草稿。
5. 跑通 `npm test` 与构建（根目录及 web/server/shared 各自脚本，以 `package.json` 为准）。

### 9. 涉及文件清单

- 修改：`shared/src/protocol.ts`、`shared/test/protocol.test.ts`
- 修改：`server/src/ai/playerAgent.ts`、`server/src/session/gameSession.ts`、`server/src/net/wsServer.ts`
- 新增/修改测试：`server/test/playerAgent.test.ts`、`server/test/gameSession.test.ts`（或新增 `speechHint` 专项测试文件）
- 修改：`web/src/hooks/useWolfSocket.ts`、`web/src/state/store.ts`、`web/src/components/GameScreen.tsx`、样式文件（查找现有 `.textarea-input` 定义处同步加 ghost 样式）、`web/src/App.tsx`（若回调需要在此接线）
- 测试：`web/test/store.test.ts`、新增 Tab 判定纯函数测试
