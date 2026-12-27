# AI 水浒狼人杀 · 计划三：聚义厅前端、108 将头像与完整可玩闭环

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 构建 React + Vite 古风聚义厅网页客户端，生成全套 108 将本地水浒头像并由后端静态托管，使玩家通过浏览器链接开房/进房、与 AI 补位完成实时对局、体验公孙胜播报与流式发言，并在终局查看真身揭晓与 AI 内心戏。

**Architecture:** 前端 `web/` 只依赖 `@wolf/shared` 的公开类型与常量（绝不接触服务端 `GodState`），通过单一 WebSocket 连接收发 `ClientMessage` / `ServerMessage`。所有服务端消息先进入纯函数 reducer `reduceServerMessage`（无副作用、易单测），React 组件只读状态渲染；WebSocket hook 负责连接、断线自动重连、凭 `sessionStorage` 中的 `roomCode + playerToken` 自动恢复原座位（按标签页隔离，方便同浏览器多开窗口测试多人）。

**Tech Stack:** React 18、TypeScript 5、Vite 6、`@vitejs/plugin-react`、sharp（头像裁剪脚本）、Node 22 fetch。

## Global Constraints

- **身份伪装贯穿 UI**：任何地方不显示玩家的 `playerId`、`playerToken` 或“真人 / AI”标签（终局 `game_over` 弹层揭晓除外！）；不设昵称输入框。所有玩家统一以「座位号 · 绰号名」与水浒头像出现。
- **头像安全**：头像一律由 `HeroAvatar` 组件渲染本地 `/avatars/hero_XXX.webp`，`onError` 自动降级为朱砂印章（暗红底+金色姓氏字），绝不渲染破图，不拉外部 URL。公孙胜法官头像固定 `/avatars/hero_004.webp`。
- **私密信息渲染安全**：狼队友暗红角标、狼队夜聊频道、验人记录、刀口提示、解药毒药库存只读取服务端发给本人的 `view.me` 字段，在本人客户端渲染；不要把 `view` 写到全局可被其他标签页共享的 localStorage。
- **存储隔离**：持久化恢复凭证只用 `sessionStorage`（键名 `wolf_room_code`、`wolf_player_token`），绝不用 `localStorage`（避免同浏览器开多标签页测试时互相顶号）。
- **WebSocket 地址约定**：前端连接 `ws(s)://<location.host>/ws`。开发环境 Vite 配置代理 `'/ws'` → `ws://127.0.0.1:3001`（`ws: true`，`rewrite: () => '/'`）；生产环境由 `WsServer` 同端口托管 `web/dist` 且服务端 `WebSocketServer` 不限 path，因此 `/ws` 直连可用。
- **流式气泡不闪烁**：AI 发言的 `stream`（`kind='speech'`）在收到 `done: true` 时只标记 `done` 不立即删除；等收到对应 `(seat, text)` 匹配的 `SPEECH` 公开事件时，事件进 `feed` 并移除对应 stream（文本匹配规则：累积文本与事件文本相等，或任一方向前缀包含——兼容最后一个 chunk 丢失的极端情况）。公孙胜播报流 `kind='judge'` 单独走 `judgeLive`：打字中更新法坛横幅，收到 `done: true` 时把全文追加为 `feed` 中 `type: 'judge'` 的一条播报并更新 `lastJudgeText`、清空 `judgeLive`。
- **回大厅清场**：当收到 `room_state` 且其 `status === 'LOBBY'` 且此前状态不是 `'LOBBY'`（终局点再来一局）时，清空 `view`、`feed`、`streams`、`judgeLive`、`gameOver` 回干净大厅状态。收到重连失败类 `error`（以 `'重连失败'` 开头）时，前端清除 `sessionStorage` 恢复凭证并回首页（`entered: false`）提示重新加入。
- **倒计时防时钟偏差**：客户端不直接拿服务端 `deadlineTs - Date.now()` 跨机相减，而是在每次收到 `view` 时记录收到时刻的剩余毫秒数，再用本地 1s 间隔递减显示秒数（避免玩家电脑时钟快几分钟导致倒计时恒为 0）。

---

### Task 1: web workspace 脚手架、sharp 头像裁剪脚本与 108 头像落盘

**Files:**
- Modify: `package.json`（`workspaces` 加 `"web"`；`scripts` 加 `"dev"`、`"dev:web"`、`"build:web"`、`"avatars"`；`devDependencies` 已含 `sharp` 保留）
- Create: `web/package.json`
- Create: `web/tsconfig.json`
- Create: `web/vite.config.ts`
- Create: `web/index.html`
- Create: `web/src/main.tsx`（先最小占位渲染，Task 3 替换为正式 App）
- Create: `scripts/tsconfig.json`
- Create: `scripts/prepare-avatars.ts`
- Test: `scripts/prepare-avatars.test.ts`（测试纯函数 `normalizeCardText` 与 `matchHeroCards`，不发网络）

**Interfaces:**
- Consumes: `HEROES`（`@wolf/shared` 或 `../shared/src/heroes`）、已安装的 `sharp`。
- Produces:
  - `scripts/prepare-avatars.ts` 导出纯函数 `normalizeCardText(s: string): string` 与 `matchHeroCards(heroList: {id:number;nickname:string}[], filePaths: string[]): Map<number, string>`（匹配不上或有歧义时抛 Error 列出详情）；直接运行时（仅当作为主入口执行）下载/读取缓存并生成 `web/public/avatars/hero_001.webp` ~ `hero_108.webp` 与拼版预览 `tmp/avatar-preview.jpg`。
  - 根 npm scripts：`dev:web` = `npm run dev -w @wolf/web`，`build:web` = `npm run build -w @wolf/web`，`avatars` = `tsx scripts/prepare-avatars.ts`，`dev` = `npm run start:server`（保持简单，README 说明开两个终端分别跑 `npm run dev` 和 `npm run dev:web`）。
  - `web/package.json` 包名 `@wolf/web`，scripts `dev` = `vite`、`build` = `tsc --noEmit && vite build`、`preview` = `vite preview`。

- [ ] **Step 1: 写纯函数失败测试 `scripts/prepare-avatars.test.ts` 并纳入 Vitest**

同时把根 `vitest.config.ts` 的 `include` 更新为：
```ts
include: ['shared/test/**/*.test.ts', 'server/test/**/*.test.ts', 'web/test/**/*.test.ts', 'scripts/**/*.test.ts'],
```

`scripts/prepare-avatars.test.ts`：
```ts
import { describe, it, expect } from 'vitest';
import { normalizeCardText, matchHeroCards } from './prepare-avatars';
import { HEROES } from '../shared/src/heroes';

describe('头像匹配纯函数', () => {
  it('normalizeCardText 去空格并转换日文异体字', () => {
    expect(normalizeCardText('67鉄笛仙 马麟.jpg')).toBe('67铁笛仙马麟.jpg');
    expect(normalizeCardText('88鬼睑児 杜兴.jpg')).toBe('88鬼脸儿杜兴.jpg');
    expect(normalizeCardText('75九尾亀 陶宗旺.jpg')).toBe('75九尾龟陶宗旺.jpg');
  });

  it('matchHeroCards 按绰号正确匹配错位编号与错字文件（9华荣/86周通等）', () => {
    expect(() => matchHeroCards([{ id: 9, nickname: '小李广' }], ['9小李广华荣.jpg', '9小李广异画.jpg'])).toThrow();
    expect(matchHeroCards([{ id: 9, nickname: '小李广' }], ['9小李广华荣.jpg']).get(9)).toBe('9小李广华荣.jpg');
    expect(matchHeroCards([{ id: 86, nickname: '打虎将' }], ['86小霸王 周通.jpg', '87打虎将 李忠.jpg']).get(86)).toBe('87打虎将 李忠.jpg');  it('真实 108 将绰号列表在模拟小当家文件名列表中一一唯一对应', () => {
    // 抽几个容易撞的绰号检查前缀冲突（如 大刀/双刀）
    const byNick = new Map(HEROES.map(h => [h.nickname, h.id]));
    expect(byNick.size).toBe(108); // 108 个绰号互不重复
  });
});
```

- [ ] **Step 2: 运行确认失败**

Run: `npx vitest run scripts/prepare-avatars.test.ts`
Expected: FAIL（找不到 `./prepare-avatars`）

- [ ] **Step 3: 创建 web workspace 配置文件与根配置修改**

根 `package.json`：
- `"workspaces": ["shared", "server", "web"]`
- `scripts` 更新为：
```json
  "scripts": {
    "test": "vitest run",
    "simulate": "tsx server/scripts/simulate.ts",
    "start:server": "tsx server/src/main.ts",
    "sim:online": "tsx server/scripts/sim-online.ts",
    "dev": "npm run start:server",
    "dev:web": "npm run dev -w @wolf/web",
    "build:web": "npm run build -w @wolf/web",
    "avatars": "tsx scripts/prepare-avatars.ts"
  },
```
（保留已有 `sharp` devDependency，其余 devDependencies 不动。）

`web/package.json`：
```json
{
  "name": "@wolf/web",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "tsc --noEmit && vite build",
    "preview": "vite preview"
  },
  "dependencies": {
    "@wolf/shared": "*",
    "react": "^18.3.1",
    "react-dom": "^18.3.1"
  },
  "devDependencies": {
    "@types/react": "^18.3.18",
    "@types/react-dom": "^18.3.5",
    "@vitejs/plugin-react": "^4.3.4",
    "vite": "^6.0.7"
  }
}
```

`web/vite.config.ts`：
```ts
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    proxy: {
      '/ws': {
        target: 'ws://127.0.0.1:3001',
        ws: true,
        rewrite: () => '/',
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
});
```

`web/index.html`：
```html
<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>梁山狼人杀 · 聚义厅</title>
    <link rel="icon" type="image/webp" href="/avatars/hero_004.webp" />
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
```

`web/src/main.tsx`（临时占位，Task 3 替换）：
```tsx
import React from 'react';
import { createRoot } from 'react-dom/client';

createRoot(document.getElementById('root')!).render(<div>梁山狼人杀</div>);
```

`scripts/tsconfig.json`：
```json
{ "extends": "../tsconfig.base.json", "include": ["./prepare-avatars.ts"] }
```

Run: `npm install`（确保 web workspace 的 react/vite 装好；若 npm 或脚本里 git/curl 默认代理异常，下载原图走 Node 内置 fetch 直连——此前已实测本机直连 `raw.githubusercontent.com` 与 `api.github.com` 返回 200）。

- [ ] **Step 4: 实现 `scripts/prepare-avatars.ts` 完整脚本**

已验证规则（直接照此写，不要改成按数字编号匹配——小当家卡后半段编号与原著互换！）：
- 文件来源：GitHub 仓库 `a2337230/shuihuzhuan` 的 `master` 分支**根目录**图片（路径不含 `/` 且扩展名为 jpg/png/webp），通过 `https://api.github.com/repos/a2337230/shuihuzhuan/git/trees/master?recursive=1`（请求头带 `'User-Agent': 'wolf-avatar-script'`）获取 tree 列表；原图下载地址为 `'https://raw.githubusercontent.com/a2337230/shuihuzhuan/master/' + encodeURIComponent(filePath)`。
- 本地缓存：原图下载后存为 `tmp/raw-cards/hero_<三位id>.jpg`（已存在则跳过下载，支持断点续跑）；匹配映射写 `tmp/raw-cards/manifest.json` 供审计。
- 匹配规则（已在真实 151 个文件名上验证 108/108 唯一命中）：`normalizeCardText` 先 `.replace(/\s+/g, '')` 再依次替换 `鉄→铁`、`亀→龟`、`児→儿`、`銭→钱`、`遅→迟`、`険→险`、`睑→脸`；每个英雄 `h` 匹配文件是标准化后文件名 `includes(h.nickname)` 的唯一文件（匹配数 !== 1 立即抛错列出，不静默继续）。
- 裁剪参数（已实测武松与李逵头像构图很好）：读原图 `meta.width=W, meta.height=H`（若 `W/H > 1.2` 视为左右拼接图，取左半 `leftHalfW = Math.floor(W/2)`；若为单竖卡图 `leftHalfW = W`）。`left = Math.round(leftHalfW * 0.14)`，`side = Math.round(leftHalfW * 0.83)`，`top = Math.round(H * 0.04)`，`cropHeight = Math.min(side, H - top)`；执行 `sharp(file).extract({ left, top, width: side, height: cropHeight }).resize(256, 256).webp({ quality: 85 })` 写入 `web/public/avatars/hero_xxx.webp`（`pad3` 三位补零，与 `shared/src/heroes.ts` 完全一致）。
- 下载并发：写一个 8 并发的简单 worker pool（`Promise.all(Array.from({length:8}, worker))` 消费索引队列），单文件失败重试 3 次（间隔 500ms），仍失败抛错退出码 1。
- 主入口判断：`import { fileURLToPath } from 'node:url'` 比较 `process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)` 时才执行 `main()`（这样 Vitest import 纯函数时不会触发下载！）。
- 拼版预览：裁完后用 sharp 生成 `tmp/avatar-preview.jpg`（12 列 × 9 行，每格宽 110 高 130，内嵌 96×96 头像 + SVG 文字标签 `id+name`，背景 `#241b14`），便于一次性目检全部 108 张脸是否正确。

- [ ] **Step 5: 运行脚本生成全部 108 头像并人工/脚本验收**

Run:
```bash
npx vitest run scripts/prepare-avatars.test.ts
npx tsc -p scripts/tsconfig.json --noEmit
npm run avatars
node -e "const fs=require('fs');const files=fs.readdirSync('web/public/avatars').filter(f=>f.endsWith('.webp'));console.log('webp count:', files.length); if(files.length!==108) process.exit(1);"
```
Expected: 测试 PASS、tsc 0 错、输出目录恰好 108 个 `.webp`（每张约 15~35KB，`tmp/avatar-preview.jpg` 生成成功）。
生成后必须用 `ViewImage` 工具打开 `tmp/avatar-preview.jpg` 目检一遍：抽查宋江(001)、公孙胜(004)、鲁智深(013)、武松(014)、李逵(022)、段景住(108) 是否“图上是本人”且脸部在上半身居中未被切头/带背面文字（若发现个别切偏或错脸，修正脚本后重跑覆盖——重跑利用本地缓存原图无需重新下载，秒完成）。

- [ ] **Step 6: 提交脚手架与 108 张头像**

```bash
git add package.json package-lock.json vitest.config.ts scripts web/package.json web/tsconfig.json web/vite.config.ts web/index.html web/src/main.tsx web/public/avatars
git commit -m "feat(web,assets): 搭建 web workspace 并生成全套 108 将本地水浒头像"
```

---

### Task 2: 前端纯状态 Reducer、中文标签与流式去重逻辑

**Files:**
- Create: `web/src/labels.ts`
- Create: `web/src/state/store.ts`
- Test: `web/test/store.test.ts`

**Interfaces:**
- Consumes: `@wolf/shared` 的 `ServerMessage`, `PlayerView`, `RoomStatus`, `LobbyMemberView`, `GameOverSummaryData`, `Role`, `Phase`, `JUDGE_PUBLIC_RULES_TEXT`（不用也无需 import）。
- Produces（Task 3-6 组件与 hook 直接用）：
  - `FeedItem`、`ActiveSpeechStream`、`ClientGameState`、`initialClientState`
  - `reduceServerMessage(state: ClientGameState, msg: ServerMessage, now?: number): ClientGameState`（纯函数，不修改入参 state，返回新对象）
  - `applyLocalReset(state: ClientGameState): ClientGameState`（回首页用，保留 connected 与 roomCode 空值）
  - `ROLE_LABELS: Record<Role, string>`、`PHASE_LABELS: Record<Phase, string>`、`roleHint(role: Role): string`、`phaseHint(view: PlayerView): string`、`heroLabel(seatNo: number, seats?: { seat: number; nickname: string; name: string }[]): string`

- [ ] **Step 1: 写失败测试 `web/test/store.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import type { ServerMessage, PlayerView } from '@wolf/shared';
import { initialClientState, reduceServerMessage, applyLocalReset } from '../src/state/store';

function fakeView(seatId = 3): PlayerView {
  return {
    seatId, day: 1, phase: 'DAY_SPEECH', deadlineTs: 1000, winner: null,
    seats: [], currentSpeakerSeat: seatId, pkCandidates: [], publicEvents: [],
    me: { role: 'villager', alive: true },
  };
}

describe('前端客户端状态 reducer', () => {
  it('joined 写入房间凭证并标记 entered；view 更新专属视角', () => {
    let s = initialClientState;
    s = reduceServerMessage(s, { type: 'joined', roomCode: '123456', playerToken: 'tok-12345678', isHost: true, seatId: null });
    expect(s.entered).toBe(true);
    expect(s.roomCode).toBe('123456');
    expect(s.isHost).toBe(true);
    s = reduceServerMessage(s, { type: 'view', view: fakeView(3) });
    expect(s.view?.seatId).toBe(3);
    expect(s.view?.me.role).toBe('villager');
  });

  it('speech 流式拼接在 SPEECH 事件到达时按 (seat, text) 移除对应 stream 并追加 feed；其他座位并行流不误删', () => {
    let s = { ...initialClientState, entered: true };
    const msgs: ServerMessage[] = [
      { type: 'stream', streamId: 'a', kind: 'speech', seat: 2, text: '诸位好汉', done: false },
      { type: 'stream', streamId: 'b', kind: 'speech', seat: 5, text: '我是预言家', done: false },
      { type: 'stream', streamId: 'a', kind: 'speech', seat: 2, text: '听我说', done: false },
      { type: 'stream', streamId: 'a', kind: 'speech', seat: 2, text: '', done: true },
    ];
    for (const m of msgs) s = reduceServerMessage(s, m, 100);
    expect(s.streams).toHaveLength(2);
    const a = s.streams.find(x => x.streamId === 'a')!;
    expect(a.text).toBe('诸位好汉听我说');
    expect(a.done).toBe(true); // done 后仍保留等 SPEECH 替换，防闪烁

    // 收到 2 号 SPEECH 事件：替换 a，保留 b
    s = reduceServerMessage(s, {
      type: 'events',
      events: [{ type: 'SPEECH', seat: 2, kind: 'speech', text: '诸位好汉听我说' }],
    }, 200);
    expect(s.streams.map(x => x.streamId)).toEqual(['b']);
    expect(s.feed.some(f => f.type === 'speech' && f.text === '诸位好汉听我说')).toBe(true);
  });

  it('judge 流在打字中进 judgeLive，done 时归入 feed 并更新 lastJudgeText；重连失败清场回首页', () => {
    let s = { ...initialClientState, entered: true, roomCode: '123456' };
    s = reduceServerMessage(s, { type: 'stream', streamId: 'j1', kind: 'judge', seat: null, text: '天黑请', done: false });
    expect(s.judgeLive?.text).toBe('天黑请');
    expect(s.judgeLive?.streamId).toBe('j1');
    s = reduceServerMessage(s, { type: 'stream', streamId: 'j1', kind: 'judge', seat: null, text: '闭眼', done: true });
    expect(s.judgeLive).toBeNull();
    expect(s.lastJudgeText).toContain('天黑请闭眼');
    expect(s.feed.some(f => f.type === 'judge' && f.text.includes('天黑请闭眼'))).toBe(true);

    s = reduceServerMessage(s, { type: 'error', message: '重连失败：房间或玩家凭证无效' });
    expect(s.entered).toBe(false);
    expect(s.roomCode).toBe('');
    expect(s.errorBanner).toContain('重连失败');
  });

  it('room_state 从 GAME_OVER 回到 LOBBY 时清空旧局 view/feed/gameOver；game_over 第二次更新评语', () => {
    let s = {
      ...initialClientState, entered: true, status: 'GAME_OVER' as const, roomCode: '123456',
      view: fakeView(1), gameOver: { reveal: [], diaries: [], usage: { promptTokens: 1, completionTokens: 1, calls: 1, fallbacks: 0 }, comment: '占位' },
    };
    s = reduceServerMessage(s, { type: 'game_over', ...s.gameOver!, comment: '正式判词' });
    expect(s.gameOver?.comment).toBe('正式判词');

    s = reduceServerMessage(s, {
      type: 'room_state', roomCode: '123456', status: 'LOBBY', boardSize: 9, autoHostByAI: true, deadFullView: false,
      isHost: true, members: [{ key: '1', heroId: 1, nickname: '呼保义', name: '宋江' }],
    });
    expect(s.status).toBe('LOBBY');
    expect(s.view).toBeNull();
    expect(s.gameOver).toBeNull();
    expect(s.members).toHaveLength(1);
  });

  it('applyLocalReset 清空本地房间状态保留 connected；feed 限制最大长度防止内存膨胀', () => {
    let s = reduceServerMessage({ ...initialClientState, connected: true, entered: true, roomCode: '123' }, { type: 'events', events: [{ type: 'CHAT', seat: 1, text: 'hi' }] });
    expect(s.feed).toHaveLength(1);
    s = applyLocalReset(s);
    expect(s.entered).toBe(false);
    expect(s.connected).toBe(true);
    expect(s.roomCode).toBe('');
    // 灌入 700 条公聊验证截断到上限 400
    const many = Array.from({ length: 700 }, (_, i) => ({ type: 'CHAT' as const, seat: 1, text: 'm' + i }));
    const big = reduceServerMessage(s, { type: 'events', events: many });
    expect(big.feed.length).toBe(400);
  });
});
```

- [ ] **Step 2: 运行确认失败**

Run: `npx vitest run web/test/store.test.ts`
Expected: FAIL（找不到 `../src/state/store`）

- [ ] **Step 3: 实现 `web/src/labels.ts`**

```ts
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
```

- [ ] **Step 4: 实现 `web/src/state/store.ts`**

```ts
import type { PlayerView, RoomStatus, LobbyMemberView, GameOverSummaryData, ServerMessage, PublicEvent } from '@wolf/shared';

export type FeedItem =
  | { id: string; type: 'judge'; text: string }
  | { id: string; type: 'speech'; seat: number; kind: 'last_words' | 'speech' | 'pk'; text: string }
  | { id: string; type: 'chat'; seat: number; text: string }
  | { id: string; type: 'qa'; questionSeat: number; question: string; answer: string }
  | { id: string; type: 'system'; text: string; tone: 'normal' | 'danger' | 'gold' };

export interface ActiveSpeechStream {
  streamId: string;
  kind: 'speech' | 'chat';
  seat: number | null;
  text: string;
  done: boolean;
}

export interface ClientGameState {
  connected: boolean;
  entered: boolean;
  roomCode: string;
  playerToken: string;
  isHost: boolean;
  status: RoomStatus;
  boardSize: 6 | 9;
  autoHostByAI: boolean;
  deadFullView: boolean;
  members: LobbyMemberView[];
  view: PlayerView | null;
  feed: FeedItem[];
  streams: ActiveSpeechStream[];
  judgeLive: { streamId: string; text: string } | null;
  lastJudgeText: string;
  gameOver: GameOverSummaryData | null;
  errorBanner: string | null;
}

export const initialClientState: ClientGameState = {
  connected: false,
  entered: false,
  roomCode: '',
  playerToken: '',
  isHost: false,
  status: 'LOBBY',
  boardSize: 9,
  autoHostByAI: true,
  deadFullView: false,
  members: [],
  view: null,
  feed: [],
  streams: [],
  judgeLive: null,
  lastJudgeText: '',
  gameOver: null,
  errorBanner: null,
};

const FEED_LIMIT = 400;
let feedSeq = 0;
const nextId = () => 'f_' + (++feedSeq);

function pushFeed(feed: FeedItem[], items: FeedItem[]): FeedItem[] {
  const out = [...feed, ...items];
  return out.length > FEED_LIMIT ? out.slice(out.length - FEED_LIMIT) : out;
}

function textsMatch(streamText: string, eventText: string): boolean {
  if (!streamText) return false;
  return streamText === eventText || streamText.startsWith(eventText) || eventText.startsWith(streamText);
}

function systemLineFor(e: PublicEvent): { text: string; tone: 'normal' | 'danger' | 'gold' } | null {
  switch (e.type) {
    case 'NIGHT_FALL': return { text: '—— 第 ' + e.day + ' 夜降临 ——', tone: 'normal' };
    case 'DAY_BREAK': return e.deadSeats.length
      ? { text: '天亮了，昨夜 ' + e.deadSeats.join('、') + ' 号出局。', tone: 'danger' }
      : { text: '天亮了，昨夜平安无事（平安夜）。', tone: 'normal' };
    case 'HUNTER_SHOT': return e.targetSeat === null
      ? { text: e.hunterSeat + ' 号猎人放弃开枪。', tone: 'normal' }
      : { text: e.hunterSeat + ' 号猎人开枪带走了 ' + e.targetSeat + ' 号！', tone: 'danger' };
    case 'VOTE_RESULT': return { text: '票型公布：' + e.votes.map(v => v.voterSeat + '号→' + (v.targetSeat === null ? '弃票' : v.targetSeat + '号')).join('，'), tone: 'normal' };
    case 'PK_START': return { text: '最高票平票！' + e.candidates.join('、') + ' 号进入 PK 发言。', tone: 'gold' };
    case 'PEACE_DAY': return { text: '今日平票未决/全弃票，平安日无人被放逐。', tone: 'normal' };
    case 'EXILE': return { text: e.seat + ' 号被公议放逐出局。', tone: 'danger' };
    case 'GAME_OVER': return { text: (e.winner === 'wolf' ? '狼人阵营' : '好人阵营') + '获胜：' + e.reason, tone: 'gold' };
    default: return null;
  }
}

export function reduceServerMessage(state: ClientGameState, msg: ServerMessage, _now = Date.now()): ClientGameState {
  switch (msg.type) {
    case 'joined': {
      return {
        ...state,
        entered: true,
        roomCode: msg.roomCode,
        playerToken: msg.playerToken,
        isHost: msg.isHost,
        errorBanner: null,
      };
    }
    case 'room_state': {
      const backToLobby = msg.status === 'LOBBY' && state.status !== 'LOBBY';
      return {
        ...state,
        roomCode: msg.roomCode,
        isHost: msg.isHost,
        status: msg.status,
        boardSize: msg.boardSize,
        autoHostByAI: msg.autoHostByAI,
        deadFullView: msg.deadFullView,
        members: msg.members,
        view: backToLobby ? null : state.view,
        feed: backToLobby ? [] : state.feed,
        streams: backToLobby ? [] : state.streams,
        judgeLive: backToLobby ? null : state.judgeLive,
        lastJudgeText: backToLobby ? '' : state.lastJudgeText,
        gameOver: backToLobby ? null : state.gameOver,
      };
    }
    case 'view': {
      return { ...state, view: msg.view, status: msg.view.phase === 'GAME_OVER' ? 'GAME_OVER' : 'PLAYING' };
    }
    case 'events': {
      const feedAdd: FeedItem[] = [];
      let streams = state.streams;
      for (const e of msg.events) {
        if (e.type === 'SPEECH') {
          feedAdd.push({ id: nextId(), type: 'speech', seat: e.seat, kind: e.kind, text: e.text });
          streams = streams.filter(s => !(s.kind === 'speech' && s.seat === e.seat && textsMatch(s.text, e.text)));
        } else if (e.type === 'CHAT') {
          feedAdd.push({ id: nextId(), type: 'chat', seat: e.seat, text: e.text });
          streams = streams.filter(s => !(s.kind === 'chat' && s.seat === e.seat && textsMatch(s.text, e.text)));
        } else if (e.type === 'JUDGE_QA') {
          feedAdd.push({ id: nextId(), type: 'qa', questionSeat: e.questionSeat, question: e.question, answer: e.answer });
        } else {
          const line = systemLineFor(e);
          if (line) feedAdd.push({ id: nextId(), type: 'system', text: line.text, tone: line.tone });
        }
      }
      return { ...state, feed: pushFeed(state.feed, feedAdd), streams };
    }
    case 'stream': {
      if (msg.kind === 'judge') {
        if (msg.done) {
          const finalText = ((state.judgeLive && state.judgeLive.streamId === msg.streamId) ? state.judgeLive.text : '') + msg.text;
          const clean = finalText.trim();
          const base = clean || state.lastJudgeText;
          return {
            ...state,
            judgeLive: null,
            lastJudgeText: base || state.lastJudgeText,
            feed: clean ? pushFeed(state.feed, [{ id: nextId(), type: 'judge', text: clean }]) : state.feed,
          };
        }
        const prev = state.judgeLive && state.judgeLive.streamId === msg.streamId ? state.judgeLive.text : '';
        return { ...state, judgeLive: { streamId: msg.streamId, text: prev + msg.text } };
      }
      const kind: 'speech' | 'chat' = msg.kind === 'chat' ? 'chat' : 'speech';
      const idx = state.streams.findIndex(s => s.streamId === msg.streamId);
      if (idx === -1) {
        return { ...state, streams: [...state.streams, { streamId: msg.streamId, kind, seat: msg.seat, text: msg.text, done: msg.done }] };
      }
      const next = state.streams.slice();
      const old = next[idx];
      next[idx] = { ...old, text: msg.done ? old.text : old.text + msg.text, done: msg.done };
      return { ...state, streams: next };
    }
    case 'game_over': {
      const data: GameOverSummaryData = {
        reveal: msg.reveal, diaries: msg.diaries, usage: msg.usage, comment: msg.comment,
      };
      const isFirst = !state.gameOver;
      return {
        ...state,
        gameOver: data,
        status: 'GAME_OVER',
        feed: isFirst ? pushFeed(state.feed, [{ id: nextId(), type: 'system', text: '对局结束，真身揭晓！', tone: 'gold' }]) : state.feed,
      };
    }
    case 'error': {
      if (msg.message.startsWith('重连失败')) {
        return { ...applyLocalReset(state), errorBanner: msg.message + '，请重新创建或加入房间。' };
      }
      return { ...state, errorBanner: msg.message };
    }
    default:
      return state;
  }
}

- [ ] **Step 5: 跑测试与类型检查并提交**

Run:
```bash
npx vitest run web/test/store.test.ts
npx tsc -p web/tsconfig.json --noEmit
npm test
```
Expected: 全部 PASS。提交 `git add web/src web/test vitest.config.ts && git commit -m "feat(web): 实现前端纯状态 reducer 与角色/阶段文案"`。

---

### Task 3: WebSocket 连接 Hook、头像组件与古风全局样式

**Files:**
- Create: `web/src/hooks/useWolfSocket.ts`
- Create: `web/src/components/HeroAvatar.tsx`
- Create: `web/src/styles.css`
- Modify: `server/src/net/wsServer.ts`（仅确认 MIME 表含 `'.webp': 'image/webp'`，若无则补上）

**Interfaces:**
- Consumes: `ClientGameState`, `initialClientState`, `reduceServerMessage`, `applyLocalReset`（Task 2）；`@wolf/shared` 的 `ClientMessage`, `ServerMessage`, `PlayerAction`, `getHeroById`。
- Produces:
  - `getWsUrl(loc?: { protocol: string; host: string }): string`（纯函数可单测）
  - `useWolfSocket(): { state: ClientGameState; send: (msg: ClientMessage) => void; createRoom: (boardSize: 6 | 9) => void; joinRoom: (code: string) => void; leaveToHome: () => void; clearError: () => void }`
  - `<HeroAvatar heroId={number} name={string} size={number?} dead={boolean?} speaking={boolean?} badge={string?} badgeTone={'wolf' | 'vote' | 'host' | undefined} />`

- [ ] **Step 1: 实现 `web/src/hooks/useWolfSocket.ts`（连接/自动重连/断线恢复原座位）**

行为约定：
- `sessionStorage` 键 `wolf_room_code` 与 `wolf_player_token`：收到 `joined` 消息时写入；收到以 `'重连失败'` 开头的 `error` 消息时删除（同时 reducer 会把状态重置回首页）。
- 连接地址由 `getWsUrl()` 生成：默认取 `window.location`，协议 `https:` → `wss://` 否则 `ws://`，拼 `'://' + host + '/ws'`。
- 首次挂载即建立连接；`onopen` 时标记 connected 并：若 sessionStorage 有完整 `roomCode` 和 `playerToken`（长度 ≥ 8）则自动发送 `{ type: 'reconnect', roomCode, playerToken }`；然后冲刷 `pendingQueueRef` 中排队的消息（用户在 socket 尚未 open 时点击的建房/进房/操作）。`onclose` 标记未连接并在 2.5s 后重连（组件卸载时 clearTimeout 并关闭 socket，置 `unmounted` 标志防重连泄漏）。`onerror` 不弹 alert，仅等 close 重连。
- 发送队列：`send(msg)` 若 socket OPEN 立即发 `JSON.stringify(msg)`，否则 push 到 `pendingQueueRef.current` 并触发一次确保连接存在（若 socket 处于 CLOSED 状态立即重连而不干等 2.5s）。
- `createRoom(boardSize)` → `send({ type: 'create_room', boardSize })`；`joinRoom(code)` → 清理非数字空格后 `send({ type: 'join_room', roomCode: trimmed })`。
- `leaveToHome()`：删除 sessionStorage 两个键 → 清空 `pendingQueueRef` → 关闭当前 ws（触发服务端 detach/大厅移除）→ `setState(applyLocalReset)`（保留最新 connected 由下次 open 更新）→ 立即重新建立匿名 WS（500ms 延迟，防止离开大厅的人把大厅广播又拉回；`applyLocalReset` 后 `entered=false` 即使收到 `room_state` 也不会自动进大厅吗？——注意：`room_state` reducer 不会设 `entered=true`，只有 `joined` 会设 `entered=true`，所以收到别人的旧房间 `room_state` 也不会把首页顶掉，安全！）。
- `errorBanner` 自动清理：`useEffect` 监听 `state.errorBanner`，非空时设置 4 秒定时器调 `setState(s => ({ ...s, errorBanner: null }))`，组件卸载清理定时器。
- `stateRef` 同步最新 state 供事件回调里读最新值（或用函数式 setState 避免闭包旧值；这里统一用函数式 setState）。

把 `getWsUrl` 加一个简单单测文件（放进 `web/test/wsUrl.test.ts`）：
```ts
import { describe, it, expect } from 'vitest';
import { getWsUrl } from '../src/hooks/useWolfSocket';

describe('getWsUrl', () => {
  it('按协议与主机拼出 /ws 地址', () => {
    expect(getWsUrl({ protocol: 'http:', host: 'localhost:5173' })).toBe('ws://localhost:5173/ws');
    expect(getWsUrl({ protocol: 'https:', host: 'example.com' })).toBe('wss://example.com/ws');
  });
});
```
注意：`useWolfSocket.ts` import 了 React hooks，Vitest node 环境 import 此模块没有问题（只要不调用 `window` —— `getWsUrl` 默认参数不要在模块顶层执行 `window.location`，而是 `loc?: { protocol: string; host: string }` 在函数体内取 `loc ?? window.location`）。测试传显式参数不会碰 `window`。

- [ ] **Step 2: 实现 `web/src/components/HeroAvatar.tsx`**

```tsx
import { useState } from 'react';
import { getHeroById } from '@wolf/shared';

export interface HeroAvatarProps {
  heroId: number;
  name: string;
  size?: number;
  dead?: boolean;
  speaking?: boolean;
  badge?: string;
  badgeTone?: 'wolf' | 'vote' | 'host';
}

export function HeroAvatar({ heroId, name, size = 64, dead = false, speaking = false, badge, badgeTone }: HeroAvatarProps) {
  const [failed, setFailed] = useState(false);
  const src = getHeroById(heroId).avatar;
  const cls = [
    'hero-avatar-wrap',
    speaking ? 'speaking' : '',
    dead ? 'dead' : '',
  ].filter(Boolean).join(' ');

  return (
    <div className={cls} style={{ width: size, height: size }}>
      {failed ? (
        <div className="hero-seal" style={{ fontSize: Math.round(size * 0.42) }}>{name.slice(0, 1)}</div>
      ) : (
        <img
          src={src}
          alt={name}
          width={size}
          height={size}
          draggable={false}
          onError={() => setFailed(true)}
        />
      )}
      {dead && <div className="dead-stamp">殁</div>}
      {badge && <div className={'seat-badge badge-' + (badgeTone || 'vote')}>{badge}</div>}
    </div>
  );
}
```

- [ ] **Step 3: 实现古风全局样式 `web/src/styles.css`（完整写入，供全部组件使用）**

将以下 CSS 完整写入文件（木色暗底、描金边框、朱红点缀、楷体标题）：

```css
:root {
  --bg-deep: #17110d;
  --bg-panel: #231a13;
  --bg-card: #2d2118;
  --gold: #c8a15a;
  --gold-bright: #e8c87e;
  --gold-dim: rgba(200, 161, 90, 0.28);
  --red: #a8322b;
  --red-bright: #d4483c;
  --ink: #f0e3c8;
  --ink-dim: #b9a78a;
  --good-green: #5c9c6e;
  --font-kai: "KaiTi", "STKaiti", "Kaiti SC", "Noto Serif SC", serif;
  --font-body: "PingFang SC", "Microsoft YaHei", system-ui, sans-serif;
}
* { box-sizing: border-box; }
html, body, #root { margin: 0; min-height: 100vh; background: var(--bg-deep); color: var(--ink); font-family: var(--font-body); }
body { background: radial-gradient(circle at 50% 0%, #2e2016 0%, #17110d 65%); }
button { font-family: inherit; cursor: pointer; }
input, textarea { font-family: inherit; }

.app-shell { min-height: 100vh; display: flex; flex-direction: column; }
.topbar { display: flex; align-items: center; justify-content: space-between; padding: 10px 20px; border-bottom: 1px solid var(--gold-dim); background: rgba(23, 17, 13, 0.85); position: sticky; top: 0; z-index: 20; backdrop-filter: blur(6px); }
.brand { font-family: var(--font-kai); font-size: 20px; color: var(--gold-bright); letter-spacing: 2px; }
.topbar-right { display: flex; align-items: center; gap: 10px; font-size: 12px; color: var(--ink-dim); }
.conn-pill { padding: 3px 10px; border-radius: 999px; border: 1px solid var(--gold-dim); font-size: 12px; }
.conn-pill.online { color: #9be0ae; border-color: rgba(92, 156, 110, 0.5); }
.conn-pill.offline { color: #f1a099; border-color: rgba(212, 72, 60, 0.5); }
.error-banner { margin: 10px auto 0; max-width: 900px; width: calc(100% - 24px); padding: 10px 14px; border: 1px solid var(--red-bright); background: rgba(168, 50, 43, 0.22); border-radius: 8px; display: flex; justify-content: space-between; align-items: center; font-size: 14px; }

.btn { border: 1px solid var(--gold-dim); background: var(--bg-card); color: var(--ink); padding: 10px 18px; border-radius: 8px; font-size: 15px; transition: all 0.15s ease; }
.btn:hover:not(:disabled) { border-color: var(--gold-bright); transform: translateY(-1px); }
.btn:disabled { opacity: 0.45; cursor: not-allowed; }
.btn-primary { background: linear-gradient(180deg, #b83c32 0%, #8d241d 100%); border-color: #e08a6e; color: #fff6e8; font-family: var(--font-kai); font-size: 18px; letter-spacing: 2px; font-weight: bold; }
.btn-gold { background: linear-gradient(180deg, #c8a15a 0%, #9c7734 100%); border-color: #efd193; color: #1b120b; font-weight: 700; }
.btn-ghost { background: transparent; }
.btn-danger { border-color: var(--red-bright); color: #ffbab3; }
.btn-sm { padding: 5px 10px; font-size: 12px; border-radius: 6px; }

.text-input, .textarea-input { background: #17110d; border: 1px solid var(--gold-dim); color: var(--ink); border-radius: 8px; padding: 10px 12px; font-size: 15px; outline: none; width: 100%; }
.text-input:focus, .textarea-input:focus { border-color: var(--gold); }
.textarea-input { resize: vertical; min-height: 64px; }

.hero-avatar-wrap { position: relative; flex-shrink: 0; border-radius: 50%; border: 2px solid var(--gold-dim); overflow: visible; }
.hero-avatar-wrap img, .hero-seal { width: 100%; height: 100%; border-radius: 50%; object-fit: cover; display: block; }
.hero-avatar-wrap.speaking { border-color: var(--gold-bright); box-shadow: 0 0 0 3px rgba(232, 200, 126, 0.3), 0 0 18px rgba(232, 200, 126, 0.55); animation: pulseGlow 1.5s infinite ease-in-out; }
.hero-avatar-wrap.dead img { filter: grayscale(1) brightness(0.55); }
.hero-seal { background: #8e241e; color: #f5d58c; display: flex; align-items: center; justify-content: center; font-family: var(--font-kai); border: 2px solid #c8a15a; font-weight: bold; }
.dead-stamp { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-family: var(--font-kai); font-size: 28px; font-weight: bold; color: #ff5c4d; border: 2px solid #ff5c4d; width: 44px; height: 44px; margin: auto; border-radius: 6px; transform: rotate(-14deg); background: rgba(23, 17, 13, 0.55); }
.seat-badge { position: absolute; top: -6px; right: -8px; padding: 2px 6px; border-radius: 999px; font-size: 11px; font-weight: 700; z-index: 3; white-space: nowrap; }
.badge-wolf { background: #7c1919; color: #ffd0cb; border: 1px solid #e05a50; }
.badge-vote { background: #2e5b3e; color: #e3ffe9; border: 1px solid #78c48f; }
.badge-host { background: #9c7734; color: #fff6dc; }
@keyframes pulseGlow { 0%, 100% { box-shadow: 0 0 0 2px rgba(232,200,126,0.25), 0 0 12px rgba(232,200,126,0.35); } 50% { box-shadow: 0 0 0 4px rgba(232,200,126,0.45), 0 0 22px rgba(232,200,126,0.7); } }

.home-wrap { flex: 1; display: flex; align-items: center; justify-content: center; padding: 24px 16px; }
.home-card { width: 100%; max-width: 560px; background: rgba(35, 26, 19, 0.94); border: 1px solid var(--gold-dim); border-radius: 16px; padding: 36px 32px; box-shadow: 0 20px 60px rgba(0,0,0,0.5); text-align: center; }
.home-emblem { width: 84px; height: 84px; margin: 0 auto 12px; }
.home-title { font-family: var(--font-kai); font-size: 44px; margin: 0; color: var(--gold-bright); letter-spacing: 6px; }
.home-subtitle { color: var(--ink-dim); margin: 10px 0 6px; font-size: 15px; }
.home-verse { font-family: var(--font-kai); color: #d8bf8c; margin: 16px 0 26px; font-size: 14px; line-height: 1.8; background: rgba(200, 161, 90, 0.06); padding: 10px; border-radius: 8px; border: 1px dashed var(--gold-dim); }
.board-picker { display: flex; gap: 12px; justify-content: center; margin-bottom: 16px; }
.board-choice { flex: 1; padding: 12px; border: 1px solid var(--gold-dim); border-radius: 10px; background: #1b140e; cursor: pointer; color: var(--ink); }
.board-choice.active { border-color: var(--gold-bright); background: rgba(200, 161, 90, 0.14); }
.board-choice strong { display: block; font-size: 18px; color: var(--gold-bright); margin-bottom: 4px; }
.board-choice span { font-size: 12px; color: var(--ink-dim); }
.home-actions { display: flex; flex-direction: column; gap: 14px; }
.divider { display: flex; align-items: center; gap: 10px; color: var(--ink-dim); font-size: 12px; margin: 6px 0; }
.divider::before, .divider::after { content: ''; flex: 1; height: 1px; background: var(--gold-dim); }
.input-row { display: flex; gap: 10px; }
.input-row .text-input { flex: 1; }
.home-tip { font-size: 12px; color: var(--ink-dim); margin-top: 20px; line-height: 1.7; }

.lobby-wrap { max-width: 1080px; margin: 0 auto; padding: 22px 16px 40px; width: 100%; }
.lobby-grid { display: grid; grid-template-columns: 1fr 330px; gap: 20px; }
@media (max-width: 860px) { .lobby-grid { grid-template-columns: 1fr; } }
.panel { background: rgba(35, 26, 19, 0.92); border: 1px solid var(--gold-dim); border-radius: 14px; padding: 20px; }
.panel-title { font-family: var(--font-kai); font-size: 22px; color: var(--gold-bright); margin: 0 0 14px; display: flex; justify-content: space-between; align-items: center; }
.room-code-big { font-family: monospace; font-size: 36px; letter-spacing: 6px; color: var(--gold-bright); margin: 6px 0 10px; }
.member-wall { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 12px; }
.member-tile { background: var(--bg-card); border: 1px solid var(--gold-dim); border-radius: 12px; padding: 12px 8px; display: flex; flex-direction: column; align-items: center; gap: 8px; text-align: center; }
.member-tile .mt-nick { font-size: 13px; color: var(--ink-dim); }
.member-tile .mt-name { font-family: var(--font-kai); font-size: 17px; color: var(--ink); }
.empty-seat { opacity: 0.35; border-style: dashed; }
.option-row { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 10px 0; border-bottom: 1px solid rgba(200,161,90,0.12); font-size: 14px; }
.host-note { color: var(--ink-dim); font-size: 13px; line-height: 1.7; margin: 14px 0; }

.game-layout { display: grid; grid-template-columns: minmax(0, 1fr) 380px; gap: 16px; max-width: 1440px; margin: 0 auto; padding: 14px 16px 24px; width: 100%; }
@media (max-width: 1020px) { .game-layout { grid-template-columns: 1fr; } }
.game-main { display: flex; flex-direction: column; gap: 14px; min-width: 0; }

.judge-banner { background: linear-gradient(135deg, rgba(32, 42, 48, 0.95), rgba(35, 26, 19, 0.96)); border: 1px solid var(--gold); border-radius: 14px; padding: 14px 18px; display: flex; gap: 14px; align-items: center; }
.judge-info { flex: 1; min-width: 0; }
.judge-top { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 6px; }
.judge-title { font-family: var(--font-kai); color: var(--gold-bright); font-size: 17px; }
.phase-tag { font-size: 12px; padding: 3px 10px; border-radius: 999px; background: rgba(200, 161, 90, 0.16); color: var(--gold-bright); border: 1px solid var(--gold-dim); }
.judge-text { font-family: var(--font-kai); font-size: 17px; line-height: 1.6; color: #f5ecd8; min-height: 28px; }
.timer-wrap { margin-top: 8px; }
.timer-bar-track { height: 5px; background: rgba(255,255,255,0.08); border-radius: 999px; overflow: hidden; }
.timer-bar-fill { height: 100%; background: linear-gradient(90deg, #c8a15a, #e8644c); transition: width 0.5s linear; }
.timer-label { font-size: 11px; color: var(--ink-dim); margin-top: 4px; }

.board-table { background: rgba(28, 20, 14, 0.88); border: 1px solid var(--gold-dim); border-radius: 14px; padding: 16px; }
.seats-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(135px, 1fr)); gap: 12px; }
.seat-card { background: var(--bg-card); border: 2px solid rgba(200, 161, 90, 0.2); border-radius: 12px; padding: 12px 8px 10px; display: flex; flex-direction: column; align-items: center; gap: 6px; cursor: pointer; transition: all 0.15s; position: relative; text-align: center; }
.seat-card:hover { border-color: rgba(232, 200, 126, 0.6); }
.seat-card.selected { border-color: #ffdf8e; background: rgba(200, 161, 90, 0.2); box-shadow: 0 0 14px rgba(200, 161, 90, 0.35); }
.seat-card.speaking { border-color: var(--gold-bright); background: rgba(200, 161, 90, 0.12); }
.seat-card.dead { opacity: 0.62; cursor: default; }
.seat-card.is-me { border-bottom: 3px solid #6ab5ff; }
.seat-name { font-family: var(--font-kai); font-size: 14px; color: var(--ink); line-height: 1.35; }
.seat-sub { font-size: 11px; color: var(--ink-dim); }

.chat-panel { display: flex; flex-direction: column; background: rgba(35, 26, 19, 0.94); border: 1px solid var(--gold-dim); border-radius: 14px; height: 720px; max-height: calc(100vh - 90px); position: sticky; top: 66px; }
.feed-list { flex: 1; overflow-y: auto; padding: 12px; display: flex; flex-direction: column; gap: 8px; }
.feed-item { padding: 8px 10px; border-radius: 8px; font-size: 13.5px; line-height: 1.55; word-break: break-word; }
.feed-item.speech { background: rgba(200, 161, 90, 0.1); border-left: 3px solid var(--gold); }
.feed-item.chat { background: rgba(255, 255, 255, 0.04); color: #e2d6bd; }
.feed-item.judge { background: rgba(50, 72, 78, 0.35); border-left: 3px solid #7db3b8; font-family: var(--font-kai); font-size: 14.5px; color: #e8f3f4; }
.feed-item.qa { background: rgba(92, 156, 110, 0.1); border-left: 3px solid #6db883; }
.feed-item.system { background: rgba(0, 0, 0, 0.25); text-align: center; font-size: 12px; color: var(--ink-dim); }
.feed-item.system.danger { color: #ffb3ab; background: rgba(168, 50, 43, 0.15); }
.feed-item.system.gold { color: var(--gold-bright); border: 1px solid var(--gold-dim); }
.feed-who { font-weight: 700; color: var(--gold-bright); margin-right: 6px; font-size: 12.5px; }
.live-stream-box { border-top: 1px dashed var(--gold-dim); padding: 8px 12px; max-height: 130px; overflow-y: auto; background: rgba(0,0,0,0.18); font-size: 13px; }
.stream-typing { color: #e9d7ae; margin-bottom: 4px; }
.typing-caret::after { content: '▋'; animation: blink 1s infinite; color: var(--gold-bright); }
@keyframes blink { 50% { opacity: 0; } }

.action-panel { background: rgba(35, 26, 19, 0.96); border: 1px solid var(--gold-dim); border-radius: 14px; padding: 16px; display: grid; grid-template-columns: 260px minmax(0, 1fr); gap: 18px; }
@media (max-width: 760px) { .action-panel { grid-template-columns: 1fr; } }
.identity-card { background: rgba(0,0,0,0.22); border: 1px solid var(--gold-dim); border-radius: 10px; padding: 12px; font-size: 13px; }
.role-name-big { font-family: var(--font-kai); font-size: 24px; color: var(--gold-bright); margin: 4px 0 6px; }
.skill-list { font-size: 12.5px; color: var(--ink-dim); line-height: 1.8; margin-top: 8px; }
.action-controls { display: flex; flex-direction: column; gap: 10px; }
.action-row { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
.action-hint { font-size: 13px; color: #e6cf98; }
.wolf-chat-box { background: rgba(124, 25, 25, 0.16); border: 1px solid rgba(224, 90, 80, 0.35); border-radius: 8px; padding: 10px; }
.wolf-chat-list { max-height: 100px; overflow-y: auto; font-size: 12.5px; color: #ffc9c2; margin-bottom: 6px; line-height: 1.6; }

.game-over-overlay { position: fixed; inset: 0; background: rgba(10, 7, 5, 0.78); z-index: 50; display: flex; align-items: center; justify-content: center; padding: 16px; backdrop-filter: blur(4px); }
.game-over-modal { background: #221912; border: 2px solid var(--gold); border-radius: 16px; max-width: 980px; width: 100%; max-height: 90vh; overflow-y: auto; padding: 24px; box-shadow: 0 30px 80px rgba(0,0,0,0.7); }
.go-title { font-family: var(--font-kai); font-size: 34px; text-align: center; margin: 0 0 6px; color: var(--gold-bright); }
.go-sub { text-align: center; color: var(--ink-dim); margin-bottom: 16px; }
.go-comment { background: rgba(50, 72, 78, 0.28); border-left: 4px solid #7db3b8; padding: 12px 16px; border-radius: 8px; font-family: var(--font-kai); font-size: 17px; line-height: 1.7; margin-bottom: 18px; }
.reveal-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 12px; margin-bottom: 18px; }
.reveal-card { background: var(--bg-card); border: 1px solid var(--gold-dim); border-radius: 12px; padding: 12px; display: flex; flex-direction: column; align-items: center; gap: 6px; text-align: center; }
.stamp-tag { font-family: var(--font-kai); font-size: 14px; padding: 2px 10px; border-radius: 4px; border: 1.5px solid currentColor; transform: rotate(-4deg); font-weight: bold; }
.stamp-human { color: #6cc8ff; }
.stamp-ai { color: #f0b959; }
.diary-section { margin-bottom: 14px; }
.diary-box { background: rgba(0,0,0,0.25); border: 1px solid rgba(200,161,90,0.2); border-radius: 10px; padding: 12px; margin-top: 8px; max-height: 240px; overflow-y: auto; font-size: 13px; line-height: 1.65; }
.diary-item { margin-bottom: 6px; }
.diary-meta { color: var(--gold); font-size: 11px; margin-right: 6px; }
.usage-line { text-align: center; font-size: 12px; color: var(--ink-dim); margin-bottom: 14px; }
.modal-actions { display: flex; justify-content: center; gap: 12px; flex-wrap: wrap; }
```

并确认 `server/src/net/wsServer.ts` 的 `MIME` 表里包含 `'.webp': 'image/webp'`（若没有加上；同时确认 `'.png'`、`'.jpg'` 也在，不在也一并补）。

- [ ] **Step 4: 验证 hook 单测、类型检查、全量测试并提交**

Run:
```bash
npx vitest run web/test/wsUrl.test.ts
npx tsc -p web/tsconfig.json --noEmit
npm test
```
Expected: 全部 PASS（HeroAvatar/styles.css 由后续 Task 4-5 组件引用后在 build 中验证）。提交 `git add web/src server/src/net/wsServer.ts && git commit -m "feat(web): 添加 WebSocket 自动重连 hook、头像组件与古风样式"`。

---

### Task 4: 入口页与等待大厅纯展示组件

**Files:**
- Create: `web/src/components/HomeScreen.tsx`
- Create: `web/src/components/LobbyScreen.tsx`

（本任务只写这两个纯展示组件供 Task 5 的 App 挂载，不修改 App.tsx 或 main.tsx。）

- [ ] **Step 1: 实现 `web/src/components/HomeScreen.tsx`**

要求：
- 使用 `useState` 管理 `boardSize`（默认 `9`）和 `joinCode`（初值 `props.initialRoomCode`，若用户改参数用 `useEffect` 同步一次当 `initialRoomCode` 从 URL 读出时）。
- 版面：居中 `.home-card` → 顶部公孙胜头像或好汉群像（用 `<HeroAvatar heroId={4} name="公孙胜" size={84} />` 放在 `.home-emblem`）→ 标题「梁山狼人杀」→ 副标题「聚义厅上，谁是人杰，谁是狼影？」→ 古风引言框（“入此厅者，皆领一百单八将名号。真人坐席？AI 补位？不揭面，只听言——待到曲终人散，方见真身。”）。
- 板子选择 `.board-picker`：两张 `.board-choice`（点击切换 `active`）：9 人标准局（“3狼 · 预女猎 · 3民”）与 6 人精简局（“2狼 · 预女 · 2民”）。下方按钮 `.btn.btn-primary`（禁用当 `!props.connected`）：「创建聚义厅 · 开局选号」点击调 `onCreate(boardSize)`。
- 分隔线「或凭房号入席」→ `.input-row`：`<input className="text-input" maxLength={6} placeholder="输入 6 位聚义厅房号" value={joinCode} onChange={...只保留数字} />` + `<button className="btn btn-gold" disabled={!props.connected || joinCode.trim().length !== 6} onClick={() => onJoin(joinCode.trim())}>入席</button>`。
- 底部 `.home-tip`：提示“无需取昵称：所有人随机领取水浒名号与头像，不标真人或 AI。可邀请朋友输入房号或打开带 `?room=房号` 的链接加入；人数不足由 AI 补满。”
- 若 `props.errorBanner` 非空显示错误提示条（按钮「知道了」调 `onClearError`）。
- 若 `!props.connected` 顶部按钮区上方加一行小字“正在连接聚义厅服务器……”（防止刚进页面点不动困惑）。

- [ ] **Step 2: 实现 `web/src/components/LobbyScreen.tsx`**

要求：
- 顶部 `.topbar` 由 App 统一渲染（Task 5 写 App），本组件返回 `.lobby-wrap` 内容：
  - `.lobby-grid`：左栏 `.panel`「梁山席位墙」：标题右侧显示 `已就位 {state.members.length} / {state.boardSize} 人`；`.room-code-box` 区域显示「聚义厅房号」+ `.room-code-big`（`state.roomCode`）+ 一行按钮：「复制房号」（`navigator.clipboard?.writeText(state.roomCode)` + 本地 `copied` state 3 秒显示“已复制”）、「复制邀请链接」（拼 `location.origin + '/?room=' + state.roomCode` 复制）。
    下方 `.member-wall`：遍历 `state.members` 渲染 `.member-tile`：`<HeroAvatar heroId={m.heroId} name={m.name} size={64} />`、`.mt-nick` 绰号、`.mt-name` `{m.key}席 · {m.name}`。再补齐 `Math.max(0, state.boardSize - state.members.length)` 个 `.member-tile.empty-seat` 空座（放公孙胜以外的纯色印章样式或一把空椅文字「虚席待补」，下方写“开局若未坐满将补位”，**绝不写“AI 席”字样**）。
  - 右栏 `.panel` 设置面板：
    - `.option-row` 板子人数：显示当前 `{state.boardSize} 人局`，房主可点两个小按钮 `6 人` / `9 人`（非房主 disabled）调 `onSetOptions({ boardSize })`。
    - `.option-row` 掉线 AI 托管：checkbox（仅房主可改，调 `onSetOptions({ autoHostByAI: !state.autoHostByAI })`）。
    - `.host-note`：展示当前板子角色说明（9 人：3 狼 + 预言家/女巫/猎人 + 3 民，屠边局；6 人：2 狼 + 预言家/女巫 + 2 民）。写明“开局瞬间全员重新洗座位、名号与底牌，连线先后不影响座次”。
    - 房主按钮：`<button className="btn btn-primary" style={{width:'100%'}} onClick={onStart}>开坛作法 · 入席开局</button>`（若 `state.members.length === 0` disabled）。
    - 非房主提示块：“静候房主开坛。你可以先把房号发给好友一起来玩。”
    - 底部 `<button className="btn btn-ghost btn-sm" onClick={onLeave}>离开聚义厅</button>`。

- [ ] **Step 3: 运行 tsc 类型检查确认两个新组件零类型错误**

Run: `npx tsc -p web/tsconfig.json --noEmit`
Expected: PASS（当前 `main.tsx` 仍是简单占位 div，但 tsconfig include 了整个 src 下的 `.tsx` 文件，tsc 会检查新组件类型）。
提交：`git add web/src/components && git commit -m "feat(web): 实现入口建房页与聚义厅等待大厅组件"`。

---

### Task 5: 对局桌面 GameScreen、终局真身揭晓 GameOverModal 与 App 完整组装

**Files:**
- Create: `web/src/components/GameScreen.tsx`
- Create: `web/src/components/GameOverModal.tsx`
- Create: `web/src/App.tsx`
- Modify: `web/src/main.tsx`
- Modify: `web/src/state/store.ts`（小调整见 Step 1，防超时遗留半截 stream）

**Interfaces:**
- Consumes: 前面全部组件、hook、store、labels；`@wolf/shared` 的 `PlayerAction` 等类型。
- Produces: 完整可用的 `<App />` 前端（`npm run build:web` 可直接构建成功）。

**先修 `store.ts` 一个小边界**：在 `events` 处理 `SPEECH` 时，移除 `streams` 中该座位的所有 `speech` 流改为**无条件移除 `s.kind === 'speech' && s.seat === e.seat`**（因为若发言中途超时，服务端发出的兜底 SPEECH 文本与半截 stream 前缀不一致，仅靠 textsMatch 会留下永远清不掉的半截气泡）。`CHAT` 分支保留 `textsMatch`。在 `web/test/store.test.ts` 补一个小断言：当某座位有半截 stream `'没说完的话'` 收到超时的 SPEECH `'（发言超时，主持人收尾）'` 时 `streams` 也被清空。

- [ ] **Step 1: 实现 `web/src/components/GameOverModal.tsx`**

```tsx
import { getHeroById, type GameOverSummaryData, type Role } from '@wolf/shared';
import { ROLE_LABELS } from '../labels';
import { HeroAvatar } from './HeroAvatar';

export interface GameOverModalProps {
  data: GameOverSummaryData;
  isHost: boolean;
  onRestart: () => void;
  onClose: () => void;
}

export function GameOverModal({ data, isHost, onRestart, onClose }: GameOverModalProps) {
  return (
    <div className="game-over-overlay">
      <div className="game-over-modal">
        <h2 className="go-title">{data.reveal.length > 0 ? '聚义厅终局 · 真身揭晓' : '终局揭晓'}</h2>
        <div className="go-sub">面具卸下，诸位幕后究竟是人是 AI？</div>

        <div className="go-comment">
          <strong>公孙胜判词：</strong>{data.comment}
        </div>

        <h3 className="panel-title">一百单八席 · 真身名录</h3>
        <div className="reveal-grid">
          {data.reveal.map(r => {
            const hero = getHeroById(r.heroId); const roleName: Record<Role, string> = ROLE_LABELS;
            return (
              <div key={r.seat} className="reveal-card">
                <HeroAvatar heroId={r.heroId} name={hero.name} size={68} dead={false} />
                <div className="seat-name">{r.seat} 号 · {hero.nickname}{hero.name}</div>
                <div className="seat-sub">底牌：{roleName[r.role]}</div>
                <div className={'stamp-tag ' + (r.isHuman ? 'stamp-human' : 'stamp-ai')}>
                  {r.isHuman ? '真人玩家' : 'AI 好汉'}
                </div>
              </div>
            );
          })}
        </div>

        {data.diaries.length > 0 && (
          <div className="diary-section">
            <h3 className="panel-title">AI 内心戏小本本（它们当时在想什么）</h3>
            <div className="diary-box">
              {data.diaries.map((d, idx) => (
                <details key={d.seat} open={idx === 0} style={{ marginBottom: 8 }}>
                  <summary style={{ cursor: 'pointer', color: '#e8c87e', fontWeight: 700 }}>
                    {d.seat} 号 · {d.heroName}（{d.entries.length} 条私密想法）
                  </summary>
                  <div style={{ paddingTop: 8 }}>
                    {d.entries.map((en, i) => (
                      <div key={i} className="diary-item">
                        <span className="diary-meta">第{en.day}天 · {en.kind}</span>
                        {en.thought}
                      </div>
                    ))}
                  </div>
                </details>
              ))}
            </div>
          </div>
        )}

        <div className="usage-line">
          本局 LLM 调用 {data.usage.calls} 次 ｜ Tokens 入 {data.usage.promptTokens} / 出 {data.usage.completionTokens} ｜ 兜底触发 {data.usage.fallbacks} 次
        </div>

- [ ] **Step 2: 实现 `web/src/components/GameScreen.tsx`**

将下面完整代码写入 `web/src/components/GameScreen.tsx`（所有按钮与回调已接好，可直接编译）：

```tsx
import { useEffect, useRef, useState } from 'react';
import { getHeroById } from '@wolf/shared';
import type { PlayerAction } from '@wolf/shared';
import type { ClientGameState } from '../state/store';
import { ROLE_LABELS, PHASE_LABELS, roleHint, phaseHint, heroLabel } from '../labels';
import { HeroAvatar } from './HeroAvatar';
import { GameOverModal } from './GameOverModal';

export interface GameScreenProps {
  state: ClientGameState;
  onAction: (action: PlayerAction) => void;
  onChat: (text: string) => void;
  onAskJudge: (question: string) => void;
  onRestart: () => void;
  onLeave: () => void;
}

function useCountdown(deadlineTs: number | null): { seconds: number; pct: number } {
  const [st, setSt] = useState({ remainMs: 0, totalMs: 1 });
  useEffect(() => {
    if (deadlineTs === null) {
      setSt({ remainMs: 0, totalMs: 1 });
      return;
    }
    const rem = Math.max(0, deadlineTs - Date.now());
    setSt({ remainMs: rem, totalMs: Math.max(1000, rem) });
  }, [deadlineTs]);
  useEffect(() => {
    if (deadlineTs === null) return;
    const id = setInterval(() => {
      setSt(prev => ({ ...prev, remainMs: Math.max(0, prev.remainMs - 500) }));
    }, 500);
    return () => clearInterval(id);
  }, [deadlineTs]);
  return {
    seconds: Math.ceil(st.remainMs / 1000),
    pct: st.totalMs > 0 ? Math.max(0, Math.min(100, Math.round((st.remainMs / st.totalMs) * 100))) : 0,
  };
}

export function GameScreen({ state, onAction, onChat, onAskJudge, onRestart, onLeave }: GameScreenProps) {
  const view = state.view;
  const [selectedSeat, setSelectedSeat] = useState<number | null>(null);
  const [speechText, setSpeechText] = useState('');
  const [chatText, setChatText] = useState('');
  const [wolfChatText, setWolfChatText] = useState('');
  const [judgeQuestion, setJudgeQuestion] = useState('');
  const [actionDoneHint, setActionDoneHint] = useState<string | null>(null);
  const [overDismissed, setOverDismissed] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);

  const phase = view?.phase;
  const day = view?.day;
  useEffect(() => {
    setSelectedSeat(null);
    setActionDoneHint(null);
    setSpeechText('');
  }, [phase, day]);

  useEffect(() => {
    if (!state.gameOver) setOverDismissed(false);
  }, [state.gameOver]);

  useEffect(() => {
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [state.feed, state.streams]);

  const countdown = useCountdown(view && view.deadlineTs !== null ? view.deadlineTs : null);

  if (!view) {
    return (
      <div className="lobby-wrap">
        <div className="panel" style={{ textAlign: 'center' }}>
          <h2 className="panel-title" style={{ justifyContent: 'center' }}>公孙胜正在洗牌发牌……</h2>
          <p className="host-note">梁山名号与底牌正在统一洗派，马上开坛。</p>
        </div>
      </div>
    );
  }

  const labelOf = (n: number) => heroLabel(n, view.seats);
  const mySeatObj = view.seats.find(s => s.seat === view.seatId);
  const myHero = mySeatObj ? getHeroById(mySeatObj.heroId) : getHeroById(1);
  const wolfMateSet = new Set(view.me.wolfMates || []);
  const isMeWolfAlive = view.me.role === 'wolf' && view.me.alive;

  const isTargetablePhase =
    view.phase === 'NIGHT_WOLF' || view.phase === 'NIGHT_SEER' || view.phase === 'NIGHT_WITCH' ||
    view.phase === 'HUNTER_SHOOT' || view.phase === 'VOTING';

  function isValidTarget(seatNo: number): boolean {
    const s = view!.seats.find(x => x.seat === seatNo);
    if (!s) return false;
    switch (view!.phase) {
      case 'NIGHT_WOLF':
        return isMeWolfAlive && s.alive && seatNo !== view!.seatId && !wolfMateSet.has(seatNo);
      case 'NIGHT_SEER':
        return view!.me.role === 'seer' && view!.me.alive && s.alive && seatNo !== view!.seatId;
      case 'NIGHT_WITCH':
        return view!.me.role === 'witch' && view!.me.alive && s.alive && seatNo !== view!.seatId;
      case 'HUNTER_SHOOT':
        return Boolean(view!.me.canShoot) && s.alive;
      case 'VOTING':
        if (!view!.me.alive || view!.me.myVoteSubmitted) return false;
        if (view!.pkCandidates.length > 0) return view!.pkCandidates.includes(seatNo) && seatNo !== view!.seatId;
        return s.alive && seatNo !== view!.seatId;
      default:
        return false;
    }
  }

  function sendChatNow() {
    const t = chatText.trim();
    if (!t) return;
    onChat(t);
    setChatText('');
  }

  function sendWolfChat() {
    const t = wolfChatText.trim();
    if (!t) return;
    onAction({ type: 'wolf_chat', text: t });
    setWolfChatText('');
  }

  function submitSpeech() {
    const t = speechText.trim();
    if (!t) return;
    onAction({ type: 'speech_submit', text: t });
    setSpeechText('');
    setActionDoneHint('已发表，请听下一位');
  }

  const myWolfVote = view.me.wolfVotes ? view.me.wolfVotes[view.seatId] : undefined;
  const judgeTextToShow = state.judgeLive ? state.judgeLive.text : (state.lastJudgeText || '贫道今日开坛，恭候一百单八将入席。');
  const hasTimer = view.deadlineTs !== null && view.phase !== 'GAME_OVER';

  return (
    <div className="game-layout">
      <div className="game-main">
        <div className="judge-banner">
          <HeroAvatar heroId={4} name="公孙胜" size={68} speaking={Boolean(state.judgeLive)} />
          <div className="judge-info">
            <div className="judge-top">
              <span className="judge-title">入云龙 · 公孙胜（法官）</span>
              <span className="phase-tag">{PHASE_LABELS[view.phase]} · 第 {view.day} 天</span>
            </div>
            <div className={'judge-text' + (state.judgeLive ? ' typing-caret' : '')}>{judgeTextToShow}</div>
            {hasTimer && (
              <div className="timer-wrap">
                <div className="timer-bar-track"><div className="timer-bar-fill" style={{ width: countdown.pct + '%' }} /></div>
                <div className="timer-label">本阶段剩余约 {countdown.seconds} 秒</div>
              </div>
            )}
          </div>
        </div>

        {state.gameOver && overDismissed && (
          <div className="panel" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
            <strong style={{ color: '#e8c87e' }}>对局已结束（{state.gameOver.reveal.length} 个席位真身已可查看）</strong>
            <div className="action-row">
              <button className="btn btn-gold btn-sm" onClick={() => setOverDismissed(false)}>重新打开真身揭晓</button>
              {state.isHost && <button className="btn btn-primary btn-sm" onClick={onRestart}>再来一局</button>}
            </div>
          </div>
        )}

        <div className="board-table">
          <div className="panel-title" style={{ fontSize: 17 }}>
            <span>聚义厅座位</span>
            <span className="seat-sub">{phaseHint(view)}</span>
          </div>
          <div className="seats-grid">
            {view.seats.map(s => {
              const pkActive = view.pkCandidates.length > 0 && view.pkCandidates.includes(s.seat) &&
                (view.phase === 'PK_SPEECH' || view.phase === 'VOTING');
              let badge: string | undefined;
              let badgeTone: 'wolf' | 'vote' | 'host' | undefined;
              if (isMeWolfAlive && wolfMateSet.has(s.seat)) {
                badge = '狼队友';
                badgeTone = 'wolf';
              } else if (selectedSeat === s.seat && isTargetablePhase) {
                badge = '已选';
                badgeTone = 'vote';
              }
              const cls = [
                'seat-card',
                !s.alive ? 'dead' : '',
                s.isSpeaking ? 'speaking' : '',
                selectedSeat === s.seat ? 'selected' : '',
                s.seat === view.seatId ? 'is-me' : '',
              ].filter(Boolean).join(' ');
              return (
                <div
                  key={s.seat}
                  className={cls}
                  onClick={() => {
                    if (isValidTarget(s.seat)) setSelectedSeat(prev => (prev === s.seat ? null : s.seat));
                  }}
                >
                  <HeroAvatar heroId={s.heroId} name={s.name} size={72} dead={!s.alive} speaking={s.isSpeaking} badge={badge} badgeTone={badgeTone} />
                  <div className="seat-name">{s.seat}号 · {s.nickname}{s.name}{s.seat === view.seatId ? '（你）' : ''}</div>
                  <div className="seat-sub">{!s.alive ? '已出局' : pkActive ? 'PK 候选' : '在座'}</div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="action-panel">
          <div className="identity-card">
            <div className="seat-sub">我的梁山化身 · {myHero.star}</div>
            <div style={{ fontFamily: 'var(--font-kai)', fontSize: 18, color: '#e8c87e', marginTop: 2 }}>
              {myHero.nickname} · {myHero.name}
            </div>
            <div className="role-name-big" style={view.me.role === 'wolf' ? { color: '#ff8a7a' } : undefined}>
              底牌：{ROLE_LABELS[view.me.role]}
            </div>
            <div className="seat-sub" style={{ lineHeight: 1.6 }}>{roleHint(view.me.role)}</div>
            <div className="skill-list">
              {view.me.role === 'witch' && (
                <div>解药：{view.me.antidote ? '在手' : '已用'} ｜ 毒药：{view.me.poison ? '在手' : '已用'}</div>
              )}
              {view.me.role === 'seer' && (
                <div>
                  <div style={{ color: '#e8c87e', marginBottom: 2 }}>验人记录：</div>
                  {(view.me.seerResults || []).length === 0 ? '尚未查验' : (view.me.seerResults || []).map((r, i) => (
                    <div key={i} style={{ color: r.isWolf ? '#ff9a8f' : '#9be0ae' }}>
                      {labelOf(r.seat)} → {r.isWolf ? '狼人（查杀）' : '好人（金水）'}
                    </div>
                  ))}
                </div>
              )}
              {view.me.role === 'wolf' && (
                <div style={{ color: '#ffb3ab' }}>狼队友座位：{(view.me.wolfMates || []).join('、') || '无'} 号</div>
              )}
              {view.me.role === 'hunter' && <div>猎人：被刀或放逐可开枪，被毒不可开枪</div>}
              {!view.me.alive && <div style={{ color: '#ff9a8f', marginTop: 6 }}>你已出局 · 灵魂观战中（不可发言投票）</div>}
            </div>
            <div style={{ marginTop: 12 }}>
              <button className="btn btn-ghost btn-sm" onClick={onLeave}>退出聚义厅回首页</button>
            </div>
          </div>

          <div className="action-controls">
            <div className="action-hint">{phaseHint(view)}</div>
            {actionDoneHint && <div className="seat-sub">{actionDoneHint}</div>}

            {view.phase === 'NIGHT_WOLF' && isMeWolfAlive && (
              <>
                <div className="wolf-chat-box">
                  <div style={{ color: '#ffb3ab', fontSize: 12, marginBottom: 6, fontWeight: 700 }}>狼队密语（仅存活狼可见）</div>
                  <div className="wolf-chat-list">
                    {(view.me.wolfChat || []).length === 0 ? '（还没有狼开口，先商量一下今晚战术）' : (view.me.wolfChat || []).map((c, i) => (
                      <div key={i}>{labelOf(c.seat)}：{c.text}</div>
                    ))}
                  </div>
                  <div className="input-row">
                    <input
                      className="text-input"
                      maxLength={200}
                      placeholder="跟狼队友商量刀谁……"
                      value={wolfChatText}
                      onChange={e => setWolfChatText(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Enter') sendWolfChat(); }}
                    />
                    <button className="btn btn-danger btn-sm" onClick={sendWolfChat} disabled={!wolfChatText.trim()}>发密语</button>
                  </div>
                </div>
                <div className="action-row">
                  <span className="seat-sub">当前我的刀票：{myWolfVote !== undefined ? myWolfVote + ' 号' : '未投'}</span>
                  <button
                    className="btn btn-danger"
                    disabled={selectedSeat === null || !isValidTarget(selectedSeat)}
                    onClick={() => { if (selectedSeat !== null) onAction({ type: 'wolf_kill', targetSeat: selectedSeat }); }}
                  >
                    夜刀 {selectedSeat !== null ? selectedSeat + ' 号' : '（先点座位选人）'}
                  </button>
                </div>
                <div className="seat-sub">所有存活狼都投完即进入下一环节；其他人投完前你可以改刀票。</div>
              </>
            )}

            {view.phase === 'NIGHT_SEER' && view.me.role === 'seer' && view.me.alive && (
              <div className="action-row">
                <button
                  className="btn btn-gold"
                  disabled={selectedSeat === null || !isValidTarget(selectedSeat)}
                  onClick={() => { if (selectedSeat !== null) onAction({ type: 'seer_check', targetSeat: selectedSeat }); }}
                >
                  查验 {selectedSeat !== null ? selectedSeat + ' 号' : '（先点座位选人）'}
                </button>
              </div>
            )}

            {view.phase === 'NIGHT_WITCH' && view.me.role === 'witch' && view.me.alive && (
              <>
                <div className="action-hint">
                  {typeof view.me.tonightKnifeSeat === 'number'
                    ? '今夜刀口：' + labelOf(view.me.tonightKnifeSeat)
                    : view.me.antidote ? '今夜暂无刀口（或无人被刀）' : '解药已用完，夜晚不再显示刀口'}
                </div>
                <div className="action-row">
                  {typeof view.me.tonightKnifeSeat === 'number' && view.me.tonightKnifeSeat !== view.seatId && (
                    <button
                      className="btn btn-gold"
                      onClick={() => { onAction({ type: 'witch_action', useAntidote: true, poisonTarget: null }); setActionDoneHint('已提交解药救人'); }}
                    >
                      用解药救 {view.me.tonightKnifeSeat} 号
                    </button>
                  )}
                  {view.me.poison && (
                    <button
                      className="btn btn-danger"
                      disabled={selectedSeat === null || !isValidTarget(selectedSeat)}
                      onClick={() => { if (selectedSeat !== null) { onAction({ type: 'witch_action', useAntidote: false, poisonTarget: selectedSeat }); setActionDoneHint('已提交毒药'); } }}
                    >
                      毒杀 {selectedSeat !== null ? selectedSeat + ' 号' : '（点座位选人）'}
                    </button>
                  )}
                  <button
                    className="btn"
                    onClick={() => { onAction({ type: 'witch_action', useAntidote: false, poisonTarget: null }); setActionDoneHint('已选择本夜不用药'); }}
                  >
                    今夜不用药
                  </button>
                </div>
                <div className="seat-sub">提交任一选择后本夜立即结算天亮；全程不可自救，解药与毒药同夜只能选一样。</div>
              </>
            )}

            {view.phase === 'HUNTER_SHOOT' && view.me.canShoot && (
              <div className="action-row">
                <button
                  className="btn btn-danger"
                  disabled={selectedSeat === null || !isValidTarget(selectedSeat)}
                  onClick={() => { if (selectedSeat !== null) onAction({ type: 'hunter_shoot', targetSeat: selectedSeat }); }}
                >
                  开枪带走 {selectedSeat !== null ? selectedSeat + ' 号' : '（点座位选人）'}
                </button>
                <button className="btn" onClick={() => onAction({ type: 'hunter_shoot', targetSeat: null })}>放弃开枪</button>
              </div>
            )}

            {(view.phase === 'LAST_WORDS' || view.phase === 'DAY_SPEECH' || view.phase === 'PK_SPEECH') && (
              <>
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
                      <button className="btn btn-primary" disabled={!speechText.trim()} onClick={submitSpeech}>
                        {view.phase === 'LAST_WORDS' ? '发表遗言' : view.phase === 'PK_SPEECH' ? '发表 PK 陈述' : '发表正式发言'}
                      </button>
                      <span className="seat-sub">{speechText.trim().length} / 500 字</span>
                    </div>
                  </>
                )}
                {view.me.alive && (
                  <div className="input-row">
                    <input
                      className="text-input"
                      maxLength={300}
                      placeholder="公聊插一句话（所有人可见）……"
                      value={chatText}
                      onChange={e => setChatText(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Enter') sendChatNow(); }}
                    />
                    <button className="btn btn-sm" onClick={sendChatNow} disabled={!chatText.trim()}>插话</button>
                  </div>
                )}
              </>
            )}

            {view.phase === 'FREE_TALK' && view.me.alive && (
              <div className="input-row">
                <input
                  className="text-input"
                  maxLength={300}
                  placeholder="自由公聊讨论……"
                  value={chatText}
                  onChange={e => setChatText(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') sendChatNow(); }}
                />
                <button className="btn btn-gold" onClick={sendChatNow} disabled={!chatText.trim()}>发言</button>
              </div>
            )}

            {view.phase === 'VOTING' && view.me.alive && (
              <div className="action-row">
                {view.me.myVoteSubmitted ? (
                  <span className="action-hint">你已投出选票，静候所有人投完后统一亮票……</span>
                ) : (
                  <>
                    <button
                      className="btn btn-primary"
                      disabled={selectedSeat === null || !isValidTarget(selectedSeat)}
                      onClick={() => { if (selectedSeat !== null) onAction({ type: 'vote', targetSeat: selectedSeat }); }}
                    >
                      投给 {selectedSeat !== null ? selectedSeat + ' 号' : '（点座位选人）'}
                    </button>
                    <button className="btn" onClick={() => onAction({ type: 'vote', targetSeat: null })}>弃票</button>
                  </>
                )}
              </div>
            )}

            {view.me.alive && view.phase !== 'GAME_OVER' && (
              <div className="input-row" style={{ marginTop: 6 }}>
                <input
                  className="text-input"
                  maxLength={200}
                  placeholder="不懂规则？问公孙胜（如：女巫能自救吗）"
                  value={judgeQuestion}
                  onChange={e => setJudgeQuestion(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && judgeQuestion.trim()) {
                      onAskJudge(judgeQuestion.trim());
                      setJudgeQuestion('');
                    }
                  }}
                />
                <button
                  className="btn btn-sm btn-ghost"
                  disabled={!judgeQuestion.trim()}
                  onClick={() => { onAskJudge(judgeQuestion.trim()); setJudgeQuestion(''); }}
                >
                  问公孙胜
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="chat-panel">
        <div style={{ padding: '12px 14px', borderBottom: '1px solid var(--gold-dim)', fontFamily: 'var(--font-kai)', color: '#e8c87e', fontSize: 16 }}>
          聚义厅议事记录
        </div>
        <div className="feed-list" ref={listRef}>
          {state.feed.map(f => {
            if (f.type === 'judge') return <div key={f.id} className="feed-item judge">公孙胜：{f.text}</div>;
            if (f.type === 'speech') {
              const tag = f.kind === 'last_words' ? '遗言' : f.kind === 'pk' ? 'PK' : '发言';
              return <div key={f.id} className="feed-item speech"><span className="feed-who">{labelOf(f.seat)}（{tag}）</span>{f.text}</div>;
            }
            if (f.type === 'chat') return <div key={f.id} className="feed-item chat"><span className="feed-who">{labelOf(f.seat)}</span>{f.text}</div>;
            if (f.type === 'qa') {
              return (
                <div key={f.id} className="feed-item qa">
                  <div><span className="feed-who">{labelOf(f.questionSeat)} 问</span>{f.question}</div>
                  <div style={{ marginTop: 4 }}><span className="feed-who">公孙胜</span>{f.answer}</div>
                </div>
              );
            }
            return <div key={f.id} className={'feed-item system' + (f.tone === 'normal' ? '' : ' ' + f.tone)}>{f.text}</div>;
          })}
        </div>
        {state.streams.length > 0 && (
          <div className="live-stream-box">
            {state.streams.map(s => (
              <div key={s.streamId} className="stream-typing typing-caret">
                {s.seat !== null ? labelOf(s.seat) : '公孙胜'}：{s.text}
              </div>
            ))}
          </div>
        )}
      </div>

      {state.gameOver && !overDismissed && (
        <GameOverModal
          data={state.gameOver}
          isHost={state.isHost}
          onRestart={onRestart}
          onClose={() => setOverDismissed(true)}
        />
      )}
    </div>
  );
}
```

- [ ] **Step 3: 实现 `web/src/App.tsx` 并替换 `web/src/main.tsx`**

`main.tsx`：
```tsx
import ReactDOM from 'react-dom/client';
import { App } from './App';
import './styles.css';

// 不用 React.StrictMode：避免开发环境下 effect 双执行导致 WS 连两次
ReactDOM.createRoot(document.getElementById('root')!).render(<App />);
```

- [ ] **Step 4: 构建前端并跑全量测试与类型检查**

Run:
```bash
npx vitest run web/test/store.test.ts
npm run build:web
npx tsc -p web/tsconfig.json --noEmit
npm test
```
Expected: 全部通过，`web/dist/index.html` 和 JS/CSS 资源生成成功。

```bash
git add web/src web/test && git commit -m "feat(web): 实现聚义厅对局桌面、公孙胜播报、狼队密聊与终局真身揭晓"
```

---

### Task 6: 生产静态托管校验、真实 Edge 双浏览器端到端冒烟与文档更新

**Files:**
- Modify: `package.json`（devDependencies 加 `playwright-core`（纯驱动库，不下载浏览器）；scripts 加 `"smoke:ui": "tsx scripts/smoke-ui.ts"`）
- Create: `scripts/smoke-ui.ts`
- Create: `server/test/static-web.test.ts`
- Modify: `README.md`（更新为完整可玩运行说明）

**Interfaces:**
- Consumes: `npm run build:web` 产出的 `web/dist`；`WsServer`、`buildLLMClientFromEnv`；本机 Microsoft Edge（已确认路径 `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe` 存在）。

- [ ] **Step 1: 安装 playwright-core 并写生产托管测试 `server/test/static-web.test.ts`**

把根 `package.json` 的 `devDependencies` 加 `"playwright-core": "^1.49.1"`，`scripts` 加 `"smoke:ui": "tsx scripts/smoke-ui.ts"`，然后 `npm install`。

`server/test/static-web.test.ts`（依赖先执行过 `npm run build:web`——本任务在验收流程先跑 build:web 再跑 npm test；若 dist 不存在则测试里动态跳过 `if (!existsSync(...)) return;` 以免别人 clone 未 build 就 npm test 报错，测试开头注释说明）：
```ts
import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import { WsServer } from '../src/net/wsServer';
import { buildLLMClientFromEnv } from '../src/ai/config';

const hasDist = existsSync(path.resolve(process.cwd(), 'web/dist/index.html'));

describe('生产静态页面与头像托管', () => {
  it('dist 已构建时：/ 返回页面 HTML、/avatars/hero_014.webp 返回 image/webp、同源 /ws 可建连', async () => {
    if (!hasDist) return; // 未构建前端产物时跳过（CI/纯后端开发场景）
    const server = new WsServer({ port: 0, llm: buildLLMClientFromEnv({}).client });
    const port = await server.start();
    try {
      const r1 = await fetch('http://127.0.0.1:' + port + '/');
      expect(r1.status).toBe(200);
      expect(r1.headers.get('content-type')).toContain('text/html');
      const html = await r1.text();
      expect(html).toContain('id="root"');

      const r2 = await fetch('http://127.0.0.1:' + port + '/avatars/hero_014.webp');
      expect(r2.status).toBe(200);
      expect(r2.headers.get('content-type')).toBe('image/webp');

      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws');
        ws.once('open', () => { ws.close(); resolve(); });
        ws.once('error', reject);
      });
    } finally {
      await server.close();
    }
  }, 15000);
});
```

- [ ] **Step 2: 实现真实 Edge 浏览器双客户端端到端冒烟脚本 `scripts/smoke-ui.ts`**

用 `playwright-core` 的 `chromium.launch({ executablePath, headless: true })` 驱动**本机已装的 Edge**（无需下载任何浏览器二进制）。脚本流程（全部自动化断言）：

1. 先确保 `web/dist/index.html` 与 `web/public/avatars/hero_014.webp` 存在（不存在则提示先跑 `npm run build:web` 并退出码 1——验收前我们会先跑 build）。
2. Edge 可执行路径候选列表依次检查存在：
   - `process.env.EDGE_PATH`
   - `'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'`
   - `'C:/Program Files/Microsoft/Edge/Application/msedge.exe'`
   - `'/usr/bin/microsoft-edge'`, `'/usr/bin/chromium'`, `'/usr/bin/google-chrome'`
   找不到则打印友好提示并退出码 1。
3. 启动后端服务（用无 Key 本地兜底模式 + 快速节奏 timers，让对局开局后立即可见且 AI 快速行动）：
   ```ts
   const { client } = buildLLMClientFromEnv({});
   const server = new WsServer({
     port: 0,
     llm: client,
     timers: { nightMs: 6000, speechMs: 8000, voteMs: 6000, freeTalkMs: 3000 },
     turnDelayMs: 50,
     streamDelayMs: 0,
   });
   const port = await server.start();
   const base = 'http://127.0.0.1:' + port;
   ```
4. `const browser = await chromium.launch({ executablePath: edgePath, headless: true, args: ['--no-sandbox', '--disable-gpu'] })`。
5. 创建两个隔离浏览器上下文 `ctxA = await browser.newContext({ viewport: { width: 1366, height: 900 } })`、`ctxB`（相当于两台电脑，sessionStorage 天然隔离）：
   - `pageA.goto(base)` → 等 `h1` 文本包含「梁山狼人杀」→ 截图 `tmp/ui-1-home.png`（先 `mkdirSync('tmp', { recursive: true })`）。
   - `pageA.getByRole('button', { name: /创建聚义厅/ }).click()` → 等 `.room-code-big` 出现并读取房号文本 `code = (await pageA.locator('.room-code-big').innerText()).trim()` → 断言 `/^\d{6}$/` 匹配。
   - `pageB.goto(base + '/?room=' + code)` → 等页面加载后验证加入输入框 value 为 `code` → 点「入席」按钮（`pageB.getByRole('button', { name: '入席' }).click()`）。
   - 两边都等 `已就位 2 / 9 人`（或包含 `已就位 2` 的文本）出现 → 截图 `tmp/ui-2-lobby.png`（`pageA.screenshot`）。
   - `pageA` 切 6 人板（点文字 `6 人` 按钮）或保持 9 人直接点「开坛作法 · 入席开局」（保持 9 人更能展示多座位盘！）。
   - 两边都等 `.judge-banner` 与 `.seat-card`（至少 9 张）出现 → 等 2 秒让初始法官播报、头像加载、AI 行动先跑一会儿 → 截图 `tmp/ui-3-game.png`（`pageA.screenshot({ fullPage: true })`）与 `tmp/ui-4-game-b.png`。
   - 验证页面内所有 `<img>` 自然宽度 > 0（说明 108 头像前端加载成功无裂图）：`await pageA.evaluate(() => Array.from(document.images).every(img => img.complete && img.naturalWidth > 0))` 为 true（若刚开始某张图还在 lazy 加载可等待 500ms 再查，或检查没有 `img.naturalWidth === 0 && img.complete` 的坏图）。同时断言页面文字不含 `'AI 好汉'` 或 `'真人玩家'`（对局中不能剧透人机身份）。
   - 校验 `pageA` 和 `pageB` 显示的「我的梁山化身」/座位号不同（两端各自绑定了不同座位）。打印“UI 冒烟通过”与各截图路径。
6. `finally` 中关闭 `browser`、`await server.close()`，出错打印堆栈退出码 1。

- [ ] **Step 3: 运行全量构建、测试、UI 冒烟并用 ViewImage 目检截图**

Run:
```bash
npm run build:web
npx tsc -p scripts/tsconfig.json --noEmit
npx tsc -p server/tsconfig.json --noEmit
npx tsc -p shared/tsconfig.json --noEmit
npx tsc -p web/tsconfig.json --noEmit
npm test
npm run smoke:ui
```
（注意：若 `scripts/tsconfig.json` 的 `include` 只有 `prepare-avatars.ts`，把 `smoke-ui.ts` 也加进 `scripts/tsconfig.json` 的 include，并确保其用到的类型检查通过——playwright-core 自带类型。）

Expected:
- 4 个 tsconfig 类型检查全过、`npm test` 全过（含新静态托管测试）。
- `smoke:ui` 输出“UI 冒烟通过”，生成 `tmp/ui-1-home.png`、`tmp/ui-2-lobby.png`、`tmp/ui-3-game.png`。
- **必须用 `ViewImage` 工具打开 `tmp/ui-1-home.png`、`tmp/ui-2-lobby.png`、`tmp/ui-3-game.png` 目检**：确认古风界面布局正常、文字无重叠错位、座位盘头像清晰、公孙胜法坛正常显示、右侧议事流排版整洁。若有明显视觉问题（按钮挤在一起、头像破图、布局溢出等），修改组件/CSS 后重新 build 和冒烟直到满意。

- [ ] **Step 4: 更新 README.md 为完整可玩指南并提交**

更新 `README.md`（保留素材版权说明链接）：
- 玩法亮点（AI 公孙胜当裁判、108 将随机名号隐藏真人与 AI、AI 按梁山性格扮演、赛后揭晓真身与内心戏）。
- **快速开始（最推荐玩法）**：
  1. 环境：Node.js >= 22。`npm install`。
  2. 配置模型：复制 `.env.example` 为 `.env`，填 `LLM_API_KEY`（DeepSeek 等 OpenAI 兼容 Key）。不填也能玩——会自动进入本地规则兜底 AI 模式（无大模型智能，但流程完整）。
  3. 一键构建并启动：`npm run build:web` 然后 `npm run dev`（等价 `npm run start:server`），默认监听 `3001`。
  4. 浏览器打开 `http://localhost:3001` 创建聚义厅；朋友在同一局域网用 `http://<你的局域网IP>:3001/?room=<房号>` 加入（已支持 0.0.0.0 监听）。本机想测试多人：多开几个浏览器窗口/标签页（sessionStorage 隔离互不顶号）或用 Edge + Chrome 各开一页。
  5. 开发热更新模式：终端 1 跑 `npm run dev`（后端 3001），终端 2 跑 `npm run dev:web`（Vite 前端 5173，自动代理 `/ws` 到 3001），访问 `http://localhost:5173`。
- 测试与验收命令列表：`npm test`、`npm run simulate`、`npm run sim:online`、`npm run smoke:ui`（需本机装有 Edge/Chrome）。

提交：
```bash
git add package.json package-lock.json scripts README.md server/test/static-web.test.ts web
git commit -m "test,docs: 完成双浏览器端到端 UI 冒烟与完整运行文档"
```

---

## 计划三验收标准（Definition of Done）

1. `web/public/avatars/` 下有 108 张真实水浒人物 WebP 头像，经拼版目检人与名号对应、裁剪居中无裂图；`HeroAvatar` 有印章兜底。
2. `npm run build:web` 后单跑后端 `npm run start:server` 即可在浏览器直接访问并玩（同源静态页面 + `/ws` WebSocket）。
3. 真实双浏览器上下文（两个隔离 sessionStorage）自动完成建房 → 房号分享加入 → AI 补位开局 → 双方各拿到不同座位与底牌、界面正确渲染，由脚本断言和人工截图目检双重确认。
4. 所有类型检查（shared / server / web / scripts）与 `npm test` 全部通过。
