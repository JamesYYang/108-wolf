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
   - 统一定义 `turnKey = phase + ':' + day + ':' + deadlineTs + ':' + currentSpeakerSeat`（前后端一致）。每座位维护一张在途请求表，key 为 `${turnKey}|${tone ?? 'auto'}`，value 为 `{ latestReqId: string }`（或最后完成时间 `lastHintReqAt` 用于冷却）。
   - **在途去重（最新 reqId 胜出）**：若 `${turnKey}|${tone ?? 'auto'}` 已有在途请求，不新调 LLM，只把该条目的 `latestReqId` 更新为本次请求的 `reqId`；原在途请求完成后以 `latestReqId` 发送结果。这样断线重连/组件重挂载重发请求不会重复消耗 LLM，且前端能用自己的最新 reqId 收到结果。
   - **手动触发冷却**：每座位记录 `lastHintReqAt: number`（按 turnKey 记录，新 turnKey 无冷却）。同一 turnKey 内，距上一次**新发起**（非在途合并）的 LLM 请求不足 3000ms 时，忽略新的不同 tone / 换一条请求（前端按钮在 loading 期间禁用，已挡住大部分连点）。
3. **异步生成与过期丢弃**
   - 快照当前 `turnKey`、`gen`（代次计数，断局/重开自增的现有机制）与 `deadline`。
   - 构造临时 `PlayerAgent` 调 `speechHint(viewSnapshot, label, tone)`；`catch` 时用现有 `fallbackSpeech(viewSnapshot, this.rng)` 兜底，`fallbackSpeech` 结果同样截断到 150 字以内。
   - 返回时再次校验：会话未销毁、`gen` 未变、当前 `turnKey`（由 `phase/day/deadlineTs/currentSpeakerSeat` 重新计算）与快照一致、该座位仍是人类控制（`!this.isAICtrl(seat)`），且当前占用该座位的 `playerId` 与请求发起者一致（未换人或重连到别的身份）。
   - 全部通过后 `this.callbacks.sendToPlayer(playerId, { type: 'speech_hint', reqId: entry.latestReqId, text })`，并清理在途表项。不回传草稿失败错误事件，前端靠本地超时结束 loading。

**断线托管注意**：真人的托管判定走现有 `isAICtrl(seat)`；若请求发出后玩家掉线转 AI 托管，丢弃草稿即可。

### 6. 前端状态与交互（`web/src/`）

**store 与消息接线（沿用现有架构）**
- 现有链路：`useWolfSocket` 收到所有服务端消息都调用 `reduceServerMessage(s, msg)`（位于 `web/src/state/store.ts`），且 store 已缓存 `state.view: PlayerView | null`。因此：
  - store state 新增 `speechHint: { reqId: string; turnKey: string; text: string } | null`、`speechHintLoading: boolean`、`speechHintReqId: string | null`（最近一次发出的请求 id）。初始均为 `null` / `false`。
  - store 导出纯函数 `computeTurnKey(view: Pick<PlayerView, 'phase' | 'day' | 'deadlineTs' | 'currentSpeakerSeat'>): string`，返回 `phase + ':' + day + ':' + deadlineTs + ':' + currentSpeakerSeat`。
  - `reduceServerMessage` 处理 `view`：若新旧 `computeTurnKey(view)` 不同，将 `speechHint` 置 `null`、`speechHintReqId` 置 `null`、`speechHintLoading` 置 `false`。
  - `reduceServerMessage` 处理 `speech_hint`：仅当 `state.view` 存在、`computeTurnKey(state.view) === state.speechHintTurnKey`（即当前回合确实还是本人发言，另校验 `state.view.currentSpeakerSeat === state.view.seatId` 及阶段属于三个发言阶段），且 `msg.reqId === state.speechHintReqId` 时，写入 `speechHint` 并置 `speechHintLoading = false`；否则原样返回 state（自然忽略过期响应与「换一条」竞态中的旧响应）。
- 发送侧沿用现有 props 回调模式：在 `GameScreenProps` 增加 `onRequestSpeechHint: (reqId: string, tone: SpeechHintTone | null) => void`，在 `App.tsx` 传 `(reqId, tone) => send({ type: 'request_speech_hint', reqId, tone })`。`useWolfSocket` 无需改动（已有通用 `send`）。

**自动触发（组件 effect + store action）**
- 提供 store action（或简单本地 dispatch helper）`requestSpeechHintStart(state, reqId, turnKey)`：置 `speechHintReqId = reqId`、`speechHintLoading = true`，并记录 `speechHintTurnKey = turnKey`（供上面 reducer 校验用，或在组件里保证 turnKey 一致；为简单起见直接在 state 上存 `speechHintTurnKey: string | null`）。手动点「换一条 / 倾向标签」时同样先走该 helper 更新 reqId 与 loading。
- 在 `GameScreen.tsx` 用 `useRef<Set<string>>`（或单字符串 ref）记录已自动请求过的 turnKey：当 `view.phase` 属于 `DAY_SPEECH / PK_SPEECH / LAST_WORDS`、`view.currentSpeakerSeat === view.seatId`、且该 turnKey 未自动请求过时，生成 `reqId`（`Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)` 即可，不依赖 crypto），调用 `onRequestSpeechHint(reqId, null)` 并派发上述 start helper。
- 组件卸载或提交发言时清理本地定时器与 pending loading（见下方超时）。

**展示与键盘行为**
- 样式位置：`web/src/styles.css`（`.textarea-input` 在 42-44 行，昼夜主题覆盖在 288-289 行）。
- 在现有 `<textarea className="textarea-input">` 外包一层相对定位容器 `.speech-input-wrap`（把原 textarea 的背景色、边框与 `.theme-day` 对应背景边框移到 wrapper 上，wrapper 内设 `position: relative`）：
  - textarea 背景与边框设为透明，宽度 100%，保持原 padding/字体/行高（新增 `line-height: 1.5` 让镜像层精确对齐，原来未显式设置则两边统一补 `line-height: 1.5`）。当 ghost 层可见时给 textarea 加修饰类禁用 `resize`（避免拖拽后镜像层高度不一致）。
  - 镜像 ghost 层（`aria-hidden="true"`，绝对定位铺满 wrapper 内框，与 textarea 相同的 font/padding/border 宽度/`line-height: 1.5`/`white-space: pre-wrap`/`overflow-wrap: break-word`，`pointer-events: none`）：当 `speechText === ''` 且当前 turnKey 有参考草稿时显示参考全文（浅灰，昼夜主题分别用 `rgba(240,220,180,0.45)` 与 `rgba(90,70,40,0.45)` 之类的柔色，确保可读但不抢正文视觉）。textarea `onScroll` 同步镜像层 `scrollTop`；有 ghost 文字时把 textarea 自身 placeholder 置空避免重叠。
  - 当 `speechText === ''` 且没有草稿但正在 loading 时，ghost 层位置显示「AI 参考起草中…」；若用户已开始打字（`speechText !== ''`），不在输入框内显示任何 ghost，改在下方操作条显示「AI 参考已就绪 / 起草中」。
- 下方操作条（位于参考输入区内部，仅轮到本人发言时渲染）：
  - loading 时：显示「AI 参考起草中…」，「换一条」与倾向按钮禁用。前端设置 15 秒超时定时器，超时仍未收到匹配 reqId 的响应则本地结束 loading（不报错弹窗），允许手动点「换一条」重试。
  - 有草稿且 `speechText === ''` 时：显示提示「按 Tab 填入」，以及「换一条」按钮和倾向按钮（狼人 `view.me.role === 'werewolf'`——实现时核对 `Role` 类型中狼人的确切枚举字面量，若是 `'wolf'` 则以 `shared/src/types.ts` 为准：「悍跳」`hantiao`、「表水」`biaoshui`；非狼：「强硬找狼」`strong`、「低调观察」`lowkey`）。
  - 有草稿但 `speechText !== ''`（用户已自己开写）：只显示一个小按钮「替换为 AI 参考」（点击后 `setSpeechText(hint.text)`，不自动发送）与「换一条」，此时 Tab 不填入。
- **Tab 键规则（textarea 的 `onKeyDown`）**：抽纯函数 `shouldAcceptHintTab(args: { key: string; shiftKey: boolean; isComposing: boolean; keyCode?: number; speechText: string; hasHint: boolean }): boolean`：
  1. `key !== 'Tab' || shiftKey` → false。
  2. `isComposing || keyCode === 229`（中文输入法候选/组词中）→ false。
  3. `speechText !== '' || !hasHint` → false。
  4. 其余 → true，组件执行 `e.preventDefault()`、`setSpeechText(hint.text)`，参考保留在 store 但输入框已非空所以 ghost 自动隐藏；用户可继续编辑或直接点发送。
  5. 返回 false 的情况一律不调用 `preventDefault()`（Tab 保持默认切焦点行为）。
- 点击「发表正式发言 / PK / 遗言」提交后：沿用 `setSpeechText('')`，同时清本地超时定时器；因提交后服务端推进回合会推新 `view`，store 中的 `speechHint` 会随 turnKey 变化自动清空。

### 7. 错误与边界处理汇总

| 场景 | 行为 |
|---|---|
| LLM 超时/报错/schema 校验失败 | 服务端用 `fallbackSpeech` 兜底后仍单发 `speech_hint`；若兜底也为空则不发，前端 loading 约 15 秒超时自动消失并允许手动重试 |
| LLM 返回时回合已推进/已投票进入下一阶段 | 服务端校验 `phase/deadlineTs/currentSpeakerSeat` 不一致直接丢弃；前端也校验 `turnKey` 匹配 |
| 多真人同房，A 在发言 | 只有轮到发言的那个真人的客户端满足条件并请求；服务端也只给请求座位单发，其他玩家无感知 |
| AI 托管座位 | `isAICtrl(seat)` 为 true 时服务端拒绝生成 |
| 断线重连 | 重连后若仍是本人发言回合，组件重新自动请求一次；后端命中同 turnKey 同 tone 在途请求时合并并更新 `latestReqId`，在途完成后按最新 reqId 回给当前该座位的 playerId，前端校验 reqId 匹配后正常展示 |
| 不同 tone 并行在途 | 「换一条」（tone=null）与某倾向请求允许各自在途并行；前端只采用 `msg.reqId === state.speechHintReqId`（最后一次发出的请求）的响应，旧响应直接丢弃，后端无需取消 LLM 调用 |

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
- 修改：`web/src/state/store.ts`、`web/src/components/GameScreen.tsx`、`web/src/styles.css`、`web/src/App.tsx`（`useWolfSocket.ts` 无需改动）
- 测试：`web/test/store.test.ts`、新增 Tab 判定纯函数测试
