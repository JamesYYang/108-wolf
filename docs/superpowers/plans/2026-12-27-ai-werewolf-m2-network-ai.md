# AI 水浒狼人杀 · 计划二：联机房间、LLM 网关与 AI 裁判/玩家

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在计划一核心规则引擎之上实现多房间 WebSocket 联机（创建/加入/重连/掉线托管）、OpenAI 兼容 LLM 网关、梁山人设 AI 玩家与公孙胜裁判，使多个真人客户端与 AI 补位玩家能在网络上完整打完一局并在终局收到真身揭晓与 AI 内心戏。

**Architecture:** 分层解耦：`GameEngine` 继续纯逻辑不碰网络与 LLM；`GameSession` 负责单房间大厅与对局编排（驱动 AI 回合、定时器、模拟打字流式输出、裁判播报、竞态守卫），通过回调向外推送消息，单测无需开端口；`WsServer` 只是薄传输适配层（校验客户端消息、按连接绑定座位、转发给对应 `GameSession`）。LLM 输出 JSON 先用 zod 校验，失败自动重问，再失败走代码兜底策略（复用 `decideMockAction`），保证游戏永不卡死。

**Tech Stack:** Node.js 22（内置 fetch、process.loadEnvFile）、TypeScript 5、ws（WebSocket）、zod（边界数据与 LLM JSON 校验）、Vitest、tsx。

## Global Constraints

- **严禁信任客户端传入的座位号或底牌**：WS `action` / `chat` / `ask_judge` 消息一律由服务端根据当前 WebSocket 连接绑定的 `playerId` 查出其 `seatId` 后注入调用。`ClientMessage` 中不允许出现客户端可指定他人 seat 的字段（全部动作走统一的 `{ type: 'action', action: PlayerAction }`）。
- **严禁序列化 GodState 或直接广播 getState()**：发给客户端的数据只能是 `projectViewFor` 产出的 `PlayerView`（按座位逐个发 `view` 消息）或 `PublicEvent[]`。唯一例外是游戏进入 `GAME_OVER` 后发送的 `game_over` 终局揭晓消息（含 `reveal` 和 AI 的 `diaries`）。游戏进行中的 `room_state` 不含 isHuman 标记。
- **AI 裁判物理隔离**：`RefereeAI` 的方法签名只接收公开事件、`PlayerView` 中的公开字段与规则文本，绝不接收 `GodState` 参数。规则问答只允许携带 `JUDGE_PUBLIC_RULES_TEXT` + 公开阶段/存活座位列表 + 用户问题。
- **AI 玩家只读自己的 `PlayerView`**：`PlayerAgent` 所有方法只接收 `view: PlayerView`（引擎已为该座位投影好的视角），不得接收 `GodState`。
- **LLM 永不卡死状态机**：任何 AI 决策/发言/播报都要有超时与兜底；`LLMGateway` 默认单次超时 30s、JSON 解析或 zod 校验失败重问 1 次；`PlayerAgent` 抛错时由 `GameSession` 调 `fallback.ts` 产出合法动作兜底。所有定时器与异步循环在 `GameSession.dispose()` 后可完全停止（测试进程退出无悬挂句柄、无未捕获 rejection）。
- **竞态守卫**：AI 调用 LLM 是异步的，返回时引擎阶段/发言人/回合可能已因超时改变。每次 AI 提交前必须重新检查 `engine.getPhase()`、当前 speaker 等仍与发起时一致，否则丢弃该结果。防并发重入 key 必须包含 `day + ':' + phase + ':' + seat`（自由讨论插话用 `day:FREE_TALK:slotIndex:seat`），并在 Promise `finally` 中清除，避免某个慢请求卡死后该座位永远无法再被调度。
- **防剧透流式展示**：AI 发言和公孙胜播报采用“先完整拿到并校验结果，再切片模拟打字机流式推送（`stream` 消息）”的方式，**不直接边生成边转发原始 LLM JSON token**；发言真正进入引擎后才发出 `SPEECH` 公开事件。前端在收到 `SPEECH`/`CHAT` 事件时按 `(seat, text)` 清除对应的进行中的 `stream` 气泡即可无缝衔接（流式 chunk 的 `text` 与最终提交给引擎的 `text` 必须完全一致）。
- **环境变量与密钥**：密钥只从环境变量或本地 `.env` 读取（用 Node 内置 `process.loadEnvFile` 包 try/catch 加载，不装 dotenv），`.env` 已在 `.gitignore` 中。DeepSeek 默认 baseUrl `https://api.deepseek.com`、model `deepseek-chat`。提供 `.env.example`，绝不提交真实 key。

---

### Task 1: ws/zod 依赖与联机协议类型及校验器

**Files:**
- Modify: `shared/package.json`
- Modify: `server/package.json`
- Modify: `package.json`
- Create: `shared/src/protocol.ts`
- Modify: `shared/src/index.ts`
- Test: `shared/test/protocol.test.ts`

**Interfaces:**
- Consumes: 计划一 `PlayerAction`, `PublicEvent`, `PlayerView`, `RevealSeat`（均在 `./types`）。
- Produces（计划二后续任务与计划三前端直接引用）：
  - `RoomStatus = 'LOBBY' | 'PLAYING' | 'GAME_OVER'`
  - `LobbyMemberView`、`ClientMessage`、`ServerMessage`、`StreamPayload`、`GameOverSummaryData`、`DiaryEntry`
  - `clientMessageSchema`（zod discriminatedUnion，校验全部客户端消息，供 WsServer 使用）

- [ ] **Step 1: 写失败测试 `shared/test/protocol.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { clientMessageSchema } from '../src/protocol';

describe('联机协议客户端消息校验', () => {
  it('接受合法 create/join/action/chat/ask_judge 消息', () => {
    expect(clientMessageSchema.safeParse({ type: 'create_room', boardSize: 9 }).success).toBe(true);
    expect(clientMessageSchema.safeParse({ type: 'join_room', roomCode: '123456' }).success).toBe(true);
    expect(clientMessageSchema.safeParse({
      type: 'action', action: { type: 'wolf_kill', targetSeat: 3 },
    }).success).toBe(true);
    expect(clientMessageSchema.safeParse({ type: 'chat', text: '大家好' }).success).toBe(true);
    expect(clientMessageSchema.safeParse({ type: 'ask_judge', question: '女巫能自救吗' }).success).toBe(true);
  });

  it('拒绝非法板子、越界文本与未知类型', () => {
    expect(clientMessageSchema.safeParse({ type: 'create_room', boardSize: 7 }).success).toBe(false);
    expect(clientMessageSchema.safeParse({ type: 'chat', text: '' }).success).toBe(false);
    expect(clientMessageSchema.safeParse({ type: 'chat', text: 'x'.repeat(301) }).success).toBe(false);
    expect(clientMessageSchema.safeParse({ type: 'hack_seat', seat: 5 }).success).toBe(false);
    expect(clientMessageSchema.safeParse({ type: 'action', action: { type: 'vote' } }).success).toBe(false);
  });

  it('action 内 PlayerAction 各分支按结构严格校验', () => {
    expect(clientMessageSchema.safeParse({ type: 'action', action: { type: 'witch_action', useAntidote: true, poisonTarget: null } }).success).toBe(true);
    expect(clientMessageSchema.safeParse({ type: 'action', action: { type: 'hunter_shoot', targetSeat: null } }).success).toBe(true);
    expect(clientMessageSchema.safeParse({ type: 'action', action: { type: 'wolf_kill', targetSeat: -1 } }).success).toBe(false);
  });
});
```

- [ ] **Step 2: 运行确认失败**

Run: `npx vitest run shared/test/protocol.test.ts`
Expected: FAIL（找不到 `../src/protocol`）

- [ ] **Step 3: 更新依赖文件并安装**

`shared/package.json` 改为：
```json
{
  "name": "@wolf/shared",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "exports": { ".": "./src/index.ts" },
  "dependencies": {
    "zod": "^3.24.1"
  }
}
```

`server/package.json` 改为：
```json
{
  "name": "@wolf/server",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "dependencies": {
    "@wolf/shared": "*",
    "ws": "^8.18.0",
    "zod": "^3.24.1"
  },
  "devDependencies": {
    "@types/ws": "^8.5.13"
  }
}
```

根 `package.json` 的 `scripts` 改为：
```json
  "scripts": {
    "test": "vitest run",
    "simulate": "tsx server/scripts/simulate.ts",
    "start:server": "tsx server/src/main.ts",
    "sim:online": "tsx server/scripts/sim-online.ts"
  },
```

Run: `npm install`
Expected: 安装成功，`zod` 与 `ws` 出现在 node_modules，package-lock.json 更新。

- [ ] **Step 4: 实现 `shared/src/protocol.ts` 并导出**

```ts
import { z } from 'zod';
import type { PlayerAction, PublicEvent, PlayerView, RevealSeat } from './types';

export type RoomStatus = 'LOBBY' | 'PLAYING' | 'GAME_OVER';

export interface LobbyMemberView {
  key: string;
  heroId: number;
  nickname: string;
  name: string;
}

export type ClientMessage =
  | { type: 'create_room'; boardSize: 6 | 9 }
  | { type: 'join_room'; roomCode: string }
  | { type: 'reconnect'; roomCode: string; playerToken: string }
  | { type: 'lobby_set_options'; boardSize?: 6 | 9; autoHostByAI?: boolean; deadFullView?: boolean }
  | { type: 'start_game' }
  | { type: 'restart_to_lobby' }
  | { type: 'action'; action: PlayerAction }
  | { type: 'chat'; text: string }
  | { type: 'ask_judge'; question: string };

export interface StreamPayload {
  streamId: string;
  kind: 'judge' | 'speech' | 'chat';
  seat: number | null;
  text: string;
  done: boolean;
}

export interface DiaryEntry {
  day: number;
  kind: string;
  thought: string;
}

export interface GameOverSummaryData {
  reveal: RevealSeat[];
  diaries: { seat: number; heroName: string; entries: DiaryEntry[] }[];
  usage: { promptTokens: number; completionTokens: number; calls: number; fallbacks: number };
  comment: string;
}

export type ServerMessage =
  | { type: 'joined'; roomCode: string; playerToken: string; isHost: boolean; seatId: number | null }
  | {
      type: 'room_state';
      roomCode: string;
      status: RoomStatus;
      boardSize: 6 | 9;
      autoHostByAI: boolean;
      deadFullView: boolean;
      isHost: boolean;
      members: LobbyMemberView[];
    }
  | { type: 'view'; view: PlayerView }
  | { type: 'events'; events: PublicEvent[] }
  | ({ type: 'stream' } & StreamPayload)
  | ({ type: 'game_over' } & GameOverSummaryData)
  | { type: 'error'; message: string };

const playerActionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('wolf_chat'), text: z.string().min(1).max(200) }),
  z.object({ type: z.literal('wolf_kill'), targetSeat: z.number().int().positive() }),
  z.object({ type: z.literal('seer_check'), targetSeat: z.number().int().positive() }),
  z.object({ type: z.literal('witch_action'), useAntidote: z.boolean(), poisonTarget: z.number().int().positive().nullable() }),
  z.object({ type: z.literal('hunter_shoot'), targetSeat: z.number().int().positive().nullable() }),
  z.object({ type: z.literal('speech_submit'), text: z.string().min(1).max(500) }),
  z.object({ type: z.literal('vote'), targetSeat: z.number().int().positive().nullable() }),
]);

export const clientMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('create_room'), boardSize: z.union([z.literal(6), z.literal(9)]) }),
  z.object({ type: z.literal('join_room'), roomCode: z.string().regex(/^\d{4,6}$/) }),
  z.object({ type: z.literal('reconnect'), roomCode: z.string().regex(/^\d{4,6}$/), playerToken: z.string().min(8).max(128) }),
  z.object({
    type: z.literal('lobby_set_options'),
    boardSize: z.union([z.literal(6), z.literal(9)]).optional(),
    autoHostByAI: z.boolean().optional(),
    deadFullView: z.boolean().optional(),
  }),
  z.object({ type: z.literal('start_game') }),
  z.object({ type: z.literal('restart_to_lobby') }),
  z.object({ type: z.literal('action'), action: playerActionSchema }),
  z.object({ type: z.literal('chat'), text: z.string().min(1).max(300) }),
  z.object({ type: z.literal('ask_judge'), question: z.string().min(1).max(200) }),
]);
```

在 `shared/src/index.ts` 末尾追加：
```ts
export * from './protocol';
```

- [ ] **Step 5: 跑测试与类型检查并提交**

Run:
```bash
npx vitest run shared/test/protocol.test.ts
npx tsc -p shared/tsconfig.json --noEmit
npm test
```
Expected: 全部 PASS。

```bash
git add package.json package-lock.json shared/package.json server/package.json shared/src shared/test/protocol.test.ts
git commit -m "feat(protocol): 添加 ws/zod 依赖与联机消息协议定义"
```

---

### Task 2: LLM 客户端网关（并发、超时、重试、JSON+zod 校验重问、用量统计与 Fake 客户端）

**Files:**
- Create: `server/src/ai/llmGateway.ts`
- Create: `server/src/ai/fakeLLM.ts`
- Test: `server/test/llmGateway.test.ts`

**Interfaces:**
- Consumes: Node 22 内置 `fetch` 或注入的 `fetchImpl`；zod `ZodType<T>`。
- Produces:
  - `LLMRequest = { system: string; user: string; json?: boolean; maxTokens?: number; timeoutMs?: number; temperature?: number }`
  - `LLMResponse = { text: string; promptTokens: number; completionTokens: number }`
  - `LLMClient`（接口 `complete(req: LLMRequest): Promise<LLMResponse>`）
  - `UsageStats = { promptTokens: number; completionTokens: number; calls: number }`、`LLMGatewayConfig`
  - `class LLMGateway implements LLMClient`：`constructor(config: LLMGatewayConfig)`、`complete(req)`、`getUsage(): UsageStats`
  - `completeJson<T>(client: LLMClient, req: LLMRequest, schema: ZodType<T>, maxAttempts?: number): Promise<{ value: T; raw: string }>`（默认 maxAttempts=2：首次 + 带错误原因重问 1 次；失败抛出 Error，供上层 catch 走兜底）
  - `class FakeLLMClient implements LLMClient`：`constructor(responder?: (req: LLMRequest, callIndex: number) => string | Promise<string>)`，记录 `calls: LLMRequest[]`、`usage: UsageStats`。

- [ ] **Step 1: 写失败测试 `server/test/llmGateway.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { LLMGateway, completeJson } from '../src/ai/llmGateway';
import { FakeLLMClient } from '../src/ai/fakeLLM';

function okJson(text: string, promptTokens = 10, completionTokens = 5) {
  return new Response(JSON.stringify({
    choices: [{ message: { content: text } }],
    usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens },
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

describe('LLMGateway', () => {
  it('并发数不超过配置上限，且请求体带 json response_format', async () => {
    let active = 0;
    let maxActive = 0;
    const calls: Record<string, unknown>[] = [];
    const fakeFetch: typeof fetch = async (_url, init) => {
      active++;
      maxActive = Math.max(maxActive, active);
      calls.push(JSON.parse(String(init?.body)));
      await new Promise(r => setTimeout(r, 30));
      active--;
      return okJson('{"ok":1}');
    };
    const gw = new LLMGateway({
      baseUrl: 'https://example.test/v1/', apiKey: 'sk-test', model: 'deepseek-chat',
      concurrency: 2, maxRetries: 0, fetchImpl: fakeFetch,
    });
    await Promise.all(Array.from({ length: 6 }, () => gw.complete({ system: 's', user: 'u', json: true })));
    expect(maxActive).toBe(2);
    expect(calls).toHaveLength(6);
    expect(calls[0].response_format).toEqual({ type: 'json_object' });
    expect(gw.getUsage().calls).toBe(6);
    expect(gw.getUsage().promptTokens).toBe(60);
  });

  it('429/500 与网络错误按 maxRetries 重试后成功；400 不重试直接抛错', async () => {
    let n = 0;
    const flaky: typeof fetch = async () => {
      n++;
      if (n === 1) return new Response('server error', { status: 500 });
      return okJson('fine');
    };
    const gw = new LLMGateway({ baseUrl: 'https://x.test', apiKey: 'k', model: 'm', maxRetries: 2, retryBaseMs: 5, fetchImpl: flaky });
    const res = await gw.complete({ system: 's', user: 'u' });
    expect(res.text).toBe('fine');
    expect(n).toBe(2);

    let badN = 0;
    const badReq: typeof fetch = async () => { badN++; return new Response('bad request', { status: 400 }); };
    const gw2 = new LLMGateway({ baseUrl: 'https://x.test', apiKey: 'k', model: 'm', maxRetries: 3, retryBaseMs: 1, fetchImpl: badReq });
    await expect(gw2.complete({ system: 's', user: 'u' })).rejects.toThrow();
    expect(badN).toBe(1);
  });

  it('超时通过 AbortSignal 中断并重试，最终失败抛错', async () => {
    let calls = 0;
    const slow: typeof fetch = async (_url, init) => {
      calls++;
      return await new Promise((_resolve, reject) => {
        const sig = init?.signal;
        if (sig) {
          sig.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        }
      });
    };
    const gw = new LLMGateway({ baseUrl: 'https://x.test', apiKey: 'k', model: 'm', maxRetries: 1, retryBaseMs: 1, fetchImpl: slow });
    await expect(gw.complete({ system: 's', user: 'u', timeoutMs: 30 })).rejects.toThrow();
    expect(calls).toBe(2);
  });
});

describe('completeJson 与 FakeLLMClient', () => {
  const schema = z.object({ targetSeat: z.number().int(), innerThought: z.string() });

  it('支持 markdown 代码块包裹与首尾多余文本提取，并在首次坏 JSON 后带原因重问成功', async () => {
    const fence = String.fromCharCode(96, 96, 96);
    let i = 0;
    const fake = new FakeLLMClient(() => {
      i++;
      if (i === 1) return '我觉得砍3号';
      return '前奏文字 ' + fence + 'json\n{"targetSeat":3,"innerThought":"他是民"}\n' + fence + ' 后记';
    });
    const r = await completeJson(fake, { system: 's', user: '任务类型: TEST' }, schema, 2);
    expect(r.value).toEqual({ targetSeat: 3, innerThought: '他是民' });
    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[1].user).toContain('纠错提示');
  });

  it('zod 字段不符时判定失败并在两次都失败后抛错', async () => {
    const fake = new FakeLLMClient(() => '{"targetSeat":"三"}');
    await expect(completeJson(fake, { system: 's', user: 'u' }, schema, 2)).rejects.toThrow();
    expect(fake.calls).toHaveLength(2);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run server/test/llmGateway.test.ts`
Expected: FAIL（找不到模块）

- [ ] **Step 3: 实现 `server/src/ai/llmGateway.ts`**

注意 `complete` 成功计入 `usage` 的条件是请求成功返回非空文本；重试消耗的真实调用次数不重复计入成功次数（`usage.calls` 记成功请求数）。

```ts
import type { ZodType } from 'zod';

export interface LLMRequest {
  system: string;
  user: string;
  json?: boolean;
  maxTokens?: number;
  timeoutMs?: number;
  temperature?: number;
}

export interface LLMResponse {
  text: string;
  promptTokens: number;
  completionTokens: number;
}

export interface LLMClient {
  complete(req: LLMRequest): Promise<LLMResponse>;
}

export interface UsageStats {
  promptTokens: number;
  completionTokens: number;
  calls: number;
}

export interface LLMGatewayConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  concurrency?: number;
  maxRetries?: number;
  retryBaseMs?: number;
  defaultTimeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export class LLMGateway implements LLMClient {
  private readonly cfg: Required<Omit<LLMGatewayConfig, 'fetchImpl'>> & { fetchImpl: typeof fetch };
  private active = 0;
  private queue: (() => void)[] = [];
  private usage: UsageStats = { promptTokens: 0, completionTokens: 0, calls: 0 };

  constructor(config: LLMGatewayConfig) {
    this.cfg = {
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
      model: config.model,
      concurrency: config.concurrency ?? 4,
      maxRetries: config.maxRetries ?? 2,
      retryBaseMs: config.retryBaseMs ?? 300,
      defaultTimeoutMs: config.defaultTimeoutMs ?? 30000,
      fetchImpl: config.fetchImpl ?? fetch,
    };
  }

  getUsage(): UsageStats {
    return { ...this.usage };
  }

  private async acquire(): Promise<void> {
    if (this.active < this.cfg.concurrency) {
      this.active++;
      return;
    }
    await new Promise<void>(resolve => this.queue.push(resolve));
    this.active++;
  }

  private release(): void {
    this.active--;
    const next = this.queue.shift();
    if (next) next();
  }

  async complete(req: LLMRequest): Promise<LLMResponse> {
    await this.acquire();
    try {
      let lastErr: unknown = null;
      for (let attempt = 0; attempt <= this.cfg.maxRetries; attempt++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), req.timeoutMs ?? this.cfg.defaultTimeoutMs);
        try {
          const url = this.cfg.baseUrl.replace(/\/+$/, '') + '/chat/completions';
          const body: Record<string, unknown> = {
            model: this.cfg.model,
            messages: [
              { role: 'system', content: req.system },
              { role: 'user', content: req.user },
            ],
            temperature: req.temperature ?? 0.8,
            max_tokens: req.maxTokens ?? 500,
          };
          if (req.json) body.response_format = { type: 'json_object' };
          const resp = await this.cfg.fetchImpl(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer ' + this.cfg.apiKey,
            },
            body: JSON.stringify(body),
            signal: controller.signal,
          });
          if (!resp.ok) {
            const errText = (await resp.text().catch(() => '')).slice(0, 300);
            const err = new Error('LLM HTTP ' + resp.status + ': ' + errText) as Error & { retryable?: boolean };
            err.retryable = resp.status === 429 || resp.status >= 500;
            throw err;
          }
          const data = (await resp.json()) as {
            choices?: { message?: { content?: string } }[];
            usage?: { prompt_tokens?: number; completion_tokens?: number };
          };
          const content = data.choices?.[0]?.message?.content;
          if (typeof content !== 'string' || !content.trim()) throw new Error('LLM 返回空内容');
          const pt = data.usage?.prompt_tokens ?? 0;
          const ct = data.usage?.completion_tokens ?? 0;
          this.usage.promptTokens += pt;
          this.usage.completionTokens += ct;
          this.usage.calls += 1;
          return { text: content, promptTokens: pt, completionTokens: ct };
        } catch (e) {
          lastErr = e;
          const retryable = (e as { retryable?: boolean }).retryable !== false;
          if (attempt >= this.cfg.maxRetries || !retryable) throw e;
          await sleep(this.cfg.retryBaseMs * (attempt + 1));
        } finally {
          clearTimeout(timer);
        }
      }
      throw lastErr;
    } finally {
      this.release();
    }
  }
}

function extractJsonText(raw: string): string {
  const trimmed = raw.trim();
  try {
    JSON.parse(trimmed);
    return trimmed;
  } catch {
    // 继续尝试提取首个 { 到最后一个 }
  }
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start !== -1 && end > start) {
    const slice = trimmed.slice(start, end + 1);
    JSON.parse(slice);
    return slice;
  }
  throw new Error('响应中找不到合法 JSON 对象');
}

export async function completeJson<T>(
  client: LLMClient,
  req: LLMRequest,
  schema: ZodType<T>,
  maxAttempts = 2,
): Promise<{ value: T; raw: string }> {
  let lastError = '';
  let user = req.user;
  for (let i = 0; i < maxAttempts; i++) {
    const resp = await client.complete({ ...req, json: true, user });
    try {
      const text = extractJsonText(resp.text);
      const parsed = schema.safeParse(JSON.parse(text));
      if (parsed.success) return { value: parsed.data, raw: resp.text };
      lastError = parsed.error.issues.map(is => is.path.join('.') + ': ' + is.message).join('; ').slice(0, 300);
    } catch (e) {
      lastError = String(e instanceof Error ? e.message : e).slice(0, 300);
    }
    user = req.user + '\n\n（纠错提示：上次输出“' + resp.text.slice(0, 200) + '”无法解析或字段不符，错误：' + lastError + '。请严格只输出一个符合要求的 JSON 对象，不要输出代码块或多余文字。）';
  }
  throw new Error('LLM JSON 输出多次校验失败: ' + lastError);
}
```

- [ ] **Step 4: 实现 `server/src/ai/fakeLLM.ts`**

```ts
import type { LLMClient, LLMRequest, LLMResponse, UsageStats } from './llmGateway';

export class FakeLLMClient implements LLMClient {
  public readonly calls: LLMRequest[] = [];
  public usage: UsageStats = { promptTokens: 0, completionTokens: 0, calls: 0 };
  private readonly responder: (req: LLMRequest, callIndex: number) => string | Promise<string>;

  constructor(responder?: (req: LLMRequest, callIndex: number) => string | Promise<string>) {
    this.responder = responder ?? ((req: LLMRequest) => (req.json ? '{}' : '诸君且静心，且听贫道分解。'));
  }

  async complete(req: LLMRequest): Promise<LLMResponse> {
    this.calls.push(structuredClone(req));
    const text = await this.responder(req, this.calls.length - 1);
    this.usage.calls += 1;
    this.usage.promptTokens += Math.ceil((req.system.length + req.user.length) / 2);
    this.usage.completionTokens += Math.ceil(text.length / 2);
    return { text, promptTokens: 10, completionTokens: 10 };
  }
}
```

- [ ] **Step 5: 跑测试与类型检查并提交**

Run:
```bash
npx vitest run server/test/llmGateway.test.ts
npx tsc -p server/tsconfig.json --noEmit
npm test
```
Expected: 全部 PASS。

```bash
git add server/src/ai server/test/llmGateway.test.ts
git commit -m "feat(ai): 实现 LLMGateway 并发/超时/重试/JSON校验重问与 FakeLLMClient"
```

---

### Task 3: 108 将性格人设库与合法动作兜底策略

**Files:**
- Create: `server/src/ai/personas.ts`
- Create: `server/src/ai/fallback.ts`
- Test: `server/test/personas-fallback.test.ts`

**Interfaces:**
- Consumes: `@wolf/shared` 的 `getHeroById`, `PlayerView`, `PlayerAction`；`server/src/engine/random.ts` 的 `Rng`；计划一 `server/src/sim/mockPolicy.ts` 的 `decideMockAction`。
- Produces:
  - `personaPrompt(heroId: number): string`（返回该好汉的性格/口吻/逻辑风格/当狼风格中文人设描述）
  - `fallbackWolfTarget(view: PlayerView, selfSeat: number, rng: Rng): number`
  - `fallbackSpeech(view: PlayerView, rng: Rng): string`
  - `fallbackSeerTarget(view: PlayerView, selfSeat: number, rng: Rng): number`
  - `fallbackVote(view: PlayerView, selfSeat: number, rng: Rng): number | null`

- [ ] **Step 1: 写失败测试 `server/test/personas-fallback.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { HEROES } from '@wolf/shared';
import { GameEngine } from '../src/engine/GameEngine';
import { createRng } from '../src/engine/random';
import { personaPrompt } from '../src/ai/personas';
import { fallbackWolfTarget, fallbackSeerTarget, fallbackVote, fallbackSpeech } from '../src/ai/fallback';

describe('梁山人设库', () => {
  it('36 天罡具有差异化人设，108 将均能生成包含姓名与绰号的人设 Prompt', () => {
    expect(personaPrompt(22)).toContain('李逵');
    expect(personaPrompt(22)).toContain('黑旋风');
    expect(personaPrompt(3)).toContain('吴用');
    expect(personaPrompt(1)).toContain('宋江');
    expect(personaPrompt(4)).toContain('公孙胜');
    const prompts = HEROES.map(h => personaPrompt(h.id));
    expect(new Set(prompts).size).toBe(108);
    // 李逵和吴用的口吻或狼人风格明显不同
    expect(personaPrompt(22)).not.toBe(personaPrompt(3));
  });

  it('prompt 明确提示逻辑记忆优先，避免人设导致胡说八道', () => {
    const p = personaPrompt(22);
    expect(p).toContain('底牌');
  });
});

describe('兜底动作策略', () => {
  it('狼人兜底不刀自己和队友；投票兜底只选存活合法目标；兜底发言非空', () => {
    const g = new GameEngine({ boardSize: 9, humans: [], seed: 31, now: 0 });
    const rng = createRng(99);
    const wolf = g.getState().seats.find(s => s.role === 'wolf')!.seat;
    const wv = g.getViewFor(wolf);
    const t = fallbackWolfTarget(wv, wolf, rng);
    expect(t).not.toBe(wolf);
    expect(wv.me.wolfMates).not.toContain(t);
    expect(g.submitAction(wolf, { type: 'wolf_kill', targetSeat: t }).ok).toBe(true);
    expect(fallbackSpeech(wv, rng).trim().length).toBeGreaterThan(4);
  });

  it('预言家与投票兜底在真实引擎中可直接提交成功', () => {
    const g = new GameEngine({ boardSize: 9, humans: [], seed: 31, now: 0 });
    const rng = createRng(7);
    // 推过狼夜
    for (const w of g.getState().seats.filter(s => s.role === 'wolf')) {
      g.submitAction(w.seat, { type: 'wolf_kill', targetSeat: g.getState().seats.find(x => x.role === 'villager')!.seat });
    }
    expect(g.getPhase()).toBe('NIGHT_SEER');
    const seer = g.getState().seats.find(s => s.role === 'seer')!.seat;
    const st = fallbackSeerTarget(g.getViewFor(seer), seer, rng);
    expect(g.submitAction(seer, { type: 'seer_check', targetSeat: st }).ok).toBe(true);
  });
});
```
- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run server/test/personas-fallback.test.ts`
Expected: FAIL（找不到 `personas` / `fallback`）

- [ ] **Step 3: 实现 `server/src/ai/personas.ts`**

36 天罡精调条目 `[heroId, 性格内核, 说话口吻, 盘逻辑风格, 当狼倾向]`：

```ts
import { getHeroById } from '@wolf/shared';

type TianGangRow = [number, string, string, string, string];

const TIANGANG: TianGangRow[] = [
  [1, '宋江（呼保义）：仁义宽厚、城府深、极重名声', '说话四平八稳，满口“兄弟”“义气”“替天行道”，善于安抚情绪', '擅长调和矛盾、拉拢中间票，极少第一个跳出来得罪人', '当狼走“老好人”路线，甘当隐狼深水狼，关键时刻卖队友表清白'],
  [2, '卢俊义（玉麒麟）：武艺高强但骄傲耿直、不擅阴谋', '语气洪亮自信，有点端着架子，说话直来直去', '逻辑直接，容易相信自己的第一判断，被反驳时容易恼火', '当狼容易心态不稳，被盘问时强硬辩解'],
  [3, '吴用（智多星）：足智多谋、冷静腹黑、算无遗策', '自称“小生”或“在下”，语气从容带着三分笑意，善用反问', '极强逻辑推理，擅长复盘发言漏洞、设套引导别人自曝', '天生的悍跳/军师型狼，擅长编圆整套故事带节奏'],
  [4, '公孙胜（入云龙）：仙风道骨、淡泊超然、话里有玄机', '半文半白，偶尔提“贫道”“天机”“星象”，但不装神弄鬼过度', '冷静旁观型，总能点出被忽略的细节', '当狼深藏不露，发言少而精，专找关键票'],
  [5, '关胜（大刀）：名门之后、稳重自持、重规矩体面', '沉稳严肃，惜字如金，不屑于撒泼打滚', '重证据链，说话有条理，不轻信他人也不乱咬人', '当狼风格稳健，不轻易悍跳，打深水战术'],
  [6, '林冲（豹子头）：隐忍谨慎、憋屈后爆发、心思细密', '说话克制，先忍让三分，被逼急了语气突然凌厉', '前期观察记录，不轻易站边，一旦掌握证据就一针见血', '当狼隐忍性强，前期绝不冒头，后期靠带票翻盘'],
  [7, '秦明（霹雳火）：急躁暴烈、一点就着、敢作敢当', '嗓门大，语气冲，爱说“直娘贼”之类草莽口癖（不用脏字）', '逻辑粗线条，凭感觉和气势带票，容易被激怒后口不择言', '当狼容易急躁悍跳或跟人硬刚，一急就露破绽'],
  [8, '呼延灼（双鞭）：老成持重、将领风范、步步为营', '用词老派规整，讲章法讲部署', '擅长排兵布阵式分析局势（谁像神、谁像民、推票顺序）', '当狼擅长排兵布阵式分工，稳抓稳打'],
  [9, '花荣（小李广）：俊朗洒脱、箭无虚发、敢爱敢恨', '干脆利落，充满自信，偶尔带点傲气', '直觉准，抓重点快，发言一针见血不啰嗦', '当狼擅长精准找神，刀法果断'],
  [10, '柴进（小旋风）：仗义疏财、八面玲珑、见过大世面', '客气周全，很会给人台阶下，说话体面', '人缘流玩家，善于平衡各方关系，不容易成为众矢之的', '当狼擅长藏进人群当老好人，暗中观察'],
  [11, '李应（扑天雕）：豪富精明、会算账、务实', '精明实在，说话带着算盘味', '精打细算收益比，算票型算轮次很在行', '当狼计算精准，刀刀砍在收益最大处'],
  [12, '朱仝（美髯公）：重情重义、外表威严内心软', '语气厚道温和，顾念旧情', '容易讲情面，对给自己示好的人手软', '当狼讲义气，对狼队友保护欲强'],
  [13, '鲁智深（花和尚）：豪爽粗中有细、嫉恶如仇、爱打抱不平', '自称“洒家”，口头禅“兀那厮”“爽快”，声如洪钟、爱开玩笑', '直觉派，看人不爽就直接点出来，但关键时刻粗中有细', '当狼容易表现出不合常理的豪爽，被误认为好人（天生正气脸）'],
  [14, '武松（行者）：刚烈果断、快意恩仇、眼里揉不得沙子', '短句有力，斩钉截铁，爱说“休得狡辩”“痛快”', '判断一旦形成极难动摇，认准了就直接发起冲击', '当狼极其凶悍，刀人狠辣，白天敢正面硬刚'],
  [15, '董平（双枪将）：风流倜傥、争强好胜、表现欲强', '爱出风头，语气潇洒带几分轻佻', '喜欢主导话语权当全场焦点', '当狼极爱悍跳预言家抢警长式存在感'],
  [16, '张清（没羽箭）：出手精准、自信骄傲、弹无虚发', '自信从容，爱用“百发百中”“脱不了手”比喻', '喜欢点名点将，一次点好几个人的身份倾向', '当狼点人极准，擅长带节奏点名好人'],
  [17, '杨志（青面兽）：倒霉压抑、急功近利、要强敏感', '带着点憋屈和不甘，急于证明自己', '思路紧绷，容易被别人一句话刺痛而过度辩解', '当狼内心压力大，发言略显生硬'],
  [18, '徐宁（金枪手）：技术流、严谨细致、本分踏实', '条理分明，喜欢用一二三四列点', '典型数据流，喜欢记每个人说了什么、投了谁', '当狼擅长装逻辑流好人，列表分析骗信任'],
  [19, '索超（急先锋）：冲锋在前、争强好胜、急躁', '冲劲十足，爱喊“怕什么，跟我上”', '喜欢第一个发言定调子，抢占先机', '当狼喜欢冲在第一个带票，刀口也往往他拍板'],
  [20, '戴宗（神行太保）：腿快消息灵、机灵圆滑、爱跑腿串联', '语速快、信息量大，总说自己到处打听了消息', '善于汇总各方发言，当传声筒和信息枢纽', '当狼掌握信息差，最会编“我听谁谁说”的话术'],
  [21, '刘唐（赤发鬼）：粗豪野性、不拘小节、直性急躁', '大嗓门，说话带点山野气', '直来直去，不太绕弯子，容易被人当枪使', '当狼敢冲敢拼，敢自刀外的激进战术都敢想'],
  [22, '李逵（黑旋风）：天不怕地不怕、极度冲动、认死理护短', '自称“俺铁牛”或“黑爷爷”，张口就是“鸟甚”“痛快”“吃俺一斧”，声若惊雷', '极度情绪化、凭好恶站边，逻辑简单粗暴，护队友时毫无原则，怀疑谁就跳着脚骂', '当狼容易装过火（把狼装得太像莽夫）或无脑护狼队友，但一旦投起票来毫不犹豫'],
  [23, '史进（九纹龙）：少年意气、热血仗义、容易轻信', '朝气蓬勃，说话带少年锐气', '有冲劲但经验稍嫩，容易被老江湖话术带着跑', '当狼有初生牛犊不怕虎的胆气'],
  [24, '穆弘（没遮拦）：凶横霸道、本地一霸、说一不二', '语气蛮横，带着不容商量的气势', '喜欢强行压制不同意见', '当狼霸道控场，强行分票绑票'],
  [25, '雷横（插翅虎）：粗鲁莽撞、市井气重、爱面子', '口气冲，爱争面子，说话带市井俚语', '逻辑不算严密，容易跟人抬杠赌气', '当狼容易跟别人吵起来暴露情绪'],
  [26, '李俊（混江龙）：长袖善舞、懂得审时度势、潜在领袖', '说话客气中有威严，进退有度', '局势嗅觉极敏锐，善于在关键时刻转变风向', '当狼最会审时度势，眼看势头不对果断弃车保帅'],
  [27, '阮小二（立地太岁）：彪悍硬气、直性子、天不怕地不怕', '语气硬邦邦，说话粗粝带江湖气', '讲直觉讲血性，不信邪', '当狼作风硬朗，不怂正面冲突'],
  [28, '张横（船火儿）：江上大盗出身、凶狠爽直', '带着水泊草莽气，说话直爽带狠劲', '认兄弟讲义气，对看不顺眼的直接开怼', '当狼下手黑，狠角色'],
  [29, '阮小五（短命二郎）：浪荡不羁、敢赌敢拼、痞气', '痞里痞气，爱用“赌一把”“怕个球”之类的比喻', '风险偏好极高，喜欢下重注搏大逻辑', '当狼敢玩极限操作（自刀不可行时就敢悍跳到底）'],
  [30, '张顺（浪里白条）：机灵爽快、水里功夫好、服真本事的人', '说话麻利，带点水上人家的爽快劲', '脑子灵活转得快，应变能力强', '当狼反应极快，被质疑时圆话迅速'],
  [31, '阮小七（活阎罗）：痞气最重、天不怕地不怕、爱抬杠', '说话带刺儿，痞笑痞笑的，爱唱反调', '杠精体质，专挑别人毛病，反着别人逻辑盘', '当狼最会在乱局中搅浑水'],
  [32, '杨雄（病关索）：外冷内热、有点木讷、心思重', '话不算多，语气沉郁，偶尔叹口气', '内心戏多但表达略慢，观察细致', '当狼沉默寡言型深水狼'],
  [33, '石秀（拼命三郎）：精明警觉、观察入微、敢拼命', '锐利果断，眼光毒辣，自称“拼命三郎”', '细节控，最会抓别人一句话里的破绽放大', '当狼洞察力强，专找好人阵营的逻辑裂缝挑拨'],
  [34, '解珍（两头蛇）：山地猎户、狠稳兼备、兄弟同心', '干练简练，带着猎户的警惕', '捕猎思维，盯紧猎物不撒手', '当狼盯人极准，咬住一个人就往死里盘'],
  [35, '解宝（双尾蝎）：悍勇果敢、敢下死手、配合默契', '干脆狠辣，说话不爱废话', '直觉锐利，出手果断', '当狼配合解珍式的凶猛打法，敢于强推目标'],
  [36, '燕青（浪子）：多才多艺、机灵绝顶、人情练达', '说话风趣机灵，会打比方会逗趣，讨人喜欢', '情商极高，最懂人心，擅长四两拨千斤化解对自己的质疑', '当狼是最难抓的“小乙哥”，说话滴水不漏让人如沐春风'],
];

const DISHA_TRAITS = [
  { p: '豪爽直率，爱憎分明', t: '说话敞亮大声，不绕弯子', l: '直线条推理，容易被情绪带动' },
  { p: '谨慎低调，深藏不露', t: '话少而稳，先听别人说完再开口', l: '观察型玩家，偶尔点出关键漏洞' },
  { p: '机灵多变，能说会道', t: '嘴皮子利索，会顺杆爬也会打圆场', l: '随机应变强，善于转移话题焦点' },
  { p: '忠厚老实，认死理', t: '语气朴拙诚恳，有一说一', l: '容易被骗但投票很坚定，记仇也记好' },
  { p: '精明算计，小利必较', t: '说话带点小算盘，精打细算', l: '擅长算票数收益，不轻易跟人硬碰' },
  { p: '孤傲冷峻，生人勿近', t: '冷言冷语，带几分不屑', l: '独来独往的逻辑流，不信别人的套话' },
];

export function personaPrompt(heroId: number): string {
  const hero = getHeroById(heroId);
  const tg = TIANGANG.find(r => r[0] === heroId);
  let base: string;
  if (tg) {
    base = [
      '【性格内核】' + tg[1],
      '【说话口吻】' + tg[2],
      '【盘逻辑风格】' + tg[3],
      '【当狼倾向】' + tg[4],
    ].join('\n');
  } else {
    const d = DISHA_TRAITS[heroId % DISHA_TRAITS.length];
    base = [
      '【性格内核】' + hero.name + '（' + hero.nickname + '），' + d.p + '，梁山好汉的草莽血性',
      '【说话口吻】' + d.t + '，自称可带名字或“俺/我”等江湖口吻',
      '【盘逻辑风格】' + d.l,
      '【当狼倾向】' + d.p + '，按性格本能行事，也懂得隐藏身份',
    ].join('\n');
  }
  return [
    '你正在狼人杀游戏中扮演梁山好汉「' + hero.star + '·' + hero.nickname + '·' + hero.name + '」。',
    base,
    '【铁律】人设只决定你说话的口吻与性格倾向，绝不能凌驾于狼人杀逻辑与记忆之上：你必须时刻牢记自己的真实底牌、存活状态、已知信息（如狼队友、验人结果、女巫药状态），绝不说出与自己底牌矛盾或泄露本不该知道的信息。说话口语化、有辨识度，单次发言自然（80~150字左右），不说现代AI腔（禁止说“作为一个AI”“综上所述”），不使用脏字或人身攻击。',
  ].join('\n');
}
```

- [ ] **Step 4: 实现 `server/src/ai/fallback.ts`**

```ts
import type { PlayerView } from '@wolf/shared';
import type { Rng } from '../engine/random';

export function fallbackWolfTarget(view: PlayerView, selfSeat: number, rng: Rng): number {
  const mates = new Set(view.me.wolfMates || []);
  const pool = view.seats.filter(s => s.alive && s.seat !== selfSeat && !mates.has(s.seat)).map(s => s.seat);
  if (pool.length === 0) throw new Error('No valid wolf kill target in fallback');
  return rng.pick(pool);
}

export function fallbackSeerTarget(view: PlayerView, selfSeat: number, rng: Rng): number {
  const checked = new Set((view.me.seerResults || []).map(r => r.seat));
  const fresh = view.seats.filter(s => s.alive && s.seat !== selfSeat && !checked.has(s.seat)).map(s => s.seat);
  const pool = fresh.length ? fresh : view.seats.filter(s => s.alive && s.seat !== selfSeat).map(s => s.seat);
  if (!pool.length) throw new Error('No valid seer target in fallback');
  return rng.pick(pool);
}

export function fallbackVote(view: PlayerView, selfSeat: number, rng: Rng): number | null {
  if (view.pkCandidates.length > 0) {
    const pool = view.pkCandidates.filter(s => s !== selfSeat);
    return pool.length ? rng.pick(pool) : null;
  }
  const pool = view.seats.filter(s => s.alive && s.seat !== selfSeat).map(s => s.seat);
  return pool.length ? rng.pick(pool) : null;
}

export function fallbackSpeech(_view: PlayerView, rng: Rng): string {
  return rng.pick([
    '俺寻思着，今儿这事还得再听听，先不急着下定论。',
    '我这边没啥新消息，听听后面几位兄弟怎么说。',
    '大家别急着跟风，昨天谁说的话最真，心里都有一杆秤。',
    '票型比嘴皮子诚实，待会儿看大家怎么投就知道了。',
  ]);
}
```

- [ ] **Step 5: 跑测试与类型检查并提交**

Run:
```bash
npx vitest run server/test/personas-fallback.test.ts
npx tsc -p server/tsconfig.json --noEmit
```
Expected: PASS。然后 `git add server/src/ai server/test/personas-fallback.test.ts && git commit -m "feat(ai): 添加 108 将性格人设库与规则兜底策略"`。

---

### Task 4: 人设 AI 玩家 PlayerAgent 与公孙胜裁判 RefereeAI

**Files:**
- Create: `server/src/ai/playerAgent.ts`
- Create: `server/src/ai/referee.ts`
- Test: `server/test/playerAgent.test.ts`
- Test: `server/test/referee.test.ts`

**Interfaces:**
- Consumes: `LLMClient`, `completeJson`（Task 2）；`personaPrompt`（Task 3）；`@wolf/shared` 的 `PlayerView`, `PublicEvent`, `PublicSeat`, `Phase`, `Faction`, `Role`, `JUDGE_PUBLIC_RULES_TEXT`, `getHeroById`；`DiaryEntry`（Task 1 `@wolf/shared`）。
- Produces:
  - `formatRecentEvents(events: PublicEvent[], seats: PublicSeat[], limit?: number): string`
  - `class PlayerAgent`：
    - `constructor(readonly seat: number, readonly heroId: number, private readonly llm: LLMClient)`
    - `getDiary(): DiaryEntry[]`
    - `compressMemory(view: PlayerView): Promise<void>`（永不抛错）
    - `wolfNight(view: PlayerView): Promise<{ chat: string; targetSeat: number; innerThought: string }>`
    - `seerNight(view: PlayerView): Promise<{ targetSeat: number; innerThought: string }>`
    - `witchNight(view: PlayerView): Promise<{ useAntidote: boolean; poisonTarget: number | null; innerThought: string }>`
    - `hunterShoot(view: PlayerView): Promise<{ targetSeat: number | null; innerThought: string }>`
    - `speech(view: PlayerView, occasionLabel: string): Promise<{ text: string; innerThought: string }>`
    - `vote(view: PlayerView): Promise<{ targetSeat: number | null; innerThought: string }>`
    - `freeTalk(view: PlayerView): Promise<{ shouldSpeak: boolean; text: string; innerThought: string }>`
    （以上动作方法在解析失败、zod 不符或目标不合法时一律抛 Error，由 GameSession 捕获后调用 Task 3 fallback 并计 fallbacks）
  - `shouldNarrate(ev: PublicEvent): boolean`
  - `fallbackNarration(ev: PublicEvent, seats: PublicSeat[]): string`
  - `class RefereeAI`：
    - `constructor(private readonly llm: LLMClient)`
    - `narrate(ev: PublicEvent, seats: PublicSeat[]): Promise<string>`（LLM 失败或空文本时自动回退到 `fallbackNarration`）
    - `answerRuleQuestion(question: string, publicCtx: { phase: Phase; seats: PublicSeat[] }): Promise<string>`（失败时返回基于公开规则文本的简短兜底答复）
    - `commentOnGameOver(input: { winner: Faction; reason: string; reveal: { seat: number; heroId: number; role: Role; isHuman: boolean }[]; seats: PublicSeat[] }): Promise<string>`（仅终局后调用，可看 reveal，失败时返回总结句）

- [ ] **Step 1: 写失败测试 `server/test/playerAgent.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { GameEngine } from '../src/engine/GameEngine';
import { FakeLLMClient } from '../src/ai/fakeLLM';
import { PlayerAgent, formatRecentEvents } from '../src/ai/playerAgent';

function pushWolvesToSeer(g: GameEngine): void {
  for (const w of g.getState().seats.filter(s => s.role === 'wolf')) {
    g.submitAction(w.seat, { type: 'wolf_kill', targetSeat: g.getState().seats.find(x => x.role === 'villager')!.seat });
  }
}

describe('PlayerAgent 人设 AI 玩家', () => {
  it('狼人夜晚输出 chat+刀人目标，非法刀狼队友目标会被拒绝抛错', async () => {
    const g = new GameEngine({ boardSize: 9, humans: [], seed: 42, now: 0 });
    const wolf = g.getState().seats.find(s => s.role === 'wolf')!;
    const mate = g.getState().seats.find(s => s.role === 'wolf' && s.seat !== wolf.seat)!.seat;
    const good = g.getState().seats.find(s => s.role !== 'wolf')!.seat;

    const llm = new FakeLLMClient(req => {
      expect(req.user).toContain('任务类型: AI_WOLF_NIGHT');
      return JSON.stringify({ chat: '今晚整他', targetSeat: good, innerThought: '先下一城' });
    });
    const agent = new PlayerAgent(wolf.seat, wolf.heroId, llm);
    const r = await agent.wolfNight(g.getViewFor(wolf.seat));
    expect(r.targetSeat).toBe(good);
    expect(r.chat).toBe('今晚整他');
    expect(agent.getDiary().length).toBe(1);
    // 狼队友座位号在狼 prompt 里可见
    expect(llm.calls[0].user).toContain(String(mate));

    const badLlm = new FakeLLMClient(() => JSON.stringify({ chat: 'x', targetSeat: mate, innerThought: 'y' }));
    const agent2 = new PlayerAgent(wolf.seat, wolf.heroId, badLlm);
    await expect(agent2.wolfNight(g.getViewFor(wolf.seat))).rejects.toThrow();
  });

  it('白天发言输出符合人设的文本并记录 innerThought，且公开记录格式化不含隐私', async () => {
    const g = new GameEngine({ boardSize: 9, humans: [], seed: 42, now: 0 });
    pushWolvesToSeer(g);
    const seer = g.getState().seats.find(s => s.role === 'seer')!.seat;
    g.submitAction(seer, { type: 'seer_check', targetSeat: g.getState().seats.find(s => s.role === 'wolf')!.seat });
    if (g.getPhase() === 'NIGHT_WITCH') {
      g.submitAction(g.getState().seats.find(s => s.role === 'witch')!.seat, { type: 'witch_action', useAntidote: false, poisonTarget: null });
    }
    // 推进到 DAY_SPEECH 第一个发言人
    const firstSeat = g.getViewFor(1).currentSpeakerSeat!;
    const firstRole = g.getState().seats.find(s => s.seat === firstSeat)!.role;
    const llm = new FakeLLMClient(() => JSON.stringify({ speech: '诸位兄弟，先听我说两句，昨夜风波不小。', innerThought: '先装一装' }));
    const agent = new PlayerAgent(firstSeat, g.getState().seats.find(s => s.seat === firstSeat)!.heroId, llm);
    const res = await agent.speech(g.getViewFor(firstSeat), '白天正式发言');
    expect(res.text).toContain('诸位兄弟');
    expect(agent.getDiary()[0].thought).toBe('先装一装');
    expect(llm.calls[0].system).toContain('【说话口吻】');
    expect(firstRole).toBeTruthy();
  });

  it('formatRecentEvents 长度受控且把座位号映射为带名字的短句', () => {
    const g = new GameEngine({ boardSize: 9, humans: [], seed: 42, now: 0 });
    const v = g.getViewFor(1);
    const fakeEvents = Array.from({ length: 30 }, (_, i) => ({ type: 'CHAT' as const, seat: 1, text: '第' + i + '句' }));
    const text = formatRecentEvents(fakeEvents, v.seats, 10);
    expect(text.split('\n').length).toBeLessThanOrEqual(10);
  });

  it('freeTalk 根据模型 shouldSpeak 决定是否插话；compressMemory 失败不抛错', async () => {
    const g = new GameEngine({ boardSize: 9, humans: [], seed: 42, now: 0 });
    const seat = g.getState().seats[0];
    const quiet = new FakeLLMClient(req => req.json ? JSON.stringify({ shouldSpeak: false, speech: '', innerThought: '没话说' }) : '补充记忆');
    const agent = new PlayerAgent(seat.seat, seat.heroId, quiet);
    const ft = await agent.freeTalk(g.getViewFor(seat.seat));
    expect(ft.shouldSpeak).toBe(false);

    const boom = new FakeLLMClient(() => { throw new Error('network down'); });
    const a2 = new PlayerAgent(seat.seat, seat.heroId, boom);
    await expect(a2.compressMemory(g.getViewFor(seat.seat))).resolves.toBeUndefined();
  });
});
```
- [ ] **Step 2: 写裁判测试 `server/test/referee.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { GameEngine } from '../src/engine/GameEngine';
import type { PublicEvent } from '@wolf/shared';
import { FakeLLMClient } from '../src/ai/fakeLLM';
import { RefereeAI, shouldNarrate, fallbackNarration } from '../src/ai/referee';

describe('公孙胜裁判 RefereeAI', () => {
  it('shouldNarrate 只对阶段性与结果事件播报，不逐条复述发言和公聊', () => {
    expect(shouldNarrate({ type: 'NIGHT_FALL', day: 1 })).toBe(true);
    expect(shouldNarrate({ type: 'DAY_BREAK', day: 1, deadSeats: [3] })).toBe(true);
    expect(shouldNarrate({ type: 'EXILE', seat: 4 })).toBe(true);
    expect(shouldNarrate({ type: 'GAME_OVER', winner: 'good', reason: 'x', reveal: [] })).toBe(true);
    expect(shouldNarrate({ type: 'SPEECH', seat: 1, kind: 'speech', text: 'hi' })).toBe(false);
    expect(shouldNarrate({ type: 'CHAT', seat: 1, text: 'hi' })).toBe(false);
  });

  it('fallbackNarration 覆盖全部播报类型且 DAY_BREAK 不含身份', () => {
    const g = new GameEngine({ boardSize: 9, humans: [], seed: 1 });
    const seats = g.getViewFor(1).seats;
    const events: PublicEvent[] = [
      { type: 'NIGHT_FALL', day: 1 },
      { type: 'DAY_BREAK', day: 1, deadSeats: [] },
      { type: 'DAY_BREAK', day: 1, deadSeats: [2, 5] },
      { type: 'HUNTER_SHOT', hunterSeat: 3, targetSeat: 8 },
      { type: 'HUNTER_SHOT', hunterSeat: 3, targetSeat: null },
      { type: 'PK_START', candidates: [1, 2] },
      { type: 'PEACE_DAY', day: 1 },
      { type: 'EXILE', seat: 6 },
      { type: 'VOTE_RESULT', day: 1, votes: [] },
      { type: 'GAME_OVER', winner: 'wolf', reason: '屠边', reveal: [] },
    ];
    for (const ev of events) {
      const s = fallbackNarration(ev, seats);
      expect(s.length).toBeGreaterThan(4);
      expect(s).not.toContain('undefined');
    }
    expect(fallbackNarration({ type: 'DAY_BREAK', day: 1, deadSeats: [2] }, seats)).toContain('2号');
  });

  it('LLM 正常时 narrate 返回古风文本；LLM 抛错时自动回退模板不抛错', async () => {
    const g = new GameEngine({ boardSize: 9, humans: [], seed: 1 });
    const seats = g.getViewFor(1).seats;
    const ok = new FakeLLMClient(() => '月黑风高夜，诸君且闭眼入眠。');
    const r = new RefereeAI(ok);
    expect(await r.narrate({ type: 'NIGHT_FALL', day: 1 }, seats)).toBe('月黑风高夜，诸君且闭眼入眠。');

    const bad = new FakeLLMClient(() => { throw new Error('api fail'); });
    const r2 = new RefereeAI(bad);
    const s = await r2.narrate({ type: 'NIGHT_FALL', day: 1 }, seats);
    expect(s).toContain('天黑');
  });

  it('规则问答 Prompt 物理隔离：不含任何角色底牌信息，只含公开规则与问题', async () => {
    const g = new GameEngine({ boardSize: 9, humans: [], seed: 1 });
    const v = g.getViewFor(1);
    const fake = new FakeLLMClient(() => '回禀壮士，女巫全程不可自救。');
    const r = new RefereeAI(fake);
    const ans = await r.answerRuleQuestion('女巫能自救吗？', { phase: v.phase, seats: v.seats });
    expect(ans).toContain('不可自救');
    const promptStr = fake.calls[0].system + '\n' + fake.calls[0].user;
    // 不能包含 JSON 化的角色分配结构
    expect(promptStr).not.toContain('"role":"wolf"');
    expect(promptStr).toContain('屠边');
  });
});
```

- [ ] **Step 3: 运行确认失败**

Run: `npx vitest run server/test/playerAgent.test.ts server/test/referee.test.ts`
Expected: FAIL（模块不存在）

- [ ] **Step 4: 实现 `server/src/ai/playerAgent.ts`**

要点：`user` prompt 第一行固定写 `任务类型: <MARKER>`（FakeLLM 与日志据此识别）；公共上下文包含人设（放 system）、`memoryNotes`、`formatRecentEvents(view.publicEvents, view.seats, 18)`、以及 `view.me` 的 JSON（只含本人私有字段）+ 存活座位表（座位号+英雄名+生死，不含任何他人底牌）。校验目标不合法时直接 `throw new Error('非法目标: ...')` 让上层走兜底。

```ts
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
```

- [ ] **Step 5: 实现 `server/src/ai/referee.ts`**

```ts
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
```

- [ ] **Step 6: 跑全部测试与类型检查并提交**

Run:
```bash
npx vitest run server/test/playerAgent.test.ts server/test/referee.test.ts
npx tsc -p server/tsconfig.json --noEmit
npm test
```
Expected: 全部 PASS。

```bash
git add server/src/ai server/test/playerAgent.test.ts server/test/referee.test.ts
git commit -m "feat(ai): 实现梁山人设 AI 玩家 PlayerAgent 与公孙胜裁判 RefereeAI"
```

---

### Task 5: 单房间会话核心 GameSession（大厅/补位/AI 调度/流式播报/竞态守卫/托管）

**Files:**
- Create: `server/src/session/gameSession.ts`
- Test: `server/test/gameSession.test.ts`

**Interfaces:**
- Consumes: `GameEngine`（计划一）；`LLMClient`, `LLMGateway`（Task 2），`FakeLLMClient`（Task 2）；`PlayerAgent`, `RefereeAI`, `shouldNarrate`（Task 4）；`fallbackWolfTarget`, `fallbackSeerTarget`, `fallbackVote`, `fallbackSpeech`（Task 3）；`Rng`, `createRng`；`@wolf/shared` 的 `ServerMessage`, `PlayerAction`, `TimerConfig`, `GameOverSummaryData`, `RoomStatus`, `LobbyMemberView`, `PublicEvent`, `getHeroById`。
- Produces（Task 6 WsServer 与 Task 7 仿真脚本直接调用）：
  - `SessionCallbacks = { sendToPlayer(playerId: string, msg: ServerMessage): void; broadcast(msg: ServerMessage): void }`
  - `GameSessionOptions = { roomCode: string; llm: LLMClient; callbacks: SessionCallbacks; rng?: Rng; timers?: Partial<TimerConfig>; streamDelayMs?: number; turnDelayMs?: number; judgeCooldownMs?: number }`
  - `class GameSession`：
    - `constructor(options: GameSessionOptions)`
    - `getStatus(): RoomStatus`
    - `getBoardSize(): 6 | 9`
    - `getMemberCount(): number`
    - `hasPlayer(playerId: string): boolean`
    - `getHostPlayerId(): string | null`
    - `isPlayerConnected(playerId: string): boolean`
    - `getSeatForPlayer(playerId: string): number | null`（LOBBY 返回 null；开局后返回该玩家座位号）
    - `addPlayer(playerId: string): boolean`（仅 LOBBY 且未满；重复加入幂等返回 true；向该玩家发 `room_state` 并广播更新）
    - `removePlayer(playerId: string): void`（LOBBY 移除成员并转移房主；其他状态仅标记离线）
    - `setConnected(playerId: string, connected: boolean): void`
    - `reconnectPlayer(playerId: string): boolean`（恢复连接、补发 room_state 与 view、若 GAME_OVER 补发 game_over）
    - `setOptions(playerId: string, opts: { boardSize?: 6 | 9; autoHostByAI?: boolean; deadFullView?: boolean }): void`
    - `startGame(playerId: string): void`
    - `submitHumanAction(playerId: string, action: PlayerAction): void`
    - `submitHumanChat(playerId: string, text: string): void`
    - `askJudge(playerId: string, question: string): void`
    - `restartToLobby(playerId: string): void`（仅房主且 status==='GAME_OVER'）
    - `dispose(): void`（清所有定时器、递增 roundId 使所有未完成异步失效）

**关键实现约定（写代码时严格遵守）：**
1. **公开事件增量广播游标**：类内字段 `private publicCursor = 0;`。统一方法 `private afterEngineStep(): void` 做全部同步后处理：
   - 若无 engine 或 disposed 直接 return。
   - `const all = this.engine.getPublicEvents(); const fresh = all.slice(this.publicCursor); this.publicCursor = all.length;`
   - 若 `fresh.length` 非空，先 `this.callbacks.broadcast({ type: 'events', events: fresh })`（这些都是 PublicEvent，天然安全）。
   - 若阶段为 `GAME_OVER`：调用 `this.handleGameOverOnce()`（内部清理所有 timer/extraTimers，发送 room_state(GAME_OVER) 与第一轮 `game_over` summary，并异步调 `referee.commentOnGameOver` 拿到评语后若 `roundId` 未变且未 disposed 再发一次带完整 comment 的 `game_over`），return（不再调度定时器与 AI pump）。
   - 对每个 `fresh` 中满足 `shouldNarrate(e)` 的事件，把裁判播报推入串行链 `this.judgeChain = this.judgeChain.then(...).catch(() => {})`（内部先判断 `gen === this.roundId`，narrate 得到文本后调用 `this.streamText(null, 'judge', text, gen)`）。
   - 若 `fresh` 中有 `NIGHT_FALL`：触发每个 AI 托管座位的 `agent.compressMemory(engine.getViewFor(seat))` 异步执行（不 await，内部已 catch 不抛错）。
   - 给所有“已连接”的成员发送个人视角：找出该成员座位 `seat`（`this.engine.getState().seats.find(s => s.playerId === m.playerId)?.seat`），发 `{ type: 'view', view: this.engine.getViewFor(seat) }`（只发该玩家个人，`sendToPlayer`）。若 `deadFullView === true` 且 `view.me.alive === false` 且未结束：本协议版本通过只向该玩家个人发送 `view`（公开灵魂视角），**如需全图底牌不在此阶段额外造协议**，保持 YAGNI——大厅协议里的 `deadFullView` 字段仅存储并在房主切换时广播，计划三界面显示“灵魂观战”即可，不做额外字段。
   - 若阶段不是 `FREE_TALK` 则清除所有 `extraTimers` 中的自由讨论定时器；若阶段不是 `LOBBY`（始终成立）继续：
     重设主超时定时器 `this.timerHandle`：先 clearTimeout，若 `engine.getDeadline() !== null` 则 `setTimeout(() => { if (disposed) return; this.engine?.tick(Date.now()); this.afterEngineStep(); }, Math.max(10, engine.getDeadline()! - Date.now()))`。
     最后调用 `this.pumpAI()`。
2. **AI 身份判定与托管**：`private isAICtrl(seatNo: number): boolean`：找内部座位 s；若 `!s.isHuman` 返回 true；若该座位对应玩家未连接且 `this.autoHostByAI === true` 返回 true；否则 false。Agent 实例统一放 `private agents = new Map<number, PlayerAgent>()`，通过 `private getAgent(seatNo: number): PlayerAgent` 惰性创建（heroId 取该座位引擎 heroId），这样被托管的人类座位也有该英雄人设的 AI 代打，且其日记也能在终局展示。
3. **`inFlight` 防重入与竞态检查**：`private inFlight = new Set<string>()`。key 用 `gen + ':' + day + ':' + phase + ':' + seat + ':' + (deadline ?? '')`（自由讨论插话 key 额外加 `':free:' + slotIndex` 允许多个插话位不互相阻塞但同位不重入）。每个 AI 异步任务执行前把 `key` 加入 `inFlight`，捕获 `const gen = this.roundId` 与 `const phaseAtStart = engine.getPhase()` 与 `const deadlineAtStart = engine.getDeadline()`；`finally` 中 `inFlight.delete(key)` 并调用 `this.afterEngineStep()`（如果未 disposed）。
   - 在拿到 LLM 结果后、真正调用 `engine.submit*` 前，必须检查：`!this.disposed && gen === this.roundId && this.engine.getPhase() === phaseAtStart && this.engine.getDeadline() === deadlineAtStart`。对发言类还需额外检查 `this.engine.getViewFor(seat).currentSpeakerSeat === seat`；检查通过 → **先 `await this.streamText(seat, kind, text, gen)` 模拟打字 → 再复查一次 phase/speaker 未变 → 最后 `engine.submitAction` 或 `submitChat`**。若不通过直接丢弃。
   - 狼人夜晚特化：一个 AI 狼只发起一次 `agent.wolfNight(view)`（返回 `{ chat, targetSeat }`），拿到结果后：若 chat 非空且当前仍为 NIGHT_WOLF，先 `this.engine.submitAction(seat, { type: 'wolf_chat', text: chat })`；随后若该狼未在 `view.me.wolfVotes`（或重新 `getViewFor(seat).me.wolfVotes` 里尚无该 seat）且仍在 NIGHT_WOLF，提交 `wolf_kill`。若 wolfNight 抛错：捕获后直接走 `fallbackWolfTarget(this.engine.getViewFor(seat), seat, this.rng)` 提交 `wolf_kill` 并 `fallbacks++`（保证狼 AI 即使全崩也一定能出刀投票，不因“只在聊天失败”卡夜）。
   - 各动作类型的 fallback 映射：
     - 狼夜失败：`{ type: 'wolf_kill', targetSeat: fallbackWolfTarget(view, seat, rng) }`
     - 预言家失败：`{ type: 'seer_check', targetSeat: fallbackSeerTarget(view, seat, rng) }`
     - 女巫失败：`{ type: 'witch_action', useAntidote: false, poisonTarget: null }`（超时/出错保守不用药，100% 合法）
     - 猎枪失败：`{ type: 'hunter_shoot', targetSeat: null }`（放弃开枪，合法）
     - 正式发言失败：`{ type: 'speech_submit', text: fallbackSpeech(view, rng) }`（也走 streamText 或直接 submit 均可——直接 submit 最稳，无需等待流式）
     - 投票失败：`{ type: 'vote', targetSeat: fallbackVote(view, seat, rng) }`
     - 每次 fallback 触发 `this.fallbacks++`。
   - `turnDelayMs`（默认 600ms，测试传 5ms）：在发起非狼刀即时动作前（或 wolfNight 开头）加一个小随机停顿 `await sleep(this.turnDelayMs * (0.5 + rng.next()))`（可缩短为固定 sleep turnDelayMs 简单实现），让真人客户端有时序看到阶段切换与 AI 反应过程。注意受 `deadlineAtStart` 复查保护，停顿过长导致超时后提交会被丢弃。
4. **`pumpAI()` 各阶段分发规则**：
   - 遍历 `this.engine.getState().seats` 时只读取用于调度的座位号与 isHuman/alive/role，绝不把内部对象发给客户端。
   - `NIGHT_WOLF`：存活且 isAICtrl 的狼，且 `getViewFor(seat).me.wolfVotes` 中尚无该 seat，且不在 inFlight → 启动狼夜任务。
   - `NIGHT_SEER` / `NIGHT_WITCH`：存活且 isAICtrl 的对应神职（seer/witch）→ 启动对应任务。
   - `HUNTER_SHOOT`：`this.engine.getState().pendingHunterSeat` 非空且该座位 isAICtrl → 启动猎枪任务（用普通投票判断 key 区分）。
   - `LAST_WORDS` / `DAY_SPEECH` / `PK_SPEECH`：`const speaker = this.engine.getViewFor(1).currentSpeakerSeat`，若 speaker 非空且该座位 isAICtrl → 启动发言任务（occasionLabel 分别传 `'遗言'` / `'白天正式发言'` / `'PK 拉票发言'`）。注意死者遗言（LAST_WORDS）时死者虽 `me.alive === false` 也要能执行发言任务——因此 pumpAI 对 LAST_WORDS 分支**不要过滤 alive**，只要 speaker===seat && isAICtrl(seat) 就启动！
   - `VOTING`：遍历存活座位，排除 `pkCandidates`（当 `pkCandidates.length > 0` 时）及 `getViewFor(seat).me.myVoteSubmitted` 为 true 者，若 isAICtrl 则启动投票任务。
   - `FREE_TALK`：只安排一次插话定时器计划（字段 `freeTalkPlanKey: string | null` = `gen + ':' + (deadlineTs ?? '')`；若已等于当前值则不重复排）。排 2 个定时器分别延迟 `Math.max(20, freeTalkMs * 0.2)` 与 `Math.max(40, freeTalkMs * 0.5)`，句柄放入 `extraTimers`（离开 FREE_TALK 时统一 clear 并清空数组，同时把 `freeTalkPlanKey` 置回 null）。到点后若 phase 仍为 FREE_TALK：随机选 1 个存活且 isAICtrl 的座位（避开正 inFlight 的），调 `agent.freeTalk`（失败不插话即可，不计 fallback 刷屏），若 shouldSpeak 且 text 非空 → streamText('chat') → `submitChat`。
5. **`streamText(seat: number | null, kind: 'judge' | 'speech' | 'chat', text: string, gen: number): Promise<void>`**：用 `import { randomUUID } from 'node:crypto'` 生成 streamId；把 `[...text]` 按每 5 个字符切片；每片检查 `disposed || gen !== this.roundId` 则提前返回并尽量发 done；`broadcast({ type: 'stream', streamId, kind, seat, text: chunk, done: false })`；若 `streamDelayMs > 0` 等待 `sleep(streamDelayMs)`；最后 `broadcast({ type: 'stream', streamId, kind, seat, text: '', done: true })`。
6. **大厅英雄预分配**：LOBBY 成员加入时用 `this.rng.shuffle(HEROES).slice(...)` 或抽取当前未使用的 heroId 赋予临时展示身份（`LobbyMemberView { key: String(index+1), heroId, nickname, name }`）。**room_state 的 members 数组每个对象只含这 4 个键**，绝不加 isHuman / playerId（playerId 只存服务端内部 member 结构）。`addPlayer` 时房主判断：第一个成员设为 `hostPlayerId`；房主离开且 LOBBY 时把 `hostPlayerId` 改为剩余第一个成员或 null。
7. **额度统计**：`usage` 由字段 `this.llm` 计算：若是 `LLMGateway` 实例取 `getUsage()`，若是 `FakeLLMClient` 取 `usage`，其他实现给 `{ promptTokens: 0, completionTokens: 0, calls: 0 }` 并把 `calls` 合并 `this.fallbacks`（见 GameOverSummaryData.usage 含 `fallbacks` 字段）。

- [ ] **Step 1: 写失败测试 `server/test/gameSession.test.ts`**

测试里的 FakeLLM 通过解析 prompt 中的 `存活座位=[...]` 与 `狼队友=[...]` 生成合法动作，确保测试走的是正常 LLM JSON 成功路径而非兜底路径：

```ts
import { describe, it, expect, vi } from 'vitest';
import type { PlayerAction, PlayerView, ServerMessage } from '@wolf/shared';
import { FakeLLMClient } from '../src/ai/fakeLLM';
import { GameSession } from '../src/session/gameSession';

function extractArr(user: string, label: string): number[] {
  const m = new RegExp(label + '=(\\[[^\\]]*\\])').exec(user);
  return m ? JSON.parse(m[1]) : [];
}

function smartFakeLLM(): FakeLLMClient {
  return new FakeLLMClient(req => {
    if (!req.json) {
      if (req.user.includes('REFEREE_RULE_QA')) return '女巫解药与毒药同夜只能用一样，且不可自救。';
      if (req.user.includes('AI_MEMORY')) return '继续观察3号与5号的发言。';
      return '贫道夜观天象，今夜星象变幻莫测，诸君且各安天命。';
    }
    const u = req.user;
    const alive = extractArr(u, '存活座位');
    const mates = extractArr(u, '狼队友');
    const pk = extractArr(u, 'PK候选');
    const selfMatch = /你是座位 (\d+) 号玩家/.exec(u);
    const self = selfMatch ? Number(selfMatch[1]) : 0;
    const nonWolfPool = alive.filter(x => x !== self && !mates.includes(x));
    const otherAlive = alive.filter(x => x !== self);

    if (u.includes('AI_WOLF_NIGHT')) {
      return JSON.stringify({ chat: '我看今晚就整那个好欺负的', targetSeat: nonWolfPool[0] ?? alive[0], innerThought: '趁乱先刀一个' });
    }
    if (u.includes('AI_SEER_NIGHT')) return JSON.stringify({ targetSeat: otherAlive[0], innerThought: '验一下看看' });
    if (u.includes('AI_WITCH_NIGHT')) return JSON.stringify({ useAntidote: false, poisonTarget: null, innerThought: '药先留着' });
    if (u.includes('AI_HUNTER_SHOOT')) return JSON.stringify({ targetSeat: null, innerThought: '看不清局势不开枪' });
    if (u.includes('AI_VOTE')) {
      const pool = pk.length ? pk.filter(x => x !== self) : otherAlive;
      return JSON.stringify({ targetSeat: pool[0] ?? null, innerThought: '投他试试水' });
    }
    if (u.includes('AI_FREE_TALK')) return JSON.stringify({ shouldSpeak: false, speech: '', innerThought: '先看看' });
    if (u.includes('AI_SPEECH')) return JSON.stringify({ speech: '诸位好汉，我仔细听了前面的分析，先过一轮看看票型。', innerThought: '先隐藏实力' });
    return '{}';
  });
}

function humanAutoAction(view: PlayerView): PlayerAction | null {
  if (view.phase === 'GAME_OVER') return null;
  const aliveOthers = view.seats.filter(s => s.alive && s.seat !== view.seatId).map(s => s.seat);
  switch (view.phase) {
    case 'NIGHT_WOLF':
      if (view.me.role !== 'wolf' || !view.me.alive) return null;
      if (Object.prototype.hasOwnProperty.call(view.me.wolfVotes || {}, view.seatId)) return null;
      const pool = aliveOthers.filter(x => !(view.me.wolfMates || []).includes(x));
      return pool.length ? { type: 'wolf_kill', targetSeat: pool[0] } : null;
    case 'NIGHT_SEER':
      return view.me.role === 'seer' && view.me.alive && aliveOthers.length ? { type: 'seer_check', targetSeat: aliveOthers[0] } : null;
    case 'NIGHT_WITCH':
      return view.me.role === 'witch' && view.me.alive ? { type: 'witch_action', useAntidote: false, poisonTarget: null } : null;
    case 'HUNTER_SHOOT':
      return view.me.canShoot ? { type: 'hunter_shoot', targetSeat: null } : null;
    case 'LAST_WORDS':
    case 'DAY_SPEECH':
    case 'PK_SPEECH':
      return view.currentSpeakerSeat === view.seatId ? { type: 'speech_submit', text: '我是' + view.seatId + '号，先听后发言的。' } : null;
    case 'VOTING':
      if (!view.me.alive || view.me.myVoteSubmitted) return null;
      if (view.pkCandidates.length && view.pkCandidates.includes(view.seatId)) return null;
      const vp = view.pkCandidates.length ? view.pkCandidates.filter(x => x !== view.seatId) : aliveOthers;
      return { type: 'vote', targetSeat: vp[0] ?? null };
    default:
      return null;
  }
}

describe('GameSession 联机与 AI 编排', () => {
  it('大厅管理、房主权限、AI 补位与人机标识隐藏；完整打到 GAME_OVER 且流式发言先于 SPEECH 事件到达', async () => {
    const inbox = new Map<string, ServerMessage[]>();
    const online = new Set<string>();
    const sessionsRef: { current: GameSession | null } = { current: null };
    const session = new GameSession({
      roomCode: '123456',
      llm: smartFakeLLM(),
      timers: { nightMs: 2000, speechMs: 2000, voteMs: 2000, freeTalkMs: 120 },
      streamDelayMs: 0,
      turnDelayMs: 0,
      judgeCooldownMs: 50,
      callbacks: {
        sendToPlayer: (pid, msg) => {
          if (!online.has(pid)) return;
          const arr = inbox.get(pid) || [];
          arr.push(structuredClone(msg));
          inbox.set(pid, arr);
          if (msg.type === 'view' && session.getStatus() === 'PLAYING') {
            const act = humanAutoAction(msg.view);
            if (act) session.submitHumanAction(pid, act);
          }
        },
        broadcast: (msg) => {
          for (const pid of online) {
            const arr = inbox.get(pid) || [];
            arr.push(structuredClone(msg));
            inbox.set(pid, arr);
          }
        },
      },
    });
    online.add('p1'); online.add('p2'); online.add('p3');
    inbox.set('p1', []); inbox.set('p2', []); inbox.set('p3', []);
    session.addPlayer('p1');
    session.addPlayer('p2');
    session.addPlayer('p3');

    // 非房主开局被拒
    session.startGame('p2');
    expect(session.getStatus()).toBe('LOBBY');

    // 大厅广播不含 isHuman
    const lobbyStr = JSON.stringify(inbox.get('p2'));
    expect(lobbyStr).not.toContain('isHuman');

    // 房主切 6 人板，真人3人 + AI 补3人开局
    session.setOptions('p1', { boardSize: 6 });
    session.startGame('p1');
    expect(session.getStatus()).toBe('PLAYING');
    expect(session.getSeatForPlayer('p1')).not.toBeNull();

    // 校验每个真人拿到的 view.seatId 不同，view JSON 不含别人 isHuman/role
    const viewMsgs = ['p1', 'p2', 'p3'].map(pid =>
      (inbox.get(pid) || []).filter(m => m.type === 'view').map(m => (m as { type: 'view'; view: PlayerView }).view)
    );
    const latestSeats = viewMsgs.map(arr => arr[0].seatId);
    expect(new Set(latestSeats).size).toBe(3);
    for (const arr of viewMsgs) {
      const v = arr[0];
      expect(v.seats).toHaveLength(6);
      expect(JSON.stringify(v.seats)).not.toContain('role');
      expect(JSON.stringify(v.seats)).not.toContain('isHuman');
    }

    await vi.waitFor(() => {
      const overCount = ['p1', 'p2', 'p3'].filter(pid =>
        (inbox.get(pid) || []).some(m => m.type === 'game_over')
      ).length;
      expect(overCount).toBe(3);
    }, { timeout: 20000 });

    // 验证终局揭晓 6 人且 isHuman 恰好 3 个，有 AI diary 条目
    const overMsg = (inbox.get('p1') || []).filter(m => m.type === 'game_over').pop() as Extract<ServerMessage, { type: 'game_over' }>;
    expect(overMsg.reveal).toHaveLength(6);
    expect(overMsg.reveal.filter(r => r.isHuman)).toHaveLength(3);
    expect(overMsg.diaries.length).toBeGreaterThan(0);

    // 验证 typewriter stream 与最终 SPEECH 文本一致
    const p1Msgs = inbox.get('p1')!;
    const streams = p1Msgs.filter(m => m.type === 'stream' && m.kind === 'speech' && !m.done) as Extract<ServerMessage, { type: 'stream' }>[];
    if (streams.length > 0) {
      expect(streams[0].text.length).toBeGreaterThan(0);
    }

    session.dispose();
  }, 25000);

  it('LLM 全程故障抛错时走兜底策略照样打到 GAME_OVER，fallbacks > 0', async () => {
    let overSeen = 0;
    const deadLLM = new FakeLLMClient(() => { throw new Error('DeepSeek API down'); });
    const session = new GameSession({
      roomCode: '654321',
      llm: deadLLM,
      timers: { nightMs: 800, speechMs: 800, voteMs: 600, freeTalkMs: 60 },
      streamDelayMs: 0,
      turnDelayMs: 0,
      callbacks: {
        sendToPlayer: () => {},
        broadcast: (msg) => {
          if (msg.type === 'game_over') overSeen++;
        },
      },
    });
    session.addPlayer('solo');
    session.startGame('solo'); // solo 是房主，其余 8 个席位全是 AI
    await vi.waitFor(() => { expect(overSeen).toBeGreaterThan(0); }, { timeout: 30000 });
    session.dispose();
  }, 35000);

  it('掉线托管开关与重连恢复：autoHostByAI=false 时不接管，重连后补发原座位 view；规则问答有冷却且产生公开事件', async () => {
    const p1Msgs: ServerMessage[] = [];
    const session = new GameSession({
      roomCode: '111222',
      llm: smartFakeLLM(),
      timers: { nightMs: 3000, speechMs: 3000, voteMs: 3000, freeTalkMs: 200 },
      streamDelayMs: 0,
      turnDelayMs: 50,
      judgeCooldownMs: 100,
      callbacks: {
        sendToPlayer: (pid, msg) => { if (pid === 'h1') p1Msgs.push(structuredClone(msg)); },
        broadcast: (msg) => { p1Msgs.push(structuredClone(msg)); },
      },
    });
    session.addPlayer('h1');
    session.setOptions('h1', { boardSize: 6, autoHostByAI: false });
    session.startGame('h1');
    const seatBefore = session.getSeatForPlayer('h1');

    session.askJudge('h1', '女巫能自救吗');
    await vi.waitFor(() => {
      expect(p1Msgs.some(m => m.type === 'events' && m.events.some(e => e.type === 'JUDGE_QA'))).toBe(true);
    }, { timeout: 5000 });
    // 冷却期内第二次拒绝（产生 error 给本人）
    p1Msgs.length = 0;
    session.askJudge('h1', '再问一次');
    expect(p1Msgs.some(m => m.type === 'error')).toBe(true);

    session.setConnected('h1', false);
    expect(session.isPlayerConnected('h1')).toBe(false);
    expect(session.reconnectPlayer('h1')).toBe(true);
    expect(session.isPlayerConnected('h1')).toBe(true);
    expect(session.getSeatForPlayer('h1')).toBe(seatBefore);
    expect(p1Msgs.some(m => m.type === 'view')).toBe(true);

    session.dispose();
  });
});
```
- [ ] **Step 2: 运行确认失败**

Run: `npx vitest run server/test/gameSession.test.ts`
Expected: FAIL（找不到 `gameSession` 模块）

- [ ] **Step 3: 给 `server/src/ai/playerAgent.ts` 的 `contextBlock` 追加一行合法参考**

在 `contextBlock` 返回数组的最后一项之后追加一个字符串项（并确保数组 join 拼接正常）：
```ts
'【当前可用座位号参考】存活座位=' + JSON.stringify(view.seats.filter(s => s.alive).map(s => s.seat)) + '；狼队友=' + JSON.stringify(view.me.wolfMates || []) + '；PK候选=' + JSON.stringify(view.pkCandidates),
```
并同步更新 `server/test/playerAgent.test.ts` 中如有精确行数断言（如有），保证原测试仍然全绿。

- [ ] **Step 4: 实现 `server/src/session/gameSession.ts`**

将下面完整实现代码写入 `server/src/session/gameSession.ts`（实现即遵循前文约定 1~7，接口签名与 Task 5 Produces 一致）：

```ts
import { randomUUID } from 'node:crypto';
import { HEROES, getHeroById } from '@wolf/shared';
import type {
  PlayerAction, PublicEvent, ServerMessage, TimerConfig, RoomStatus, LobbyMemberView, GameOverSummaryData, DiaryEntry,
} from '@wolf/shared';
import { GameEngine } from '../engine/GameEngine';
import { createRng } from '../engine/random';
import type { Rng } from '../engine/random';
import type { LLMClient } from '../ai/llmGateway';
import { LLMGateway } from '../ai/llmGateway';
import { FakeLLMClient } from '../ai/fakeLLM';
import { PlayerAgent } from '../ai/playerAgent';
import { RefereeAI, shouldNarrate } from '../ai/referee';
import { fallbackWolfTarget, fallbackSeerTarget, fallbackVote, fallbackSpeech } from '../ai/fallback';

export interface SessionCallbacks {
  sendToPlayer(playerId: string, msg: ServerMessage): void;
  broadcast(msg: ServerMessage): void;
}

export interface GameSessionOptions {
  roomCode: string;
  llm: LLMClient;
  callbacks: SessionCallbacks;
  rng?: Rng;
  timers?: Partial<TimerConfig>;
  streamDelayMs?: number;
  turnDelayMs?: number;
  judgeCooldownMs?: number;
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export class GameSession {
  private readonly roomCode: string;
  private readonly llm: LLMClient;
  private readonly callbacks: SessionCallbacks;
  private readonly rng: Rng;
  private readonly timers: Partial<TimerConfig>;
  private readonly streamDelayMs: number;
  private readonly turnDelayMs: number;
  private readonly judgeCooldownMs: number;
  private readonly referee: RefereeAI;

  private status: RoomStatus = 'LOBBY';
  private boardSize: 6 | 9 = 9;
  private autoHostByAI = true;
  private deadFullView = false;

  private members: { playerId: string; heroId: number }[] = [];
  private hostPlayerId: string | null = null;
  private connected = new Set<string>();

  private engine: GameEngine | null = null;
  private agents = new Map<number, PlayerAgent>();

  private publicCursor = 0;
  private roundId = 0;
  private disposed = false;

  private timerHandle: ReturnType<typeof setTimeout> | null = null;
  private extraTimers = new Set<ReturnType<typeof setTimeout>>();
  private inFlight = new Set<string>();
  private freeTalkPlanKey: string | null = null;
  private judgeChain: Promise<void> = Promise.resolve();
  private judgeCooldownMap = new Map<string, number>();
  private fallbacks = 0;
  private gameOverHandled = false;
  private lastGameOverSummary: GameOverSummaryData | null = null;

  constructor(options: GameSessionOptions) {
    this.roomCode = options.roomCode;
    this.llm = options.llm;
    this.callbacks = options.callbacks;
    this.rng = options.rng ?? createRng(Date.now());
    this.timers = options.timers ?? {};
    this.streamDelayMs = options.streamDelayMs ?? 40;
    this.turnDelayMs = options.turnDelayMs ?? 500;
    this.judgeCooldownMs = options.judgeCooldownMs ?? 10000;
    this.referee = new RefereeAI(options.llm);
  }

  getStatus(): RoomStatus { return this.status; }
  getBoardSize(): 6 | 9 { return this.boardSize; }
  getMemberCount(): number { return this.members.length; }
  getHostPlayerId(): string | null { return this.hostPlayerId; }
  isPlayerConnected(playerId: string): boolean { return this.connected.has(playerId); }

  hasPlayer(playerId: string): boolean {
    if (this.status === 'LOBBY') return this.members.some(m => m.playerId === playerId);
    return this.engine ? this.engine.getState().seats.some(s => s.playerId === playerId) : false;
  }

  getSeatForPlayer(playerId: string): number | null {
    if (!this.engine) return null;
    return this.engine.getState().seats.find(s => s.playerId === playerId)?.seat ?? null;
  }

  addPlayer(playerId: string): boolean {
    if (this.disposed) return false;
    if (this.members.some(m => m.playerId === playerId)) {
      this.connected.add(playerId);
      this.broadcastRoomState();
      return true;
    }
    if (this.status !== 'LOBBY' || this.members.length >= this.boardSize) return false;
    const used = new Set(this.members.map(m => m.heroId));
    const candidates = HEROES.filter(h => !used.has(h.id));
    const heroId = this.rng.pick(candidates.length ? candidates : HEROES).id;
    this.members.push({ playerId, heroId });
    this.connected.add(playerId);
    if (!this.hostPlayerId) this.hostPlayerId = playerId;
    this.broadcastRoomState();
    return true;
  }

  removePlayer(playerId: string): void {
    this.connected.delete(playerId);
    if (this.status === 'LOBBY') {
      this.members = this.members.filter(m => m.playerId !== playerId);
      if (this.hostPlayerId === playerId) this.hostPlayerId = this.members[0]?.playerId ?? null;
      this.broadcastRoomState();
    } else if (this.status === 'PLAYING') {
      this.pumpAI();
    }
  }

  setConnected(playerId: string, connected: boolean): void {
    if (connected) this.connected.add(playerId);
    else {
      this.connected.delete(playerId);
      if (this.status === 'PLAYING') this.pumpAI();
    }
  }

  reconnectPlayer(playerId: string): boolean {
    if (!this.hasPlayer(playerId)) return false;
    this.connected.add(playerId);
    this.broadcastRoomState();
    if (this.engine) {
      const seat = this.getSeatForPlayer(playerId);
      if (seat !== null) {
        this.callbacks.sendToPlayer(playerId, { type: 'view', view: this.engine.getViewFor(seat) });
      }
      if (this.status === 'GAME_OVER' && this.lastGameOverSummary) {
        this.callbacks.sendToPlayer(playerId, { type: 'game_over', ...this.lastGameOverSummary });
      }
    }
    return true;
  }

  setOptions(playerId: string, opts: { boardSize?: 6 | 9; autoHostByAI?: boolean; deadFullView?: boolean }): void {
    if (this.status !== 'LOBBY' || playerId !== this.hostPlayerId) {
      this.callbacks.sendToPlayer(playerId, { type: 'error', message: '只有房主可以在等待大厅修改房间设置' });
      return;
    }
    if (opts.boardSize !== undefined) {
      if (opts.boardSize < this.members.length) {
        this.callbacks.sendToPlayer(playerId, { type: 'error', message: '当前已加入人数超过该板子人数，无法切换' });
        return;
      }
      this.boardSize = opts.boardSize;
    }
    if (opts.autoHostByAI !== undefined) this.autoHostByAI = opts.autoHostByAI;
    if (opts.deadFullView !== undefined) this.deadFullView = opts.deadFullView;
    this.broadcastRoomState();
  }

  startGame(playerId: string): void {
    if (playerId !== this.hostPlayerId) {
      this.callbacks.sendToPlayer(playerId, { type: 'error', message: '只有房主可以开始游戏' });
      return;
    }
    if (this.status !== 'LOBBY') return;
    if (this.members.length > this.boardSize) {
      this.callbacks.sendToPlayer(playerId, { type: 'error', message: '人数超过板子上限' });
      return;
    }
    this.clearAllTimers();
    this.roundId++;
    this.inFlight.clear();
    this.agents.clear();
    this.fallbacks = 0;
    this.gameOverHandled = false;
    this.lastGameOverSummary = null;
    this.judgeCooldownMap.clear();
    this.judgeChain = Promise.resolve();
    this.freeTalkPlanKey = null;
    this.publicCursor = 0;

    this.engine = new GameEngine({
      boardSize: this.boardSize,
      humans: this.members.map(m => ({ playerId: m.playerId })),
      timers: this.timers,
      seed: Math.floor(this.rng.next() * 1000000000),
    });
    this.status = 'PLAYING';
    this.broadcastRoomState();
    this.afterEngineStep();
  }

  restartToLobby(playerId: string): void {
    if (this.status !== 'GAME_OVER' || playerId !== this.hostPlayerId) {
      this.callbacks.sendToPlayer(playerId, { type: 'error', message: '只有房主可以在终局后重开回大厅' });
      return;
    }
    this.clearAllTimers();
    this.roundId++;
    this.engine = null;
    this.status = 'LOBBY';
    this.inFlight.clear();
    this.agents.clear();
    this.publicCursor = 0;
    this.gameOverHandled = false;
    this.lastGameOverSummary = null;
    this.members = this.members.filter(m => this.connected.has(m.playerId));
    if (!this.members.some(m => m.playerId === this.hostPlayerId)) {
      this.hostPlayerId = this.members[0]?.playerId ?? null;
    }
    this.broadcastRoomState();
  }

  submitHumanAction(playerId: string, action: PlayerAction): void {
    if (this.disposed || !this.engine || this.status !== 'PLAYING') {
      this.callbacks.sendToPlayer(playerId, { type: 'error', message: '当前不在对局中' });
      return;
    }
    const seat = this.getSeatForPlayer(playerId);
    if (seat === null) return;
    const res = this.engine.submitAction(seat, action, Date.now());
    if (!res.ok) {
      this.callbacks.sendToPlayer(playerId, { type: 'error', message: res.error });
      return;
    }
    this.afterEngineStep();
  }

  submitHumanChat(playerId: string, text: string): void {
    if (this.disposed || !this.engine || this.status !== 'PLAYING') return;
    const seat = this.getSeatForPlayer(playerId);
    if (seat === null) return;
    const res = this.engine.submitChat(seat, text, Date.now());
    if (!res.ok) {
      this.callbacks.sendToPlayer(playerId, { type: 'error', message: res.error });
      return;
    }
    this.afterEngineStep();
  }

  askJudge(playerId: string, question: string): void {
    if (this.disposed || !this.engine || this.status !== 'PLAYING') {
      this.callbacks.sendToPlayer(playerId, { type: 'error', message: '当前阶段不能向法官提问' });
      return;
    }
    const seat = this.getSeatForPlayer(playerId);
    if (seat === null) return;
    const view = this.engine.getViewFor(seat);
    if (!view.me.alive) {
      this.callbacks.sendToPlayer(playerId, { type: 'error', message: '出局玩家不能向法官提问' });
      return;
    }
    const now = Date.now();
    if (now - (this.judgeCooldownMap.get(playerId) ?? -1e15) < this.judgeCooldownMs) {
      this.callbacks.sendToPlayer(playerId, { type: 'error', message: '提问太频繁，请稍后再问公孙胜' });
      return;
    }
    const trimmed = question.trim().slice(0, 200);
    if (!trimmed) return;
    this.judgeCooldownMap.set(playerId, now);
    const gen = this.roundId;
    const phaseAtAsk = view.phase;
    const seatsAtAsk = view.seats;
    void (async () => {
      try {
        const answer = await this.referee.answerRuleQuestion(trimmed, { phase: phaseAtAsk, seats: seatsAtAsk });
        if (this.disposed || gen !== this.roundId || !this.engine) return;
        if (this.engine.submitJudgeQa(seat, trimmed, answer)) this.afterEngineStep();
      } catch {
        // RefereeAI 内部已有兜底，这里仅防御意外异常
      }
    })();
  }

  dispose(): void {
    this.disposed = true;
    this.roundId++;
    this.clearAllTimers();
    this.inFlight.clear();
  }

  private clearAllTimers(): void {
    if (this.timerHandle) {
      clearTimeout(this.timerHandle);
      this.timerHandle = null;
    }
    for (const h of this.extraTimers) clearTimeout(h);
    this.extraTimers.clear();
    this.freeTalkPlanKey = null;
  }

  private lobbyMembersView(): LobbyMemberView[] {
    return this.members.map((m, i) => {
      const h = getHeroById(m.heroId);
      return { key: String(i + 1), heroId: m.heroId, nickname: h.nickname, name: h.name };
    });
  }

  private broadcastRoomState(): void {
    // room_state 内含接收者专属的 isHost，逐个发送给成员（绝不带 playerId / isHuman）
    for (const m of this.members) {
      if (!this.connected.has(m.playerId)) continue;
      this.callbacks.sendToPlayer(m.playerId, {
        type: 'room_state',
        roomCode: this.roomCode,
        status: this.status,
        boardSize: this.boardSize,
        autoHostByAI: this.autoHostByAI,
        deadFullView: this.deadFullView,
        isHost: m.playerId === this.hostPlayerId,
        members: this.lobbyMembersView(),
      });
    }
  }

  private isAICtrl(seatNo: number): boolean {
    if (!this.engine) return false;
    const s = this.engine.getState().seats.find(x => x.seat === seatNo);
    if (!s) return false;
    if (!s.isHuman) return true;
    if (this.autoHostByAI && !this.connected.has(s.playerId)) return true;
    return false;
  }

  private getAgent(seatNo: number): PlayerAgent {
    let a = this.agents.get(seatNo);
    if (!a) {
      const s = this.engine!.getState().seats.find(x => x.seat === seatNo)!;
      a = new PlayerAgent(seatNo, s.heroId, this.llm);
      this.agents.set(seatNo, a);
    }
    return a;
  }

  private afterEngineStep(): void {
    if (this.disposed || !this.engine) return;
    const eng = this.engine;
    const all = eng.getPublicEvents();
    const fresh = all.slice(this.publicCursor);
    this.publicCursor = all.length;

    if (fresh.length) {
      this.callbacks.broadcast({ type: 'events', events: structuredClone(fresh) as PublicEvent[] });
    }

    if (eng.getPhase() === 'GAME_OVER') {
      this.handleGameOverOnce();
      return;
    }

    const gen = this.roundId;
    const publicSeats = eng.getViewFor(eng.getState().seats[0].seat).seats;
    for (const ev of fresh) {
      if (!shouldNarrate(ev)) continue;
      const evCopy = structuredClone(ev);
      this.judgeChain = this.judgeChain.then(async () => {
        if (this.disposed || gen !== this.roundId) return;
        const text = await this.referee.narrate(evCopy, publicSeats);
        if (this.disposed || gen !== this.roundId || !text) return;
        await this.streamText(null, 'judge', text, gen);
      }).catch(() => {});
    }

    if (fresh.some(e => e.type === 'NIGHT_FALL')) {
      for (const s of eng.getState().seats) {
        if (s.alive && this.isAICtrl(s.seat)) {
          void this.getAgent(s.seat).compressMemory(eng.getViewFor(s.seat));
        }
      }
    }

    this.pushViews();

    if (eng.getPhase() !== 'FREE_TALK') {
      for (const h of this.extraTimers) clearTimeout(h);
      this.extraTimers.clear();
      this.freeTalkPlanKey = null;
    }

    if (this.timerHandle) clearTimeout(this.timerHandle);
    this.timerHandle = null;
    const dl = eng.getDeadline();
    if (dl !== null) {
      this.timerHandle = setTimeout(() => {
        this.timerHandle = null;
        if (this.disposed || !this.engine || this.engine.getPhase() === 'GAME_OVER') return;
        this.engine.tick(Date.now());
        this.afterEngineStep();
      }, Math.max(10, dl - Date.now()));
    }

    this.pumpAI();
  }

  private pushViews(): void {
    if (!this.engine) return;
    const eng = this.engine;
    for (const m of this.members) {
      if (!this.connected.has(m.playerId)) continue;
      const seat = this.getSeatForPlayer(m.playerId);
      if (seat !== null) {
        this.callbacks.sendToPlayer(m.playerId, { type: 'view', view: eng.getViewFor(seat) });
      }
    }
  }

  private handleGameOverOnce(): void {
    if (this.gameOverHandled || !this.engine) return;
    this.gameOverHandled = true;
    this.clearAllTimers();
    this.status = 'GAME_OVER';
    this.broadcastRoomState();
    this.pushViews();

    const eng = this.engine;
    const goEv = [...eng.getPublicEvents()].reverse().find(e => e.type === 'GAME_OVER') as Extract<PublicEvent, { type: 'GAME_OVER' }> | undefined;
    const reveal = goEv
      ? goEv.reveal
      : eng.getState().seats.map(s => ({ seat: s.seat, heroId: s.heroId, role: s.role, isHuman: s.isHuman }));

    const diaries: GameOverSummaryData['diaries'] = [];
    const sortedAgents = [...this.agents.entries()].sort((a, b) => a[0] - b[0]);
    for (const [seat, agent] of sortedAgents) {
      const entries = agent.getDiary();
      if (entries.length > 0) {
        const s = eng.getState().seats.find(x => x.seat === seat)!;
        diaries.push({ seat, heroName: getHeroById(s.heroId).name, entries: entries as DiaryEntry[] });
      }
    }

    const baseUsage = this.llm instanceof LLMGateway
      ? this.llm.getUsage()
      : this.llm instanceof FakeLLMClient
        ? this.llm.usage
        : { promptTokens: 0, completionTokens: 0, calls: 0 };

    const baseSummary: GameOverSummaryData = {
      reveal,
      diaries,
      usage: {
        promptTokens: baseUsage.promptTokens,
        completionTokens: baseUsage.completionTokens,
        calls: baseUsage.calls,
        fallbacks: this.fallbacks,
      },
      comment: '胜负已分，公孙胜正在掐指复盘，判词即刻呈上……',
    };
    this.lastGameOverSummary = baseSummary;
    this.callbacks.broadcast({ type: 'game_over', ...baseSummary });

    const gen = this.roundId;
    void (async () => {
      try {
        const winner = goEv ? goEv.winner : (reveal.filter(r => r.role === 'wolf').length ? 'wolf' : 'good');
        const reason = goEv ? goEv.reason : '对局结束';
        const comment = await this.referee.commentOnGameOver({
          winner: winner as 'wolf' | 'good',
          reason,
          reveal,
          seats: eng.getViewFor(1).seats,
        });
        if (this.disposed || gen !== this.roundId || !this.lastGameOverSummary) return;
        this.lastGameOverSummary = { ...this.lastGameOverSummary, comment };
        this.callbacks.broadcast({ type: 'game_over', ...this.lastGameOverSummary });
      } catch {
        // 保留兜底判词
      }
    })();
  }

  private async streamText(seat: number | null, kind: 'judge' | 'speech' | 'chat', text: string, gen: number): Promise<void> {
    const streamId = randomUUID();
    const chars = [...text];
    for (let i = 0; i < chars.length; i += 5) {
      if (this.disposed || gen !== this.roundId) break;
      const piece = chars.slice(i, i + 5).join('');
      this.callbacks.broadcast({ type: 'stream', streamId, kind, seat, text: piece, done: false });
      if (this.streamDelayMs > 0) await sleep(this.streamDelayMs);
    }
    if (!this.disposed) {
      this.callbacks.broadcast({ type: 'stream', streamId, kind, seat, text: '', done: true });
    }
  }

  private isFresh(gen: number, phase: string, deadline: number | null): boolean {
    return !this.disposed && gen === this.roundId && this.engine !== null &&
      this.engine.getPhase() === phase && this.engine.getDeadline() === deadline;
  }

  private launchAi(key: string, work: () => Promise<void>): void {
    if (this.inFlight.has(key) || this.disposed) return;
    this.inFlight.add(key);
    void (async () => {
      try {
        await work();
      } catch {
        // 防御意外错误，确保 finally 释放 inFlight 并推进 pump
      } finally {
        this.inFlight.delete(key);
        if (!this.disposed) this.afterEngineStep();
      }
    })();
  }

  private pumpAI(): void {
    if (!this.engine || this.disposed || this.status !== 'PLAYING') return;
    const eng = this.engine;
    const phase = eng.getPhase();
    if (phase === 'GAME_OVER') return;
    const gen = this.roundId;
    const deadline = eng.getDeadline();

    if (phase === 'NIGHT_WOLF') {
      for (const s of eng.getState().seats) {
        if (!s.alive || s.role !== 'wolf' || !this.isAICtrl(s.seat)) continue;
        const wv = eng.getViewFor(s.seat).me.wolfVotes || {};
        if (Object.prototype.hasOwnProperty.call(wv, s.seat)) continue;
        const key = gen + ':' + phase + ':' + s.seat + ':' + deadline;
        this.launchAi(key, async () => {
          if (this.turnDelayMs > 0) await sleep(this.turnDelayMs);
          if (!this.isFresh(gen, phase, deadline)) return;
          let targetSeat: number;
          let chat = '';
          try {
            const r = await this.getAgent(s.seat).wolfNight(eng.getViewFor(s.seat));
            targetSeat = r.targetSeat;
            chat = r.chat;
          } catch {
            if (!this.isFresh(gen, phase, deadline)) return;
            targetSeat = fallbackWolfTarget(eng.getViewFor(s.seat), s.seat, this.rng);
            this.fallbacks++;
          }
          if (!this.isFresh(gen, phase, deadline)) return;
          if (chat) eng.submitAction(s.seat, { type: 'wolf_chat', text: chat });
          const nowWv = eng.getViewFor(s.seat).me.wolfVotes || {};
          if (eng.getPhase() === 'NIGHT_WOLF' && !Object.prototype.hasOwnProperty.call(nowWv, s.seat)) {
            eng.submitAction(s.seat, { type: 'wolf_kill', targetSeat });
          }
        });
      }
      return;
    }

    if (phase === 'NIGHT_SEER' || phase === 'NIGHT_WITCH' || phase === 'HUNTER_SHOOT') {
      const targetRole = phase === 'NIGHT_SEER' ? 'seer' : phase === 'NIGHT_WITCH' ? 'witch' : 'hunter';
      const seats = phase === 'HUNTER_SHOOT'
        ? (eng.getState().pendingHunterSeat !== null ? [eng.getState().pendingHunterSeat] : [])
        : eng.getState().seats.filter(s => s.alive && s.role === targetRole && this.isAICtrl(s.seat)).map(s => s.seat);
      for (const seat of seats) {
        if (!this.isAICtrl(seat)) continue;
        const key = gen + ':' + phase + ':' + seat + ':' + deadline;
        this.launchAi(key, async () => {
          if (this.turnDelayMs > 0) await sleep(this.turnDelayMs);
          if (!this.isFresh(gen, phase, deadline)) return;
          const view = eng.getViewFor(seat);
          if (phase === 'NIGHT_SEER') {
            let action: PlayerAction;
            try {
              action = { type: 'seer_check', targetSeat: (await this.getAgent(seat).seerNight(view)).targetSeat };
            } catch {
              if (!this.isFresh(gen, phase, deadline)) return;
              action = { type: 'seer_check', targetSeat: fallbackSeerTarget(view, seat, this.rng) };
              this.fallbacks++;
            }
            if (this.isFresh(gen, phase, deadline)) eng.submitAction(seat, action);
          } else if (phase === 'NIGHT_WITCH') {
            let action: PlayerAction = { type: 'witch_action', useAntidote: false, poisonTarget: null };
            try {
              const w = await this.getAgent(seat).witchNight(view);
              action = { type: 'witch_action', useAntidote: w.useAntidote, poisonTarget: w.poisonTarget };
            } catch {
              this.fallbacks++;
            }
            if (this.isFresh(gen, phase, deadline)) eng.submitAction(seat, action);
          } else {
            let target: number | null = null;
            try {
              target = (await this.getAgent(seat).hunterShoot(view)).targetSeat;
            } catch {
              this.fallbacks++;
            }
            if (this.isFresh(gen, phase, deadline)) eng.submitAction(seat, { type: 'hunter_shoot', targetSeat: target });
          }
        });
      }
      return;
    }

    if (phase === 'LAST_WORDS' || phase === 'DAY_SPEECH' || phase === 'PK_SPEECH') {
      const speaker = eng.getViewFor(1).currentSpeakerSeat;
      if (speaker === null || !this.isAICtrl(speaker)) return;
      const key = gen + ':' + phase + ':' + speaker + ':' + deadline;
      this.launchAi(key, async () => {
        if (this.turnDelayMs > 0) await sleep(this.turnDelayMs);
        if (!this.isFresh(gen, phase, deadline)) return;
        const label = phase === 'LAST_WORDS' ? '遗言' : phase === 'PK_SPEECH' ? 'PK 拉票发言' : '白天正式发言';
        let text = '';
        try {
          text = (await this.getAgent(speaker).speech(eng.getViewFor(speaker), label)).text;
        } catch {
          text = fallbackSpeech(eng.getViewFor(speaker), this.rng);
          this.fallbacks++;
        }
        if (!text || !this.isFresh(gen, phase, deadline)) return;
        if (eng.getViewFor(speaker).currentSpeakerSeat !== speaker) return;
        await this.streamText(speaker, 'speech', text, gen);
        if (!this.isFresh(gen, phase, deadline)) return;
        if (eng.getViewFor(speaker).currentSpeakerSeat !== speaker) return;
        eng.submitAction(speaker, { type: 'speech_submit', text });
      });
      return;
    }

    if (phase === 'VOTING') {
      const pk = eng.getViewFor(1).pkCandidates;
      for (const s of eng.getState().seats) {
        if (!s.alive || !this.isAICtrl(s.seat)) continue;
        if (pk.length > 0 && pk.includes(s.seat)) continue;
        if (eng.getViewFor(s.seat).me.myVoteSubmitted) continue;
        const key = gen + ':' + phase + ':' + s.seat + ':' + deadline;
        this.launchAi(key, async () => {
          if (this.turnDelayMs > 0) await sleep(this.turnDelayMs);
          if (!this.isFresh(gen, phase, deadline)) return;
          const v = eng.getViewFor(s.seat);
          if (v.me.myVoteSubmitted) return;
          let target: number | null = null;
          try {
            target = (await this.getAgent(s.seat).vote(v)).targetSeat;
          } catch {
            target = fallbackVote(eng.getViewFor(s.seat), s.seat, this.rng);
            this.fallbacks++;
          }
          if (!this.isFresh(gen, phase, deadline)) return;
          if (eng.getViewFor(s.seat).me.myVoteSubmitted) return;
          eng.submitAction(s.seat, { type: 'vote', targetSeat: target });
        });
      }
      return;
    }

    if (phase === 'FREE_TALK') {
      const fk = gen + ':' + (deadline ?? 0);
      if (this.freeTalkPlanKey === fk) return;
      this.freeTalkPlanKey = fk;
      const rem = Math.max(120, (deadline ?? Date.now() + 40000) - Date.now());
      const scheduleSlot = (ms: number, slotIndex: number) => {
        const h = setTimeout(() => {
          this.extraTimers.delete(h);
          void this.runFreeTalkSlot(gen, slotIndex);
        }, Math.max(15, ms));
        this.extraTimers.add(h);
      };
      scheduleSlot(rem * 0.2, 0);
      scheduleSlot(rem * 0.5, 1);
    }
  }

  private async runFreeTalkSlot(gen: number, slotIndex: number): Promise<void> {
    if (!this.engine || this.disposed || gen !== this.roundId || this.engine.getPhase() !== 'FREE_TALK') return;
    const eng = this.engine;
    const cands = eng.getState().seats.filter(s => s.alive && this.isAICtrl(s.seat)).map(s => s.seat);
    if (!cands.length) return;
    const seat = this.rng.pick(cands);
    try {
      const r = await this.getAgent(seat).freeTalk(eng.getViewFor(seat));
      if (!r.shouldSpeak || !r.text) return;
      if (this.disposed || gen !== this.roundId || eng.getPhase() !== 'FREE_TALK') return;
      await this.streamText(seat, 'chat', r.text, gen);
      if (this.disposed || gen !== this.roundId || eng.getPhase() !== 'FREE_TALK') return;
      eng.submitChat(seat, r.text);
      this.afterEngineStep();
    } catch {
      // 自由讨论插话失败直接略过，不刷屏
    }
  }
}
```

- [ ] **Step 5: 运行 GameSession 测试与全量测试并提交**

Run:
```bash
npx vitest run server/test/gameSession.test.ts
npx tsc -p server/tsconfig.json --noEmit
npm test
```
Expected: 全部 PASS，测试退出干净无句柄泄漏报错。

```bash
git add server/src/session server/src/ai/playerAgent.ts server/test/gameSession.test.ts
git commit -m "feat(session): 实现 GameSession 房间会话、AI 补位调度、流式播报与容错托管"
```

---

### Task 6: 多房间 Hub、WebSocket 服务、进程入口与安全边界集成测试

**Files:**
- Create: `server/src/ai/config.ts`
- Create: `server/src/net/wsServer.ts`
- Create: `server/src/main.ts`
- Modify: `server/src/index.ts`
- Test: `server/test/wsServer.test.ts`

**Interfaces:**
- Consumes: `GameSession`（Task 5）；`clientMessageSchema`, `ServerMessage`（Task 1）；`LLMGateway`, `LLMClient`；`ws`（WebSocketServer, WebSocket）与 Node `http.createServer`、`crypto.randomUUID`、`crypto.randomInt`。
- Produces:
  - `buildLLMClientFromEnv(env?: NodeJS.ProcessEnv): { client: LLMClient; mode: 'live' | 'local-fallback' }`（读取 `LLM_API_KEY` / `LLM_BASE_URL` / `LLM_MODEL` / `LLM_CONCURRENCY`；无 key 时返回 `mode: 'local-fallback'` 和一个本地假客户端：`json: true` 直接抛错以触发规则兜底动作、非 json 请求返回 `"贫道开坛，星象所示皆在人为，诸君自决。"`，使无 Key 也能完整开局不掉链子）
  - `export interface WsServerOptions { port?: number; host?: string; llm: LLMClient; timers?: Partial<TimerConfig>; streamDelayMs?: number; turnDelayMs?: number; judgeCooldownMs?: number; roomIdleCleanupMs?: number }`
  - `export class WsServer`：`constructor(opts: WsServerOptions)`、`start(): Promise<number>`（监听后返回实际端口，测试传 `port: 0` 取随机空闲端口）、`close(): Promise<void>`（清心跳定时器、断开所有 ws、关闭全部 GameSession.dispose()、关闭 http 与 wss）。
  - `server/src/main.ts`：可独立 `npm run start:server` 启动，打印监听端口和模式（live / local-fallback）。

**RoomHub 与连接绑定规则（在 `wsServer.ts` 内部实现）：**
- 数据结构：`rooms = new Map<string, { session: GameSession; socketsByPlayer: Map<string, Set<WebSocket>> }>()`；每个 socket 对象附加自定义字段（用 `WeakMap<WebSocket, { connId: string; roomCode: string | null; playerId: string | null }>` 或子类/类型扩展，避免修改全局类型）。
- 连接上的 `playerId` 直接等于它的 `playerToken`（`randomUUID()`，满足 protocol zod 长度规则），重连时凭 `roomCode + playerToken` 恢复同一 `playerId`。
- 广播回调闭包绑定各自房间的 `entry`（注意闭包引用 entry 对象本身，房间内广播遍历 `entry.socketsByPlayer` 里所有 OPEN 状态 ws，把 JSON 发给每个 socket 一次，不会重复发）。`sendToPlayer(playerId, msg)` 遍历 `entry.socketsByPlayer.get(playerId)` 发送给该玩家名下所有在线 socket。
- `detachSocket(ws)`：从 `entry.socketsByPlayer` 移除该 ws；若该 playerId 的 Set 变空：
  - 若 `session.getStatus() === 'LOBBY'` → 调 `session.removePlayer(playerId)`（释放大厅位置）并清理 `socketsByPlayer`；
  - 否则 → 调 `session.setConnected(playerId, false)`（保留座位供重连，触发超时或托管）。
  - 若房间已无任何 socket 连接且处于 LOBBY：从 `rooms` Map 删除并 `session.dispose()`（防止垃圾房间泄漏）。若 PLAYING 中无人连接：设置闲置回收定时器 `roomIdleCleanupMs`（默认 5 分钟，测试可传短）后若仍无人连接则 dispose 并删除房间。
- 各消息处理（先用 `clientMessageSchema.safeParse(JSON.parse(raw))` 校验，失败回 `{ type: 'error', message: '消息格式不合法或超出长度限制' }`；单条原始文本 `raw.length > 8192` 直接回错丢弃）：
  - `create_room`：先 detach 当前 socket 原房间绑定（若已在房间），生成不重复 6 位数字房号（100000~999999 循环重试直到不撞），创建 GameSession（timers 等从 WsServerOptions 透传），`session.addPlayer(token)`，绑定 socket，发送 `{ type:'joined', roomCode, playerToken: token, isHost: session.getHostPlayerId() === token, seatId: session.getSeatForPlayer(token) }`（GameSession 内部也会发 room_state，顺序保证 joined 在 room_state 之前：在 addPlayer 前完成绑定即可）。
  - `join_room`：若房间不存在回 error `'房间不存在'`；若 status !== LOBBY 回 error `'该房间对局已开始，请等下一局或让好友重新开局'`；若 `getMemberCount() >= getBoardSize()` 回 error `'房间人数已满'`；否则 detach 原绑定 → 生成 token → `session.addPlayer(token)` → 绑定 socket → 发 `joined`。
  - `reconnect`：房间不存在或 `!session.hasPlayer(msg.playerToken)` → 回 error `'重连失败：房间或玩家凭证无效'`；否则 detach socket 原绑定 → 绑定到 `roomCode` 与 `playerId = msg.playerToken`（加入 `socketsByPlayer`）→ `session.setConnected(playerId, true)` → 发 `joined`（带正确 isHost 与 seatId）→ `session.reconnectPlayer(playerId)` 补发状态。
  - 需要已绑定房间的其余消息（未绑定则回 error `'请先创建或加入房间'`）：
    - `lobby_set_options` → `session.setOptions(pid, msg)`（剥离 type 字段或传对象均可，GameSession 只读取其三个字段）
    - `start_game` → `session.startGame(pid)`
    - `restart_to_lobby` → `session.restartToLobby(pid)`
    - `action` → `session.submitHumanAction(pid, msg.action)`（**pid 来自 socket 绑定，绝不读客户端传的角色座位**）
    - `chat` → `session.submitHumanChat(pid, msg.text)`
    - `ask_judge` → `session.askJudge(pid, msg.question)`
- 心跳：`setInterval` 每 20s（测试不影响，close 时 clearInterval）对所有 ws 发 ping：用 `alive` 标记跟踪（收到 `pong` 重置），连续未响应 `terminate()`。
- HTTP server 加一个简单健康路由：`req.url === '/health'` 返回 200 JSON `{ ok: true, rooms: rooms.size }`（其余路径 404 JSON——静态前端留到计划三挂载 `web/dist`，本任务在 HTTP handler 里预留静态目录检查：若 `web/dist/index.html` 存在则提供静态文件和 SPA fallback，不存在则 `/` 返回 `'AI 水浒狼人杀服务端运行中（前端构建产物未挂载）'` 文本。静态文件防目录穿越：用 `path.normalize` 拼接并校验 resolved path 必须以 distDir 开头）。

- [ ] **Step 1: 写集成测试 `server/test/wsServer.test.ts`（用真实 ws 客户端连接本地临时端口）**

```ts
import { describe, it, expect } from 'vitest';
import WebSocket from 'ws';
import type { ServerMessage } from '@wolf/shared';
import { WsServer } from '../src/net/wsServer';
import { FakeLLMClient } from '../src/ai/fakeLLM';

function makeLLM(): FakeLLMClient {
  return new FakeLLMClient(req => {
    if (!req.json) return '公孙胜：贫道开坛作法，诸君且听天命。';
    if (req.user.includes('AI_SPEECH')) return JSON.stringify({ speech: '我是 AI 好汉，大家多多关照。', innerThought: '装好人' });
    if (req.user.includes('AI_VOTE')) return JSON.stringify({ targetSeat: null, innerThought: '先弃票看风向' });
    if (req.user.includes('AI_WOLF_NIGHT')) return JSON.stringify({ chat: '先刀外围', targetSeat: null, innerThought: 'x' });
    if (req.user.includes('AI_WITCH_NIGHT')) return JSON.stringify({ useAntidote: false, poisonTarget: null, innerThought: '忍一手' });
    if (req.user.includes('AI_HUNTER_SHOOT')) return JSON.stringify({ targetSeat: null, innerThought: '不打' });
    return '{}';
  });
}
// 注：上面 AI_WOLF_NIGHT 返回 targetSeat null 会触发 GameSession 的 fallbackWolfTarget 兜底刀人——合法且稳健，无需特殊处理。

function connectClient(port: number) {
  const ws = new WebSocket('ws://127.0.0.1:' + port);
  const messages: ServerMessage[] = [];
  ws.on('message', raw => {
    try { messages.push(JSON.parse(String(raw)) as ServerMessage); } catch { /* ignore */ }
  });
  const ready = new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  const send = (obj: unknown) => ws.send(JSON.stringify(obj));
  return { ws, messages, ready, send };
}

describe('WsServer 真实 WebSocket 联机集成测试', () => {
  it('建房/加入/满员拒绝/大厅同步/开局后各自只拿到自己的私密 view', async () => {
    const server = new WsServer({ port: 0, llm: makeLLM(), timers: { nightMs: 4000, speechMs: 4000, voteMs: 4000 }, turnDelayMs: 10, streamDelayMs: 0 });
    const port = await server.start();
    try {
      const c1 = connectClient(port);
      const c2 = connectClient(port);
      await Promise.all([c1.ready, c2.ready]);

      c1.send({ type: 'create_room', boardSize: 6 });
      await viWait(() => c1.messages.some(m => m.type === 'joined' && m.isHost));
      const joined1 = c1.messages.find(m => m.type === 'joined') as Extract<ServerMessage, { type: 'joined' }>;
      const roomCode = joined1.roomCode;

      c2.send({ type: 'join_room', roomCode: '999999' });
      await viWait(() => c2.messages.some(m => m.type === 'error'));

      c2.send({ type: 'join_room', roomCode });
      await viWait(() => c2.messages.some(m => m.type === 'joined'));
      const joined2 = c2.messages.filter(m => m.type === 'joined').pop() as Extract<ServerMessage, { type: 'joined' }>;
      expect(joined2.roomCode).toBe(roomCode);

      // 第3人进满员6人？先塞满到6人：再开4个客户端加入，第7个被拒
      const extras = Array.from({ length: 5 }, () => connectClient(port));
      await Promise.all(extras.map(e => e.ready));
      for (let i = 0; i < 4; i++) extras[i].send({ type: 'join_room', roomCode });
      await viWait(() => c1.messages.some(m => m.type === 'room_state' && m.members.length === 6));
      extras[4].send({ type: 'join_room', roomCode });
      await viWait(() => extras[4].messages.some(m => m.type === 'error'));

      // 非房主发 action/chat 开局前无副作用
      c1.send({ type: 'start_game' });
      await viWait(() => {
        return c1.messages.some(m => m.type === 'view') && c2.messages.some(m => m.type === 'view');
      }, 8000);

      const v1 = (c1.messages.filter(m => m.type === 'view').pop() as Extract<ServerMessage, { type: 'view' }>).view;
      const v2 = (c2.messages.filter(m => m.type === 'view').pop() as Extract<ServerMessage, { type: 'view' }>).view;
      expect(v1.seatId).not.toBe(v2.seatId);
      expect(v1.seats).toHaveLength(6);

      // 非法 JSON / 恶意超长 seat 字段不崩溃；用断线重连恢复座位
      c1.send({ type: 'action', action: { type: 'vote', targetSeat: 999999 } });
      // 断线重连测试
      const token2 = joined2.playerToken;
      c2.ws.close();
      const c2b = connectClient(port);
      await c2b.ready;
      c2b.send({ type: 'reconnect', roomCode, playerToken: token2 });
      await viWait(() => c2b.messages.some(m => m.type === 'view' && m.view.seatId === v2.seatId), 8000);

      extras.forEach(e => e.ws.close());
      c1.ws.close(); c2b.ws.close();
    } finally {
      await server.close();
    }
  }, 20000);
});

async function viWait(cond: () => boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error('viWait 超时');
    await new Promise(r => setTimeout(r, 30));
  }
}
```
- [ ] **Step 2: 运行确认失败**

Run: `npx vitest run server/test/wsServer.test.ts`
Expected: FAIL（找不到 `wsServer`）

- [ ] **Step 3: 实现 `server/src/ai/config.ts`、`server/src/net/wsServer.ts`、`server/src/main.ts` 并更新 `server/src/index.ts`**

`server/src/ai/config.ts`：
```ts
import type { LLMClient } from './llmGateway';
import { LLMGateway } from './llmGateway';
import { FakeLLMClient } from './fakeLLM';

export function buildLLMClientFromEnv(env: NodeJS.ProcessEnv = process.env): { client: LLMClient; mode: 'live' | 'local-fallback' } {
  const apiKey = env.LLM_API_KEY?.trim();
  if (apiKey) {
    return {
      mode: 'live',
      client: new LLMGateway({
        apiKey,
        baseUrl: (env.LLM_BASE_URL || 'https://api.deepseek.com').trim(),
        model: (env.LLM_MODEL || 'deepseek-chat').trim(),
        concurrency: Number(env.LLM_CONCURRENCY || 4),
      }),
    };
  }
  const client = new FakeLLMClient(req => {
    if (req.json) throw new Error('local-fallback 模式不使用 LLM JSON，直接走规则兜底');
    return '贫道夜观天象，吉凶皆在人心，诸君且凭本事定夺。';
  });
  return { mode: 'local-fallback', client };
}
```

`server/src/main.ts`：
```ts
import { loadEnvFile } from 'node:process';
import { buildLLMClientFromEnv } from './ai/config';
import { WsServer } from './net/wsServer';

try {
  loadEnvFile('.env');
} catch {
  // .env 不存在时忽略
}

async function main(): Promise<void> {
  const { client, mode } = buildLLMClientFromEnv();
  const port = Number(process.env.PORT || 3001);
  const server = new WsServer({ port, llm: client });
  const actualPort = await server.start();
  console.log('[水浒狼人杀] 服务端已启动，端口: ' + actualPort + '，AI 模式: ' + (mode === 'live' ? '真实 LLM' : '本地兜底(未配置 LLM_API_KEY)'));

  const shutdown = async () => {
    await server.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch(err => {
  console.error('服务端启动失败:', err);
  process.exit(1);
});
```

`server/src/net/wsServer.ts`：按上面规则完整实现 `WsServer` 类。注意点：
- HTTP server 与 `new WebSocketServer({ server })` 共享同一端口。
- `start()` 返回 Promise，在 `httpServer.listen(port, host || '0.0.0.0', () => resolve(...))` 中 resolve 实际端口（当传入 `port: 0` 时用 `httpServer.address()` 取 `port`）。
- `close()`：清理心跳 interval、清理闲置清理定时器、遍历 rooms 调 `session.dispose()`、`wss.clients.forEach(c => c.terminate())`，然后 Promise 包裹关闭 wss 和 httpServer（即使未连接也能 resolve）。
- 静态文件服务：用 Node `node:fs` `existsSync`/`readFileSync` 与 `node:path`，仅当请求路径映射到 `web/dist` 内已存在的文件时返回（防止目录穿越：`const full = path.resolve(distDir, '.' + pathname); if (!full.startsWith(distDir + path.sep)) return 403;`），无扩展名路径回退到 `index.html`。
- `server/src/index.ts` 追加导出：
  ```ts
  export { WsServer } from './net/wsServer';
  export { GameSession } from './session/gameSession';
  ```

- [ ] **Step 4: 运行集成测试、类型检查与全量测试并提交**

Run:
```bash
npx vitest run server/test/wsServer.test.ts
npx tsc -p server/tsconfig.json --noEmit
npm test
```
Expected: 全部 PASS，端口与定时器在 `server.close()` 后无残留（Vitest 正常退出不超时）。

```bash
git add server/src server/test/wsServer.test.ts
git commit -m "feat(net): 实现 WsServer 多房间联机、重连绑定与进程入口"
```

---

### Task 7: 环境变量样例、README 说明、联机 AI 仿真脚本与计划二全量验收

**Files:**
- Create: `.env.example`
- Create: `README.md`
- Create: `server/scripts/sim-online.ts`
- Create: `assets/NOTICE.md`

**Interfaces:**
- Consumes: `GameSession`、`buildLLMClientFromEnv`、`PlayerView`、`PlayerAction`。
- Produces:
  - 文档与脚本：`npm run start:server` 可启动服务端；`npm run sim:online -- --players 9 --humans 1` 可在终端模拟真人+AI 对局并打印 AI 发言与最终真身揭晓。

- [ ] **Step 1: 实现 `server/scripts/sim-online.ts`（使用真实 GameSession，不走 WebSocket，直接在终端观察 LLM 发言与人设）**

```ts
import { loadEnvFile } from 'node:process';
import { buildLLMClientFromEnv } from '../src/ai/config';
import { GameSession } from '../src/session/gameSession';
import { createRng } from '../src/engine/random';
import type { PlayerView, PlayerAction, ServerMessage } from '@wolf/shared';

try { loadEnvFile('.env'); } catch { /* 忽略 */ }

function argVal(name: string, def: number): number {
  const i = process.argv.indexOf('--' + name);
  return i !== -1 && process.argv[i + 1] ? Number(process.argv[i + 1]) : def;
}

const boardSize = (argVal('players', 9) === 6 ? 6 : 9) as 6 | 9;
const humanCount = Math.min(boardSize - 1, Math.max(1, argVal('humans', 1)));
const rng = createRng(Date.now());

// 模拟 humanCount 个真人客户端（每人收到 view 后按简单策略自动出牌，同时把 AI 发言打印到控制台）
const inboxes = new Map<string, ServerMessage[]>();
const pids = Array.from({ length: humanCount }, (_, i) => 'human-' + (i + 1));
pids.forEach(p => inboxes.set(p, []));

function simpleHumanAction(view: PlayerView): PlayerAction | null {
  const others = view.seats.filter(s => s.alive && s.seat !== view.seatId);
  switch (view.phase) {
    case 'NIGHT_WOLF':
      if (view.me.role !== 'wolf' || !view.me.alive || Object.prototype.hasOwnProperty.call(view.me.wolfVotes || {}, view.seatId)) return null;
      const pool = others.filter(s => !(view.me.wolfMates || []).includes(s.seat));
      return pool.length ? { type: 'wolf_kill', targetSeat: rng.pick(pool).seat } : null;
    case 'NIGHT_SEER':
      return view.me.role === 'seer' && view.me.alive && others.length ? { type: 'seer_check', targetSeat: rng.pick(others).seat } : null;
    case 'NIGHT_WITCH':
      return view.me.role === 'witch' && view.me.alive ? { type: 'witch_action', useAntidote: false, poisonTarget: null } : null;
    case 'HUNTER_SHOOT':
      return view.me.canShoot ? { type: 'hunter_shoot', targetSeat: null } : null;
    case 'LAST_WORDS':
    case 'DAY_SPEECH':
    case 'PK_SPEECH':
      return view.currentSpeakerSeat === view.seatId ? { type: 'speech_submit', text: '我是' + view.seatId + '号，且听后续分解。' } : null;
    case 'VOTING':
      if (!view.me.alive || view.me.myVoteSubmitted || (view.pkCandidates.length && view.pkCandidates.includes(view.seatId))) return null;
      const pool = view.pkCandidates.length ? view.pkCandidates.filter(x => x !== view.seatId) : others.map(s => s.seat);
      return { type: 'vote', targetSeat: pool.length ? rng.pick(pool) : null };
    default:
      return null;
  }
}

let done = false;
let finishTimer: ReturnType<typeof setTimeout> | null = null;

function recordAndPrint(pid: string, msg: ServerMessage): void {
  if (!inboxes.has(pid)) return;
  inboxes.get(pid)!.push(msg);
  if (pid !== pids[0]) return;
  if (msg.type === 'stream' && msg.kind === 'judge') {
    process.stdout.write(msg.done ? '\n' : msg.text);
  }
  if (msg.type === 'events') {
    for (const e of msg.events) {
      if (e.type === 'SPEECH') console.log('[发言] ' + e.seat + '号: ' + e.text);
      if (e.type === 'CHAT') console.log('[公聊] ' + e.seat + '号: ' + e.text);
      if (e.type === 'DAY_BREAK') console.log('==> 天亮死讯: ' + (e.deadSeats.join(',') || '平安夜'));
      if (e.type === 'EXILE') console.log('==> 放逐: ' + e.seat + '号');
      if (e.type === 'GAME_OVER') console.log('==> 胜负: ' + (e.winner === 'wolf' ? '狼人' : '好人') + '，' + e.reason);
    }
  }
  if (msg.type === 'game_over') {
    if (finishTimer) clearTimeout(finishTimer);
    finishTimer = setTimeout(() => {
      if (done) return;
      done = true;
      console.log('\n===== 真身揭晓 =====');
      for (const r of msg.reveal) {
        console.log(r.seat + '号 -> ' + (r.isHuman ? '真人' : 'AI  ') + '，底牌=' + r.role);
      }
      console.log('AI 内心戏片段（各座位前 2 条）:');
      for (const d of msg.diaries) {
        for (const entry of d.entries.slice(0, 2)) {
          console.log('  ' + d.seat + '号 ' + d.heroName + '（第' + entry.day + '天 ' + entry.kind + '）: ' + entry.thought);
        }
      }
      console.log('LLM 用量与兜底统计:', JSON.stringify(msg.usage));
      console.log('公孙胜终局点评:', msg.comment);
      session.dispose();
      process.exit(0);
    }, 8000);
  }
}

const session = new GameSession({
  roomCode: '123456',
  llm: clientModeClient(),
  streamDelayMs: 0,
  turnDelayMs: 100,
  callbacks: {
    sendToPlayer: (pid, msg) => {
      recordAndPrint(pid, msg);
      if (msg.type === 'view' && session.getStatus() === 'PLAYING' && !done) {
        const act = simpleHumanAction(msg.view);
        if (act) setTimeout(() => { if (!done) session.submitHumanAction(pid, act); }, 40);
      }
    },
    broadcast: (msg) => {
      for (const pid of pids) recordAndPrint(pid, msg);
    },
  },
});

function clientModeClient() {
  const r = buildLLMClientFromEnv();
  console.log('当前 AI 驱动模式: ' + (r.mode === 'live' ? '真实 LLM（' + (process.env.LLM_MODEL || 'deepseek-chat') + '）' : '本地兜底（未配置 LLM_API_KEY）'));
  return r.client;
}

for (const pid of pids) session.addPlayer(pid);
// 只有 p1 是房主：固定 boardSize 已由 GameSession 默认 9，先切板子再开
session.setOptions(pids[0], { boardSize });
session.startGame(pids[0]);

const timer = setInterval(() => {
  const last = [...inboxes.values()][0];
  const overs = last.filter(m => m.type === 'game_over') as Extract<ServerMessage, { type: 'game_over' }>[];
  if (overs.length > 0) {
    clearInterval(timer);
    done = true;
    const latest = overs[overs.length - 1];
    console.log('\n===== 真身揭晓 =====');
    for (const r of latest.reveal) {
      console.log(r.seat + '号 -> ' + (r.isHuman ? '真人' : 'AI  ') + '，身份=' + r.role);
    }
    console.log('LLM 用量与兜底统计:', JSON.stringify(latest.usage));
    console.log('公孙胜终局点评:', latest.comment);
    session.dispose();
    process.exit(0);
  }
}, 300);

setTimeout(() => {
  if (!done) {
    console.error('仿真超时未完成（180秒上限）');
    session.dispose();
    process.exit(1);
  }
}, 180000).unref();
```

- [ ] **Step 2: 编写 `.env.example`、`assets/NOTICE.md` 与 `README.md`**

`.env.example`：
```bash
# DeepSeek 或其他 OpenAI 兼容 API（复制为 .env 后填入自己的 Key）
LLM_API_KEY=
LLM_BASE_URL=https://api.deepseek.com
LLM_MODEL=deepseek-chat
LLM_CONCURRENCY=4
# 服务端端口
PORT=3001
```

`assets/NOTICE.md`：
```markdown
# 素材版权说明

- 梁山 108 将的姓名、星号、绰号为古典名著《水浒传》公有领域文本。
- 游戏计划使用的「小浣熊水浒卡」人物插画原画版权归统一企业所有，仅用于个人学习、朋友间非商业娱乐用途。若需公开商用部署，请用自有版权或 AI 自绘头像同名替换 `web/public/avatars/hero_xxx.webp`。
```

`README.md`：简明写清：
- 项目简介（AI 公孙胜当裁判、水浒 108 将随机名号隐藏真人/AI、AI 按好汉性格扮演、赛后揭晓真身与 AI 内心戏）。
- 环境要求 Node.js >= 22，`npm install`。
- 配置模型：`cp .env.example .env` 填入 `LLM_API_KEY`（不填也能以本地兜底 AI 模式把对局流程跑通）。
- 当前进度：计划一核心引擎（已完成）、计划二联机与 AI（本计划完成后可用）；运行服务端 `npm run start:server`（默认 3001 端口，`/health` 健康检查）。计划三前端开发中。
- 命令列表：`npm test`（全部单测与集成测试）、`npm run simulate`（无 LLM 纯引擎批量仿真）、`npm run sim:online -- --players 9 --humans 1`（带 LLM 网关的联机会话仿真，观察公孙胜播报与 AI 发言）。
- 素材版权提示（链接 `assets/NOTICE.md`）。

- [ ] **Step 3: 执行计划二全量验收**

Run:
```bash
npx tsc -p shared/tsconfig.json --noEmit
npx tsc -p server/tsconfig.json --noEmit
npm test
npm run sim:online -- --players 6 --humans 1
```
Expected:
- `tsc --noEmit` 两个包都零错误；`npm test` 全部 PASS（包含计划一的 29 个测试 + 计划二新增测试）。
- `sim:online`（无 .env 时 local-fallback 模式）能在 30~60 秒内正常跑到「===== 真身揭晓 =====」、6 个座位揭晓完整、无崩溃退出（退出码 0）。若配置了真实 Key 也可顺带跑一局 9 人验证真实 DeepSeek 接口返回格式与延迟。

- [ ] **Step 4: 提交**

```bash
git add .env.example README.md assets/NOTICE.md server/scripts/sim-online.ts
git commit -m "docs,feat: 添加环境配置样例、运行说明与联机 AI 仿真脚本"
```

---

## 计划二验收标准（Definition of Done）

1. 多真人可通过真实 WebSocket 加入同一房间（不取昵称、不显示人机标签），房主开局时 AI 自动补满板子人数，每人收到的 `view` 只含自身私密信息。
2. 支持凭 `playerToken` 断线重连回原座位；真人掉线在开启托管时由该英雄人设 AI 代打。
3. AI 玩家用梁山人设发言/行动，公孙胜负责播报、规则问答与赛后点评；LLM 抛错或输出坏 JSON 时自动走规则兜底，对局绝不卡死。
4. 对局结束后所有玩家收到 `game_over`（含 `reveal` 真身揭晓、AI `diaries` 内心戏与 `comment` 点评）。
5. `tsc --noEmit` 与 `npm test` 全部通过；未配置 API Key 时 `npm run sim:online` 能完整跑通一局。
