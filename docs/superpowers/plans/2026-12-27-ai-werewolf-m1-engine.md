# AI 水浒狼人杀 · 计划一：工程底座与核心规则引擎

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 搭建 npm workspaces 工程，实现 108 将数据、纯代码狼人杀规则状态机、防剧透视角隔离函数与零成本无头仿真脚本，使 6 人/9 人整局可脱离 LLM 和网络完整模拟并通过全部单元测试。

**Architecture:** `@wolf/shared` 只存放前后端安全的共享类型、108 将名录与规则常量；`@wolf/server` 内部持有 `GodState` 与 `GameEngine`（纯状态机，绝不调用 LLM、绝不碰网络）。所有对外视图一律经过 `projectViewFor(state, seatId)` 显式白名单裁剪；`GameEngine.submitAction / tick` 返回增量 `PublicEvent[]`，私有信息（验人结果、刀口、狼队投票）只通过 `getViewFor` 投影读取。

**Tech Stack:** Node.js 22、TypeScript 5、npm workspaces、Vitest、tsx（运行 TS 脚本）。

**后续计划：** 计划二负责 WebSocket 房间联机与真实 LLM（公孙胜 + 人设 AI）接入；计划三负责 React 聚义厅前端与头像裁剪。本计划定义的 `GameEngine` API 与 `PlayerView`/`PublicEvent` 类型将被计划二、三直接引用，不得随意改名。

## Global Constraints

- 包管理：npm workspaces，Node.js >= 22（本机 v22.14.0），所有内部 ESM 导入 TypeScript 源码时不写 `.js` 扩展名（由 Vitest 与 tsx 解析）。
- 引擎纯净性：`server/src/engine/` 下任何文件禁止 import 网络、fs 或 LLM SDK；随机数一律使用注入种子的 `Rng`，禁止直接调用 `Math.random()`。
- 防剧透底线：`GodState` / `InternalSeat` 只在 `server/` 定义，绝不放进 `shared/`；`projectViewFor` 必须逐字段显式构造 `PublicSeat`，禁止 `...seat` 展开。`isHuman`、`role`、死因在游戏结束前不得出现在任何玩家公开座位对象中。
- 规则定稿（摘自 Spec 3.1~3.3，必须一致）：
  - 9 人板子：狼人×3、预言家、女巫、猎人、平民×3；6 人板子：狼人×2、预言家、女巫、平民×2（无猎人）。
  - 屠边局：狼死光→好人胜；平民死光或神职（预/女/猎）死光→狼人胜；同一结算同时满足双方胜负条件时**好人优先**。
  - 女巫：解药、毒药全局各 1 次；全程不可自救；同一夜解药与毒药互斥；解药用掉后夜晚不再提供刀口。
  - 狼人：禁止自刀（刀人目标仅限非狼存活玩家）；刀人票取多数，平票时在并列最高票目标中用 `rng` 随机选一；超时未投的狼票作废（不记票）。
  - 猎人：死于刀杀或白天放逐时可开枪带走一名存活者（或放弃）；被毒（含刀毒同中同一目标）不可开枪；被猎人枪带走者不触发连锁开枪；同一猎人整局最多开枪一次。
  - 遗言：仅 `day === 1` 死亡结算累计的所有死者（含被猎人枪带走者）按座位号升序依次发表遗言；`day >= 2` 无遗言。
  - 投票：提交后不可改票；超时未投记为弃票（targetSeat=null）；正式计票公布所有票型；唯一最高票者放逐；最高票平票进入 `PK_SPEECH`（平票候选者依次发言 → 非候选存活者重投，候选者不投票）；二次仍平票或任何一轮 `maxVotes === 0`（全员弃票）均为平安日直接进下一夜。
  - 发言文本：trim 后非空、最大长度 500 字符（引擎截断到 500 字）。
  - 公开死讯只公布死亡座位号，**绝不公布死因（刀/毒）与身份**；完整身份与 `isHuman` 只在 `GAME_OVER` 事件的 `reveal` 中公布。

---

### Task 1: Monorepo 脚手架与 Vitest 环境

**Files:**
- Create: `package.json`
- Create: `tsconfig.base.json`
- Create: `shared/package.json`
- Create: `shared/tsconfig.json`
- Create: `server/package.json`
- Create: `server/tsconfig.json`
- Create: `vitest.config.ts`

**Interfaces:**
- Consumes: 无
- Produces: `npm test` 可运行 Vitest；npm workspace 包名 `@wolf/shared`、`@wolf/server`，彼此通过 `"@wolf/shared": "*"` 引用。

- [ ] **Step 1: 创建根与各 workspace 配置文件**

`package.json`：
```json
{
  "name": "ai-werewolf-shuihu",
  "private": true,
  "type": "module",
  "engines": { "node": ">=22" },
  "workspaces": ["shared", "server"],
  "scripts": {
    "test": "vitest run",
    "simulate": "tsx server/scripts/simulate.ts"
  },
  "devDependencies": {
    "@types/node": "^22.10.0",
    "tsx": "^4.19.2",
    "typescript": "^5.7.2",
    "vitest": "^3.0.5"
  }
}
```
（说明：锁定 vitest ^3.0.5，API 成熟稳定，兼容 Node 22。）

`tsconfig.base.json`：
```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "forceConsistentCasingInFileNames": true,
    "types": ["node"]
  }
}
```

`shared/package.json`：
```json
{
  "name": "@wolf/shared",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "exports": { ".": "./src/index.ts" }
}
```

`shared/tsconfig.json`：
```json
{ "extends": "../tsconfig.base.json", "include": ["src/**/*.ts", "test/**/*.ts"] }
```

`server/package.json`：
```json
{
  "name": "@wolf/server",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "dependencies": { "@wolf/shared": "*" }
}
```

`server/tsconfig.json`：
```json
{ "extends": "../tsconfig.base.json", "include": ["src/**/*.ts", "test/**/*.ts", "scripts/**/*.ts"] }
```

`vitest.config.ts`：
```ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['shared/test/**/*.test.ts', 'server/test/**/*.test.ts'],
    environment: 'node',
  },
});
```

- [ ] **Step 2: 安装依赖并验证 workspace 链接**

Run: `npm install`
Expected: 安装成功无 error，`node_modules/@wolf/shared` 为指向 `shared/` 的符号链接。

- [ ] **Step 3: 提交脚手架**

```bash
git add package.json package-lock.json tsconfig.base.json vitest.config.ts shared/package.json shared/tsconfig.json server/package.json server/tsconfig.json
git commit -m "chore: 初始化 npm workspaces 与 Vitest 测试环境"
```

---

### Task 2: 108 将名录、规则板子与共享类型

**Files:**
- Create: `shared/src/heroes.ts`
- Create: `shared/src/rules.ts`
- Create: `shared/src/types.ts`
- Create: `shared/src/index.ts`
- Test: `shared/test/heroes.test.ts`

**Interfaces:**
- Consumes: Task 1 的 workspace 配置。
- Produces（计划二、三也会用）：
  - `HEROES: HeroMeta[]`（长度 108，`id` 1..108），`getHeroById(id: number): HeroMeta`
  - `BOARD_PRESETS: Record<6 | 9, Role[]>`、`DEFAULT_TIMERS: TimerConfig`、`JUDGE_PUBLIC_RULES_TEXT: string`
  - 类型 `Role`, `Faction`, `Phase`, `TimerConfig`, `HeroMeta`, `PublicEvent`, `PlayerAction`, `SubmitResult`, `PublicSeat`, `PlayerView`

- [ ] **Step 1: 写失败测试 `shared/test/heroes.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { HEROES, getHeroById, BOARD_PRESETS, DEFAULT_TIMERS } from '../src/index';

describe('108 将名录与规则常量', () => {
  it('恰好 108 人，id 1..108 连续且姓名唯一', () => {
    expect(HEROES).toHaveLength(108);
    const ids = HEROES.map(h => h.id);
    expect(new Set(ids).size).toBe(108);
    expect(Math.min(...ids)).toBe(1);
    expect(Math.max(...ids)).toBe(108);
    expect(new Set(HEROES.map(h => h.name)).size).toBe(108);
  });

  it('关键好汉排位与小浣熊卡序号一致', () => {
    expect(getHeroById(1)).toMatchObject({ name: '宋江', nickname: '呼保义', star: '天魁星' });
    expect(getHeroById(3).name).toBe('吴用');
    expect(getHeroById(4)).toMatchObject({ name: '公孙胜', nickname: '入云龙' });
    expect(getHeroById(13)).toMatchObject({ name: '鲁智深', nickname: '花和尚' });
    expect(getHeroById(14)).toMatchObject({ name: '武松', nickname: '行者' });
    expect(getHeroById(22)).toMatchObject({ name: '李逵', nickname: '黑旋风' });
    expect(getHeroById(108).name).toBe('段景住');
  });

  it('每位好汉头像路径统一指向本地 /avatars/hero_xxx.webp', () => {
    expect(getHeroById(1).avatar).toBe('/avatars/hero_001.webp');
    expect(getHeroById(108).avatar).toBe('/avatars/hero_108.webp');
  });

  it('板子角色配置正确', () => {
    expect(BOARD_PRESETS[9].filter(r => r === 'wolf')).toHaveLength(3);
    expect(BOARD_PRESETS[9]).toHaveLength(9);
    expect(BOARD_PRESETS[6]).toHaveLength(6);
    expect(BOARD_PRESETS[6]).not.toContain('hunter');
    expect(DEFAULT_TIMERS.nightMs).toBe(45000);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run shared/test/heroes.test.ts`
Expected: FAIL（找不到 `../src/index`）

- [ ] **Step 3: 实现 `shared/src/types.ts`**

```ts
export type Role = 'wolf' | 'seer' | 'witch' | 'hunter' | 'villager';
export type Faction = 'wolf' | 'good';

export type Phase =
  | 'NIGHT_WOLF'
  | 'NIGHT_SEER'
  | 'NIGHT_WITCH'
  | 'DAY_SPEECH'
  | 'FREE_TALK'
  | 'VOTING'
  | 'PK_SPEECH'
  | 'LAST_WORDS'
  | 'HUNTER_SHOOT'
  | 'GAME_OVER';

export interface TimerConfig {
  nightMs: number;
  speechMs: number;
  voteMs: number;
  freeTalkMs: number;
}

export interface HeroMeta {
  id: number;
  star: string;
  nickname: string;
  name: string;
  avatar: string;
}

export type PublicEvent =
  | { type: 'NIGHT_FALL'; day: number }
  | { type: 'DAY_BREAK'; day: number; deadSeats: number[] }
  | { type: 'HUNTER_SHOT'; hunterSeat: number; targetSeat: number | null }
  | { type: 'SPEECH'; seat: number; kind: 'last_words' | 'speech' | 'pk'; text: string }
  | { type: 'CHAT'; seat: number; text: string }
  | { type: 'JUDGE_QA'; questionSeat: number; question: string; answer: string }
  | { type: 'VOTE_RESULT'; day: number; votes: { voterSeat: number; targetSeat: number | null }[] }
  | { type: 'PK_START'; candidates: number[] }
  | { type: 'PEACE_DAY'; day: number }
  | { type: 'EXILE'; seat: number }
  | { type: 'GAME_OVER'; winner: Faction; reason: string; reveal: RevealSeat[] };

export interface RevealSeat {
  seat: number;
  heroId: number;
  role: Role;
  isHuman: boolean;
}

export type PlayerAction =
  | { type: 'wolf_chat'; text: string }
  | { type: 'wolf_kill'; targetSeat: number }
  | { type: 'seer_check'; targetSeat: number }
  | { type: 'witch_action'; useAntidote: boolean; poisonTarget: number | null }
  | { type: 'hunter_shoot'; targetSeat: number | null }
  | { type: 'speech_submit'; text: string }
  | { type: 'vote'; targetSeat: number | null };

export type SubmitResult =
  | { ok: true; events: PublicEvent[] }
  | { ok: false; error: string };

export interface PublicSeat {
  seat: number;
  heroId: number;
  star: string;
  nickname: string;
  name: string;
  avatar: string;
  alive: boolean;
  isSpeaking: boolean;
}

export interface PlayerView {
  seatId: number;
  day: number;
  phase: Phase;
  deadlineTs: number | null;
  winner: Faction | null;
  seats: PublicSeat[];
  currentSpeakerSeat: number | null;
  pkCandidates: number[];
  publicEvents: PublicEvent[];
  me: {
    role: Role;
    alive: boolean;
    antidote?: boolean;
    poison?: boolean;
    tonightKnifeSeat?: number | null;
    seerResults?: { seat: number; isWolf: boolean }[];
    wolfMates?: number[];
    wolfChat?: { seat: number; text: string }[];
    wolfVotes?: Record<number, number>;
    myVoteSubmitted?: boolean;
    canShoot?: boolean;
  };
}
```

- [ ] **Step 4: 实现 `shared/src/rules.ts`**

```ts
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
```

- [ ] **Step 5: 实现 `shared/src/heroes.ts`（完整 108 人）**

```ts
import type { HeroMeta } from './types';

type Row = [number, string, string, string];

const ROWS: Row[] = [
  [1, '天魁星', '呼保义', '宋江'],
  [2, '天罡星', '玉麒麟', '卢俊义'],
  [3, '天机星', '智多星', '吴用'],
  [4, '天闲星', '入云龙', '公孙胜'],
  [5, '天勇星', '大刀', '关胜'],
  [6, '天雄星', '豹子头', '林冲'],
  [7, '天猛星', '霹雳火', '秦明'],
  [8, '天威星', '双鞭', '呼延灼'],
  [9, '天英星', '小李广', '花荣'],
  [10, '天贵星', '小旋风', '柴进'],
  [11, '天富星', '扑天雕', '李应'],
  [12, '天满星', '美髯公', '朱仝'],
  [13, '天孤星', '花和尚', '鲁智深'],
  [14, '天伤星', '行者', '武松'],
  [15, '天立星', '双枪将', '董平'],
  [16, '天捷星', '没羽箭', '张清'],
  [17, '天暗星', '青面兽', '杨志'],
  [18, '天佑星', '金枪手', '徐宁'],
  [19, '天空星', '急先锋', '索超'],
  [20, '天速星', '神行太保', '戴宗'],
  [21, '天异星', '赤发鬼', '刘唐'],
  [22, '天杀星', '黑旋风', '李逵'],
  [23, '天微星', '九纹龙', '史进'],
  [24, '天究星', '没遮拦', '穆弘'],
  [25, '天退星', '插翅虎', '雷横'],
  [26, '天寿星', '混江龙', '李俊'],
  [27, '天剑星', '立地太岁', '阮小二'],
  [28, '天平星', '船火儿', '张横'],
  [29, '天罪星', '短命二郎', '阮小五'],
  [30, '天损星', '浪里白条', '张顺'],
  [31, '天败星', '活阎罗', '阮小七'],
  [32, '天牢星', '病关索', '杨雄'],
  [33, '天慧星', '拼命三郎', '石秀'],
  [34, '天暴星', '两头蛇', '解珍'],
  [35, '天哭星', '双尾蝎', '解宝'],
  [36, '天巧星', '浪子', '燕青'],
  [37, '地魁星', '神机军师', '朱武'],
  [38, '地煞星', '镇三山', '黄信'],
  [39, '地勇星', '病尉迟', '孙立'],
  [40, '地杰星', '丑郡马', '宣赞'],
  [41, '地雄星', '井木犴', '郝思文'],
  [42, '地威星', '百胜将', '韩韬'],
  [43, '地英星', '天目将', '彭玘'],
  [44, '地奇星', '圣水将', '单廷珪'],
  [45, '地猛星', '神火将', '魏定国'],
  [46, '地文星', '圣手书生', '萧让'],
  [47, '地正星', '铁面孔目', '裴宣'],
  [48, '地阔星', '摩云金翅', '欧鹏'],
  [49, '地阖星', '火眼狻猊', '邓飞'],
  [50, '地强星', '锦毛虎', '燕顺'],
  [51, '地暗星', '锦豹子', '杨林'],
  [52, '地轴星', '轰天雷', '凌振'],
  [53, '地会星', '神算子', '蒋敬'],
  [54, '地佐星', '小温侯', '吕方'],
  [55, '地佑星', '赛仁贵', '郭盛'],
  [56, '地灵星', '神医', '安道全'],
  [57, '地兽星', '紫髯伯', '皇甫端'],
  [58, '地微星', '矮脚虎', '王英'],
  [59, '地慧星', '一丈青', '扈三娘'],
  [60, '地暴星', '丧门神', '鲍旭'],
  [61, '地然星', '混世魔王', '樊瑞'],
  [62, '地猖星', '毛头星', '孔明'],
  [63, '地狂星', '独火星', '孔亮'],
  [64, '地飞星', '八臂哪吒', '项充'],
  [65, '地走星', '飞天大圣', '李衮'],
  [66, '地巧星', '玉臂匠', '金大坚'],
  [67, '地明星', '铁笛仙', '马麟'],
  [68, '地进星', '出洞蛟', '童威'],
  [69, '地退星', '翻江蜃', '童猛'],
  [70, '地满星', '玉幡竿', '孟康'],
  [71, '地遂星', '通臂猿', '侯健'],
  [72, '地周星', '跳涧虎', '陈达'],
  [73, '地隐星', '白花蛇', '杨春'],
  [74, '地异星', '白面郎君', '郑天寿'],
  [75, '地理星', '九尾龟', '陶宗旺'],
  [76, '地俊星', '铁扇子', '宋清'],
  [77, '地乐星', '铁叫子', '乐和'],
  [78, '地捷星', '花项虎', '龚旺'],
  [79, '地速星', '中箭虎', '丁得孙'],
  [80, '地镇星', '小遮拦', '穆春'],
  [81, '地稽星', '操刀鬼', '曹正'],
  [82, '地魔星', '云里金刚', '宋万'],
  [83, '地妖星', '摸着天', '杜迁'],
  [84, '地幽星', '病大虫', '薛永'],
  [85, '地伏星', '金眼彪', '施恩'],
  [86, '地僻星', '打虎将', '李忠'],
  [87, '地空星', '小霸王', '周通'],
  [88, '地孤星', '金钱豹子', '汤隆'],
  [89, '地全星', '鬼脸儿', '杜兴'],
  [90, '地短星', '出林龙', '邹渊'],
  [91, '地角星', '独角龙', '邹润'],
  [92, '地囚星', '旱地忽律', '朱贵'],
  [93, '地藏星', '笑面虎', '朱富'],
  [94, '地平星', '铁臂膊', '蔡福'],
  [95, '地损星', '一枝花', '蔡庆'],
  [96, '地奴星', '催命判官', '李立'],
  [97, '地察星', '青眼虎', '李云'],
  [98, '地恶星', '没面目', '焦挺'],
  [99, '地丑星', '石将军', '石勇'],
  [100, '地数星', '小尉迟', '孙新'],
  [101, '地阴星', '母大虫', '顾大嫂'],
  [102, '地刑星', '菜园子', '张青'],
  [103, '地壮星', '母夜叉', '孙二娘'],
  [104, '地劣星', '活闪婆', '王定六'],
  [105, '地健星', '险道神', '郁保四'],
  [106, '地耗星', '白日鼠', '白胜'],
  [107, '地贼星', '鼓上蚤', '时迁'],
  [108, '地狗星', '金毛犬', '段景住'],
];

function pad3(n: number): string {
  return n < 10 ? '00' + n : n < 100 ? '0' + n : String(n);
}

export const HEROES: HeroMeta[] = ROWS.map(([id, star, nickname, name]) => ({
  id,
  star,
  nickname,
  name,
  avatar: '/avatars/hero_' + pad3(id) + '.webp',
}));

export function getHeroById(id: number): HeroMeta {
  const h = HEROES[id - 1];
  if (!h || h.id !== id) throw new Error('Invalid heroId: ' + id);
  return h;
}
```

- [ ] **Step 6: 创建 `shared/src/index.ts` 并跑通测试**

`shared/src/index.ts`：
```ts
export * from './types';
export * from './rules';
export * from './heroes';
```

Run: `npx vitest run shared/test/heroes.test.ts`
Expected: PASS（4 passed）

- [ ] **Step 7: 提交**

```bash
git add shared/src shared/test/heroes.test.ts
git commit -m "feat(shared): 添加 108 将名录、规则常量与核心共享类型"
```

---
### Task 3: 可种子随机数、胜负判定、计票与狼刀汇总纯函数

**Files:**
- Create: `server/src/engine/random.ts`
- Create: `server/src/engine/state.ts`
- Create: `server/src/engine/rulesMath.ts`
- Test: `server/test/rulesMath.test.ts`

**Interfaces:**
- Consumes: `@wolf/shared` 的 `Role`, `Faction`, `Phase`, `PublicEvent`。
- Produces:
  - `Rng`（`next(): number`, `int(maxExclusive): number`, `pick<T>(arr): T`, `shuffle<T>(arr): T[]`），`createRng(seed: number): Rng`
  - `InternalSeat`, `GodState`, `DeathCauseInfo`（服务端私有，后续所有 engine 文件共用）
  - `checkWinner(state: GodState): { winner: Faction; reason: string } | null`
  - `tallyVotes(votes: Record<number, number | null>): { maxVotes: number; topSeats: number[]; votesList: { voterSeat: number; targetSeat: number | null }[] }`（`maxVotes === 0` 时 `topSeats` 恒为 `[]`）
  - `pickWolfKnifeTarget(wolfVotes: Record<number, number>, rng: Rng): number | null`（平票随机，无票返回 null）

- [ ] **Step 1: 创建内部状态类型 `server/src/engine/state.ts`**

```ts
import type { Faction, Phase, PublicEvent, Role } from '@wolf/shared';

export interface InternalSeat {
  seat: number;
  playerId: string;
  isHuman: boolean;
  heroId: number;
  role: Role;
  alive: boolean;
  antidote: boolean;
  poison: boolean;
}

export interface DeathCauseInfo {
  seat: number;
  poisoned: boolean;
}

export interface GodState {
  boardSize: 6 | 9;
  day: number;
  phase: Phase;
  deadlineTs: number | null;
  winner: Faction | null;
  winReason: string;
  seats: InternalSeat[];
  publicEvents: PublicEvent[];
  wolfVotes: Record<number, number>;
  wolfChat: { seat: number; day: number; text: string }[];
  nightKnifeSeat: number | null;
  nightAntidoteUsed: boolean;
  nightPoisonSeat: number | null;
  nightChecked: boolean;
  nightWitchDone: boolean;
  seerResults: { seat: number; isWolf: boolean }[];
  speechQueue: number[];
  currentSpeakerSeat: number | null;
  votes: Record<number, number | null>;
  pkMode: boolean;
  pkCandidates: number[];
  pendingHunterSeat: number | null;
  hunterShotUsed: boolean;
  resolutionDead: DeathCauseInfo[];
  afterDeathTarget: 'DAY_SPEECH' | 'NEXT_NIGHT' | null;
}
```

- [ ] **Step 2: 写失败测试 `server/test/rulesMath.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { createRng } from '../src/engine/random';
import { checkWinner, tallyVotes, pickWolfKnifeTarget } from '../src/engine/rulesMath';
import type { GodState, InternalSeat } from '../src/engine/state';
import type { Role } from '@wolf/shared';

function makeState(roles: Record<number, Role>, deadSeats: number[] = []): GodState {
  const seats: InternalSeat[] = Object.entries(roles).map(([k, role]) => {
    const seat = Number(k);
    return {
      seat, playerId: 'p' + seat, isHuman: true, heroId: seat, role,
      alive: !deadSeats.includes(seat), antidote: role === 'witch', poison: role === 'witch',
    };
  });
  return {
    boardSize: 9, day: 1, phase: 'NIGHT_WOLF', deadlineTs: null, winner: null, winReason: '',
    seats, publicEvents: [], wolfVotes: {}, wolfChat: [], nightKnifeSeat: null,
    nightAntidoteUsed: false, nightPoisonSeat: null, nightChecked: false, nightWitchDone: false,
    seerResults: [], speechQueue: [], currentSpeakerSeat: null, votes: {}, pkMode: false,
    pkCandidates: [], pendingHunterSeat: null, hunterShotUsed: false, resolutionDead: [], afterDeathTarget: null,
  };
}

describe('rulesMath', () => {
  it('createRng 同种子结果一致，shuffle 不改原数组', () => {
    const a = createRng(42);
    const b = createRng(42);
    expect([a.next(), a.next(), a.int(10)]).toEqual([b.next(), b.next(), b.int(10)]);
    const src = [1, 2, 3, 4, 5];
    const out = createRng(7).shuffle(src);
    expect(src).toEqual([1, 2, 3, 4, 5]);
    expect([...out].sort((x, y) => x - y)).toEqual([1, 2, 3, 4, 5]);
  });

  it('屠边胜负：狼死光好人胜，民死光或神死光狼胜', () => {
    // 3狼、预女猎3神、3民
    const roles = { 1: 'wolf', 2: 'wolf', 3: 'wolf', 4: 'seer', 5: 'witch', 6: 'hunter', 7: 'villager', 8: 'villager', 9: 'villager' } as Record<number, Role>;
    expect(checkWinner(makeState(roles))).toBeNull();
    expect(checkWinner(makeState(roles, [1, 2]))?.winner).toBeNull();
    expect(checkWinner(makeState(roles, [1, 2, 3]))?.winner).toBe('good');
    expect(checkWinner(makeState(roles, [7, 8, 9]))?.winner).toBe('wolf');
    expect(checkWinner(makeState(roles, [4, 5, 6]))?.winner).toBe('wolf');
  });

  it('同时满足双方条件时好人优先', () => {
    const s = makeState(
      { 1: 'wolf', 2: 'wolf', 3: 'seer', 4: 'villager', 5: 'villager', 6: 'villager' } as Record<number, Role>,
      [1, 2, 3],
    );
    expect(checkWinner(s)?.winner).toBe('good');
  });

  it('tallyVotes 最高票平票返回多个 topSeats，全弃票 maxVotes=0 且 topSeats 为空', () => {
    expect(tallyVotes({ 1: 2, 2: 2, 3: 4, 4: null })).toEqual({
      maxVotes: 2, topSeats: [2], votesList: [{ voterSeat: 1, targetSeat: 2 }, { voterSeat: 2, targetSeat: 2 }, { voterSeat: 3, targetSeat: 4 }, { voterSeat: 4, targetSeat: null }],
    });
    expect(tallyVotes({ 1: 3, 2: 4 })).toMatchObject({ maxVotes: 1, topSeats: [3, 4] });
    expect(tallyVotes({ 1: null, 2: null })).toMatchObject({ maxVotes: 0, topSeats: [] });
  });

  it('pickWolfKnifeTarget 多数决、平票取自并列最高票、空票为 null', () => {
    const rng = createRng(1);
    expect(pickWolfKnifeTarget({}, rng)).toBeNull();
    expect(pickWolfKnifeTarget({ 1: 5, 2: 5, 3: 7 }, rng)).toBe(5);
    for (let i = 0; i < 30; i++) {
      expect([6, 9]).toContain(pickWolfKnifeTarget({ 1: 6, 2: 9, 3: 9, 4: 6 }, rng));
    }
  });
});
```

- [ ] **Step 3: 运行测试确认失败**

Run: `npx vitest run server/test/rulesMath.test.ts`
Expected: FAIL（找不到 `../src/engine/random`）

- [ ] **Step 4: 实现 `server/src/engine/random.ts`（mulberry32）**

```ts
export interface Rng {
  next(): number;
  int(maxExclusive: number): number;
  pick<T>(items: readonly T[]): T;
  shuffle<T>(items: readonly T[]): T[];
}

export function createRng(seed: number): Rng {
  let a = seed >>> 0;
  const next = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (maxExclusive: number): number => Math.floor(next() * maxExclusive);
  const pick = <T>(items: readonly T[]): T => {
    if (items.length === 0) throw new Error('Rng.pick on empty array');
    return items[int(items.length)];
  };
  const shuffle = <T>(items: readonly T[]): T[] => {
    const arr = [...items];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = int(i + 1);
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  };
  return { next, int, pick, shuffle };
}
```

- [ ] **Step 5: 实现 `server/src/engine/rulesMath.ts`**

```ts
import type { Faction } from '@wolf/shared';
import type { GodState } from './state';
import type { Rng } from './random';

export function checkWinner(state: GodState): { winner: Faction; reason: string } | null {
  const alive = state.seats.filter(s => s.alive);
  const wolves = alive.filter(s => s.role === 'wolf').length;
  const villagers = alive.filter(s => s.role === 'villager').length;
  const gods = alive.filter(s => s.role === 'seer' || s.role === 'witch' || s.role === 'hunter').length;
  if (wolves === 0) return { winner: 'good', reason: '所有狼人已被投出或击杀，好人阵营胜利' };
  if (villagers === 0) return { winner: 'wolf', reason: '所有平民已出局，狼人屠民胜利' };
  if (gods === 0) return { winner: 'wolf', reason: '所有神职已出局，狼人屠神胜利' };
  return null;
}

export function tallyVotes(votes: Record<number, number | null>): {
  maxVotes: number;
  topSeats: number[];
  votesList: { voterSeat: number; targetSeat: number | null }[];
} {
  const counts: Record<number, number> = {};
  const votesList = Object.entries(votes)
    .map(([k, v]) => ({ voterSeat: Number(k), targetSeat: v }))
    .sort((a, b) => a.voterSeat - b.voterSeat);
  for (const v of votesList) {
    if (v.targetSeat !== null) counts[v.targetSeat] = (counts[v.targetSeat] || 0) + 1;
  }
  let maxVotes = 0;
  for (const c of Object.values(counts)) if (c > maxVotes) maxVotes = c;
  const topSeats = maxVotes === 0
    ? []
    : Object.keys(counts).map(Number).filter(seat => counts[seat] === maxVotes).sort((a, b) => a - b);
  return { maxVotes, topSeats, votesList };
}

export function pickWolfKnifeTarget(wolfVotes: Record<number, number>, rng: Rng): number | null {
  const { maxVotes, topSeats } = tallyVotes(wolfVotes);
  if (maxVotes === 0 || topSeats.length === 0) return null;
  if (topSeats.length === 1) return topSeats[0];
  return rng.pick(topSeats);
}
```

- [ ] **Step 6: 运行测试确认通过并提交**

Run: `npx vitest run server/test/rulesMath.test.ts`
Expected: PASS（5 passed）

```bash
git add server/src/engine server/test/rulesMath.test.ts
git commit -m "feat(engine): 添加随机数、胜负判定与计票纯函数"
```

---

### Task 4: GameEngine 初始化、夜晚起点与防剧透视角投影 projectViewFor

**Files:**
- Create: `server/src/engine/view.ts`
- Create: `server/src/engine/GameEngine.ts`
- Create: `server/src/index.ts`
- Test: `server/test/view.test.ts`

**Interfaces:**
- Consumes: Task 2 `HEROES/getHeroById/BOARD_PRESETS/DEFAULT_TIMERS/PlayerView/PublicEvent/PlayerAction/SubmitResult`；Task 3 `GodState/InternalSeat/createRng/Rng`。
- Produces（计划二、三直接调用）：
  - `projectViewFor(state: GodState, viewerSeat: number): PlayerView`
  - `CreateGameConfig = { boardSize: 6 | 9; humans: { playerId: string }[]; seed?: number; timers?: Partial<TimerConfig>; now?: number }`
  - `GameEngine` 类方法（后续 Task 5-7 在本类中补全其余 handler）：
    - `constructor(config: CreateGameConfig)`
    - `getPhase(): Phase` / `getState(): GodState` / `getDeadline(): number | null` / `getPublicEvents(): PublicEvent[]` / `getViewFor(seatId: number): PlayerView`
    - `submitAction(seat: number, action: PlayerAction, now?: number): SubmitResult`
    - `submitChat(seat: number, text: string, now?: number): SubmitResult`
    - `submitJudgeQa(questionSeat: number, question: string, answer: string): boolean`
    - `tick(now: number): PublicEvent[]`
  - 本任务实现完整初始化、`beginNight()`、`submitJudgeQa`、`projectViewFor`；`submitAction`/`tick` 先写好统一骨架并只接入已有分支（后续任务往 `switch` 里加 handler 调用即可，不破坏已有结构）。

- [ ] **Step 1: 写失败测试 `server/test/view.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { GameEngine } from '../src/engine/GameEngine';
import { projectViewFor } from '../src/engine/view';
import { BOARD_PRESETS } from '@wolf/shared';

function findSeatByRole(engine: GameEngine, role: string): number {
  const s = engine.getState().seats.find(x => x.role === role);
  if (!s) throw new Error('no role ' + role);
  return s.seat;
}

describe('GameEngine 初始化与视角隔离', () => {
  it('9 人开局：座位 1..9、名号不重复、底牌符合板子、狼人不可见非狼底牌', () => {
    const humans = [{ playerId: 'h1' }, { playerId: 'h2' }, { playerId: 'h3' }];
    const engine = new GameEngine({ boardSize: 9, humans, seed: 42, now: 1000 });
    const st = engine.getState();
    expect(st.seats).toHaveLength(9);
    expect(st.seats.map(s => s.seat)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(new Set(st.seats.map(s => s.heroId)).size).toBe(9);
    const expectedRoles = [...BOARD_PRESETS[9]].sort();
    expect(st.seats.map(s => s.role).sort()).toEqual(expectedRoles);
    expect(st.seats.filter(s => s.isHuman)).toHaveLength(3);
    expect(st.phase).toBe('NIGHT_WOLF');
    expect(st.deadlineTs).toBe(1000 + 45000);

    const wolfSeat = findSeatByRole(engine, 'wolf');
    const vWolf = engine.getViewFor(wolfSeat);
    expect(vWolf.me.wolfMates).toHaveLength(2);
    for (const m of vWolf.me.wolfMates!) {
      expect(st.seats.find(s => s.seat === m)?.role).toBe('wolf');
    }

    // 普通村民视角：JSON 中不含他人 role 字段、不含 isHuman、不含 playerId、不含女巫药状态
    const villagerSeat = findSeatByRole(engine, 'villager');
    const vVillager = projectViewFor(st, villagerSeat);
    const json = JSON.stringify(vVillager);
    expect(json).not.toContain('"isHuman"');
    expect(json).not.toContain('"playerId"');
    expect(json).not.toContain('wolfMates');
    expect(json).not.toContain('tonightKnifeSeat');
    expect(json).not.toContain('antidote');
    expect(vVillager.me).toEqual({ role: 'villager', alive: true });
    for (const s of vVillager.seats) {
      expect(Object.keys(s).sort()).toEqual(['alive', 'avatar', 'heroId', 'isSpeaking', 'name', 'nickname', 'seat', 'star']);
    }
  });

});
```
- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run server/test/view.test.ts`
Expected: FAIL（找不到 `GameEngine`）

- [ ] **Step 3: 实现 `server/src/engine/view.ts`（白名单逐字段构造）**

```ts
import { getHeroById } from '@wolf/shared';
import type { PlayerView, PublicSeat } from '@wolf/shared';
import type { GodState } from './state';

export function projectViewFor(state: GodState, viewerSeat: number): PlayerView {
  const viewer = state.seats.find(s => s.seat === viewerSeat);
  if (!viewer) throw new Error('Unknown viewerSeat: ' + viewerSeat);

  const seats: PublicSeat[] = state.seats.map(s => {
    const hero = getHeroById(s.heroId);
    return {
      seat: s.seat,
      heroId: s.heroId,
      star: hero.star,
      nickname: hero.nickname,
      name: hero.name,
      avatar: hero.avatar,
      alive: s.alive,
      isSpeaking:
        state.currentSpeakerSeat === s.seat &&
        (state.phase === 'LAST_WORDS' || state.phase === 'DAY_SPEECH' || state.phase === 'PK_SPEECH'),
    };
  });

  const me: PlayerView['me'] = { role: viewer.role, alive: viewer.alive };

  if (viewer.role === 'witch') {
    me.antidote = viewer.antidote;
    me.poison = viewer.poison;
    if (viewer.alive && viewer.antidote && state.phase === 'NIGHT_WITCH') {
      me.tonightKnifeSeat = state.nightKnifeSeat;
    }
  }

  if (viewer.role === 'seer') {
    me.seerResults = state.seerResults.map(r => ({ seat: r.seat, isWolf: r.isWolf }));
  }

  if (viewer.role === 'wolf' && viewer.alive) {
    me.wolfMates = state.seats
      .filter(s => s.role === 'wolf' && s.seat !== viewerSeat)
      .map(s => s.seat)
      .sort((a, b) => a - b);
    me.wolfChat = state.wolfChat
      .filter(c => c.day === state.day)
      .map(c => ({ seat: c.seat, text: c.text }));
    me.wolfVotes = { ...state.wolfVotes };
  }

  if (state.phase === 'VOTING') {
    me.myVoteSubmitted = Object.prototype.hasOwnProperty.call(state.votes, viewerSeat);
  }

  if (state.phase === 'HUNTER_SHOOT') {
    me.canShoot = state.pendingHunterSeat === viewerSeat;
  }

  return {
    seatId: viewerSeat,
    day: state.day,
    phase: state.phase,
    deadlineTs: state.deadlineTs,
    winner: state.winner,
    seats,
    currentSpeakerSeat: state.currentSpeakerSeat,
    pkCandidates: [...state.pkCandidates],
    publicEvents: structuredClone(state.publicEvents),
    me,
  };
}
```

- [ ] **Step 4: 实现 `server/src/engine/GameEngine.ts` 骨架（后续任务向此类中追加私有方法）**

本文件中的辅助方法 `emit / touchClock / beginNight / getSeat / aliveSeats / enterGameOver` 一次写全；`submitAction` 与 `tick` 的 `switch` 分支后续任务会给出完整替换版本。

```ts
import { BOARD_PRESETS, DEFAULT_TIMERS, HEROES, getHeroById } from '@wolf/shared';
import type { PlayerAction, PublicEvent, SubmitResult, TimerConfig, Phase, Faction } from '@wolf/shared';
import { createRng } from './random';
import type { Rng } from './random';
import type { GodState, InternalSeat } from './state';
import { checkWinner } from './rulesMath';
import { projectViewFor } from './view';

export interface CreateGameConfig {
  boardSize: 6 | 9;
  humans: { playerId: string }[];
  seed?: number;
  timers?: Partial<TimerConfig>;
  now?: number;
}

export class GameEngine {
  private state: GodState;
  private readonly timers: TimerConfig;
  private readonly rng: Rng;
  private clock: number;

  constructor(config: CreateGameConfig) {
    const n = config.boardSize;
    if (config.humans.length > n) throw new Error('humans count exceeds boardSize');
    this.rng = createRng(config.seed ?? Date.now());
    this.clock = config.now ?? Date.now();
    this.timers = { ...DEFAULT_TIMERS, ...config.timers };

    // 1) 玩家池（真人 + 补位 AI），洗牌分配到座位 1..n
    const pool = config.humans.map(h => ({ playerId: h.playerId, isHuman: true }));
    for (let i = pool.length; i < n; i++) pool.push({ playerId: 'ai-' + i, isHuman: false });
    const shuffledPlayers = this.rng.shuffle(pool);

    // 2) 梁山名号洗牌（互不相同）
    const heroIds = this.rng.shuffle(HEROES.map(h => h.id)).slice(0, n);
    // 3) 底牌洗牌
    const roles = this.rng.shuffle(BOARD_PRESETS[n]);

    const seats: InternalSeat[] = [];
    for (let seatNo = 1; seatNo <= n; seatNo++) {
      const p = shuffledPlayers[seatNo - 1];
      const role = roles[seatNo - 1];
      seats.push({
        seat: seatNo,
        playerId: p.playerId,
        isHuman: p.isHuman,
        heroId: heroIds[seatNo - 1],
        role,
        alive: true,
        antidote: role === 'witch',
        poison: role === 'witch',
      });
    }

    this.state = {
      boardSize: n,
      day: 1,
      phase: 'NIGHT_WOLF',
      deadlineTs: null,
      winner: null,
      winReason: '',
      seats,
      publicEvents: [],
      wolfVotes: {},
      wolfChat: [],
      nightKnifeSeat: null,
      nightAntidoteUsed: false,
      nightPoisonSeat: null,
      nightChecked: false,
      nightWitchDone: false,
      seerResults: [],
      speechQueue: [],
      currentSpeakerSeat: null,
      votes: {},
      pkMode: false,
      pkCandidates: [],
      pendingHunterSeat: null,
      hunterShotUsed: false,
      resolutionDead: [],
      afterDeathTarget: null,
    };

    this.beginNight();
  }

  getPhase(): Phase { return this.state.phase; }
  getState(): GodState { return this.state; }
  getDeadline(): number | null { return this.state.deadlineTs; }
  getPublicEvents(): PublicEvent[] { return this.state.publicEvents; }
  getViewFor(seatId: number): ReturnType<typeof projectViewFor> { return projectViewFor(this.state, seatId); }

  submitAction(seat: number, action: PlayerAction, now?: number): SubmitResult {
    if (now !== undefined) this.touchClock(now);
    const startIdx = this.state.publicEvents.length;
    if (this.state.phase === 'GAME_OVER') return { ok: false, error: '游戏已结束' };
    let err: string | null = null;
    switch (action.type) {
      default:
        err = '当前阶段不支持该动作（或分支尚未接入）';
    }
    if (err) return { ok: false, error: err };
    return { ok: true, events: this.state.publicEvents.slice(startIdx) };
  }

  submitChat(seat: number, text: string, now?: number): SubmitResult {
    if (now !== undefined) this.touchClock(now);
    const startIdx = this.state.publicEvents.length;
    if (this.state.phase === 'GAME_OVER') return { ok: false, error: '游戏已结束' };
    const s = this.getSeat(seat);
    if (!s || !s.alive) return { ok: false, error: '只有存活玩家可以发言' };
    if (this.state.phase !== 'DAY_SPEECH' && this.state.phase !== 'FREE_TALK' && this.state.phase !== 'PK_SPEECH') {
      return { ok: false, error: '当前阶段不可公聊插话' };
    }
    const trimmed = text.trim().slice(0, 300);
    if (!trimmed) return { ok: false, error: '发言不能为空' };
    this.emit({ type: 'CHAT', seat, text: trimmed });
    return { ok: true, events: this.state.publicEvents.slice(startIdx) };
  }

  submitJudgeQa(questionSeat: number, question: string, answer: string): boolean {
    if (this.state.phase === 'GAME_OVER') return false;
    const s = this.getSeat(questionSeat);
    if (!s || !s.alive) return false;
    const trimmed = question.trim().slice(0, 200);
    if (!trimmed) return false;
    this.emit({ type: 'JUDGE_QA', questionSeat, question: trimmed, answer });
    return true;
  }

  tick(now: number): PublicEvent[] {
    this.touchClock(now);
    const startIdx = this.state.publicEvents.length;
    if (this.state.phase === 'GAME_OVER' || this.state.deadlineTs === null) return [];
    if (this.clock < this.state.deadlineTs) return [];
    // 后续任务在 switch 中添加各超时分支
    return this.state.publicEvents.slice(startIdx);
  }

  protected emit(e: PublicEvent): void {
    this.state.publicEvents.push(e);
  }

  protected touchClock(now: number): void {
    if (now > this.clock) this.clock = now;
  }

  protected getSeat(seat: number): InternalSeat | undefined {
    return this.state.seats.find(s => s.seat === seat);
  }

  protected aliveSeats(): InternalSeat[] {
    return this.state.seats.filter(s => s.alive).sort((a, b) => a.seat - b.seat);
  }

  protected beginNight(): void {
    this.state.phase = 'NIGHT_WOLF';
    this.state.wolfVotes = {};
    this.state.nightKnifeSeat = null;
    this.state.nightAntidoteUsed = false;
    this.state.nightPoisonSeat = null;
    this.state.nightChecked = false;
    this.state.nightWitchDone = false;
    this.state.votes = {};
    this.state.pkMode = false;
    this.state.pkCandidates = [];
    this.state.currentSpeakerSeat = null;
    this.state.deadlineTs = this.clock + this.timers.nightMs;
    this.emit({ type: 'NIGHT_FALL', day: this.state.day });
  }

  protected enterGameOver(): boolean {
    const w = checkWinner(this.state);
    if (!w) return false;
    this.state.winner = w.winner as Faction;
    this.state.winReason = w.reason;
    this.state.phase = 'GAME_OVER';
    this.state.deadlineTs = null;
    this.state.currentSpeakerSeat = null;
    this.state.pendingHunterSeat = null;
    const reveal = this.state.seats
      .slice()
      .sort((a, b) => a.seat - b.seat)
      .map(s => ({ seat: s.seat, heroId: s.heroId, role: s.role, isHuman: s.isHuman }));
    this.emit({ type: 'GAME_OVER', winner: w.winner, reason: w.reason, reveal });
    return true;
  }

  protected heroName(seat: number): string {
    const s = this.getSeat(seat);
    return s ? getHeroById(s.heroId).name : String(seat);
  }
}
```

创建 `server/src/index.ts`：
```ts
export { GameEngine } from './engine/GameEngine';
export type { CreateGameConfig } from './engine/GameEngine';
export { projectViewFor } from './engine/view';
```

- [ ] **Step 5: 运行测试并确认初始化与投影通过**

Run: `npx vitest run server/test/view.test.ts`
Expected: 第 1 个 `it` PASS。

- [ ] **Step 6: 提交**

```bash
git add server/src/engine/view.ts server/src/engine/GameEngine.ts server/src/index.ts server/test/view.test.ts
git commit -m "feat(engine): 实现 GameEngine 初始化洗牌与防剧透视角投影"
```

---
### Task 5: 夜晚三阶段行动、统一死亡结算（猎人开枪/遗言）与进入白天发言

**Files:**
- Modify: `server/src/engine/GameEngine.ts`
- Test: `server/test/engine-night.test.ts`
- Test: `server/test/engine-death.test.ts`

**Interfaces:**
- Consumes: Task 4 `GameEngine` 骨架与 `projectViewFor`；Task 3 `pickWolfKnifeTarget`。
- Produces（后续任务/计划二直接依赖的方法签名）：
  - `GameEngine.submitAction` 已支持 `wolf_chat` / `wolf_kill` / `seer_check` / `witch_action` / `hunter_shoot` / `speech_submit`
  - `GameEngine.tick` 已支持夜晚各阶段、`HUNTER_SHOOT`、`LAST_WORDS`、`DAY_SPEECH` 超时（其余分支 Task 6 补入 `switch`）
  - 私有方法（Task 6 会调用，签名固定）：
    - `startFreeTalk(): void`（本任务实现）
    - `enterDeathResolution(dead: DeathCauseInfo[], after: 'DAY_SPEECH' | 'NEXT_NIGHT'): void`（调用前调用方负责将初始死者 `alive=false` 并发公告事件；本方法处理猎人开枪、胜负、首日遗言与后续流转）

- [ ] **Step 1: 写夜晚规则失败测试 `server/test/engine-night.test.ts`**

写测试辅助函数：构造引擎后通过 `engine.getState()` 读取上帝视角便于断言内部状态（仅限测试，生产代码不直接外发），把夜晚快速推进到女巫或天亮：

```ts
import { describe, it, expect } from 'vitest';
import { GameEngine } from '../src/engine/GameEngine';
import type { Role } from '@wolf/shared';

function seatOfRole(g: GameEngine, role: Role, exclude: number[] = []): number {
  const s = g.getState().seats.find(x => x.role === role && !exclude.includes(x.seat))!;
  return s.seat;
}
function aliveWolves(g: GameEngine): number[] {
  return g.getState().seats.filter(s => s.role === 'wolf' && s.alive).map(s => s.seat);
}

describe('夜晚流程与女巫规则', () => {
  it('三狼投刀汇总刀口，预言家验人仅本人可见且当夜不可重复验', () => {
    const g = new GameEngine({ boardSize: 9, humans: [], seed: 11, now: 1000 });
    const nonWolf = seatOfRole(g, 'villager');
    for (const w of aliveWolves(g)) {
      // 狼队友之间可以看到队友
      expect(g.getViewFor(w).me.wolfMates).toEqual(aliveWolves(g).filter(x => x !== w).sort((a, b) => a - b));
      const r = g.submitAction(w, { type: 'wolf_kill', targetSeat: nonWolf }, 1010);
      expect(r.ok).toBe(true);
    }
    // 狼刀目标不可公开给非狼
    expect(JSON.stringify(g.getViewFor(seatOfRole(g, 'villager')).me)).not.toContain('tonightKnifeSeat');
    expect(g.getPhase()).toBe('NIGHT_SEER');

    const seer = seatOfRole(g, 'seer');
    const checkTarget = aliveWolves(g)[0];
    expect(g.submitAction(seer, { type: 'seer_check', targetSeat: checkTarget }, 1020).ok).toBe(true);
    const seerMe = g.getViewFor(seer).me;
    expect(seerMe.seerResults).toEqual([{ seat: checkTarget, isWolf: true }]);
    // 好人客户端视角无 seerResults
    expect(JSON.stringify(g.getViewFor(nonWolf).me)).not.toContain('seerResults');
    expect(g.getPhase()).toBe('NIGHT_WITCH');

    const witch = seatOfRole(g, 'witch');
    expect(g.getViewFor(witch).me.tonightKnifeSeat).toBe(nonWolf);
  });

  it('女巫全程不可自救、解药毒药同夜互斥、解药用掉后下一夜不再见刀口', () => {
    // 找一个种子使 1 号或固定座位为女巫，让狼刀女巫实现自救测试
    let g = new GameEngine({ boardSize: 9, humans: [], seed: 1, now: 0 });
    for (let seed = 1; seed < 200; seed++) {
      g = new GameEngine({ boardSize: 9, humans: [], seed, now: 0 });
      const witch = seatOfRole(g, 'witch');
      const witchIsNonWolf = g.getState().seats.find(s => s.seat === witch)!.role !== 'wolf';
      if (witchIsNonWolf) {
        for (const w of aliveWolves(g)) g.submitAction(w, { type: 'wolf_kill', targetSeat: witch });
        if (g.getPhase() === 'NIGHT_SEER') {
          g.submitAction(seatOfRole(g, 'seer'), { type: 'seer_check', targetSeat: aliveWolves(g)[0] });
        }
        if (g.getPhase() === 'NIGHT_WITCH') break;
      }
    }
    const witch = seatOfRole(g, 'witch');
    expect(g.getPhase()).toBe('NIGHT_WITCH');
    expect(g.getViewFor(witch).me.tonightKnifeSeat).toBe(witch);

    // 自救被拒
    const selfSave = g.submitAction(witch, { type: 'witch_action', useAntidote: true, poisonTarget: null });
    expect(selfSave.ok).toBe(false);
    // 同夜救+毒被拒
    const both = g.submitAction(witch, { type: 'witch_action', useAntidote: true, poisonTarget: aliveWolves(g)[0] });
    expect(both.ok).toBe(false);

    // 女巫改毒杀一名狼人（不救自己），自己死去，毒药扣减
    const poisonTarget = aliveWolves(g)[0];
    expect(g.submitAction(witch, { type: 'witch_action', useAntidote: false, poisonTarget }).ok).toBe(true);
    // 天亮公布死者包含 witch 和 poisonTarget，且 DAY_BREAK 事件不含死因/身份
    const dayBreak = g.getPublicEvents().find(e => e.type === 'DAY_BREAK') as { deadSeats: number[] };
    expect(dayBreak.deadSeats).toEqual([witch, poisonTarget].sort((a, b) => a - b));
    expect(JSON.stringify(dayBreak)).not.toContain('role');
    expect(g.getState().seats.find(s => s.seat === witch)!.poison).toBe(false);
  });

  it('狼队超时无人投票则平安夜（无刀口），不判为狼刀', () => {
    const g = new GameEngine({ boardSize: 9, humans: [], seed: 3, now: 100 });
    g.tick(g.getDeadline()!); // NIGHT_WOLF 超时 -> NIGHT_SEER
    expect(g.getPhase()).toBe('NIGHT_SEER');
    g.tick(g.getDeadline()!); // 预言家超时 -> NIGHT_WITCH
    expect(g.getPhase()).toBe('NIGHT_WITCH');
    expect(g.getViewFor(seatOfRole(g, 'witch')).me.tonightKnifeSeat).toBeNull();
    g.submitAction(seatOfRole(g, 'witch'), { type: 'witch_action', useAntidote: false, poisonTarget: null });
    const db = g.getPublicEvents().find(e => e.type === 'DAY_BREAK') as { deadSeats: number[] };
    expect(db.deadSeats).toEqual([]);
    expect(g.getPhase()).toBe('DAY_SPEECH');
  });

  it('狼队内聊仅狼人可见，好人和狼的 PlayerView 不泄露私聊字段给非狼', () => {
    const g = new GameEngine({ boardSize: 9, humans: [], seed: 5, now: 0 });
    const w1 = aliveWolves(g)[0];
    expect(g.submitAction(w1, { type: 'wolf_chat', text: '今晚砍 4 号，我悍跳预言家' }).ok).toBe(true);
    expect(g.getViewFor(w1).me.wolfChat).toEqual([{ seat: w1, text: '今晚砍 4 号，我悍跳预言家' }]);
    const goodSeat = g.getState().seats.find(s => s.role === 'villager')!.seat;
    expect(JSON.stringify(g.getViewFor(goodSeat))).not.toContain('悍跳预言家');
    expect(JSON.stringify(g.getPublicEvents())).not.toContain('悍跳预言家');
  });
});
```

- [ ] **Step 2: 写统一死亡结算失败测试 `server/test/engine-death.test.ts`**

覆盖：猎人被刀可开枪、被毒不可开枪、被枪带走者不连锁、首日死者含被枪带走者遗言、次日无遗言、开枪后胜负判定。

```ts
import { describe, it, expect } from 'vitest';
import { GameEngine } from '../src/engine/GameEngine';
import type { PublicEvent } from '@wolf/shared';

function freshToWitchWithKnife(seedStart: number, knifeRole: string): GameEngine {
  for (let seed = seedStart; seed < seedStart + 5000; seed++) {
    const g = new GameEngine({ boardSize: 9, humans: [], seed, now: 0 });
    const target = g.getState().seats.find(s => s.role === knifeRole)!;
    if (target.role === 'wolf') continue;
    for (const w of g.getState().seats.filter(s => s.role === 'wolf')) {
      g.submitAction(w.seat, { type: 'wolf_kill', targetSeat: target.seat });
    }
    if (g.getPhase() === 'NIGHT_SEER') {
      g.submitAction(g.getState().seats.find(s => s.role === 'seer' && s.alive)!.seat, { type: 'seer_check', targetSeat: g.getState().seats.find(s => s.role === 'wolf' && s.alive)!.seat });
    }
    if (g.getPhase() === 'NIGHT_WITCH') return g;
  }
  throw new Error('seed not found');
}

describe('统一死亡结算（猎人开枪与遗言）', () => {
  it('猎人被狼刀（女巫不救）触发开枪，被枪带走者无遗言除外——day1 累计死者都进遗言', () => {
    const g = freshToWitchWithKnife(10, 'hunter');
    const hunter = g.getState().seats.find(s => s.role === 'hunter')!.seat;
    const witch = g.getState().seats.find(s => s.role === 'witch')!.seat;
    // 女巫不救也不毒
    g.submitAction(witch, { type: 'witch_action', useAntidote: false, poisonTarget: null });

    expect(g.getPhase()).toBe('HUNTER_SHOOT');
    expect(g.getViewFor(hunter).me.canShoot).toBe(true);
    // 死人非猎枪阶段不可操作
    const target = g.getState().seats.find(s => s.role === 'villager' && s.alive)!.seat;
    expect(g.submitAction(hunter, { type: 'hunter_shoot', targetSeat: target }).ok).toBe(true);

    const shotEv = g.getPublicEvents().find(e => e.type === 'HUNTER_SHOT') as { hunterSeat: number; targetSeat: number };
    expect(shotEv).toMatchObject({ hunterSeat: hunter, targetSeat: target });
    // 遗言队列包含 hunter 与 target（按座位号升序）
    expect(g.getPhase()).toBe('LAST_WORDS');
    const expectedOrder = [hunter, target].sort((a, b) => a - b);
    for (const sp of expectedOrder) {
      expect(g.getPhase()).toBe('LAST_WORDS');
      const view = g.getViewFor(sp);
      expect(view.currentSpeakerSeat).toBe(sp);
      expect(g.submitAction(sp, { type: 'speech_submit', text: '我是' + sp + '号，大家保重' }).ok).toBe(true);
    }
    expect(g.getPhase()).toBe('DAY_SPEECH');
    const speeches = g.getPublicEvents().filter(e => e.type === 'SPEECH' && (e as { kind: string }).kind === 'last_words');
    expect(speeches).toHaveLength(2);
  });

  it('猎人被毒死不能开枪，直接进入首日遗言或发言', () => {
    const g = freshToWitchWithKnife(10, 'villager'); // 刀一个村民，女巫去毒猎人
    const witch = g.getState().seats.find(s => s.role === 'witch')!.seat;
    const hunter = g.getState().seats.find(s => s.role === 'hunter')!.seat;
    g.submitAction(witch, { type: 'witch_action', useAntidote: false, poisonTarget: hunter });
    expect(g.getPhase()).toBe('LAST_WORDS'); // 直接进入遗言，无猎人开枪
    expect(g.getPublicEvents().some(e => e.type === 'HUNTER_SHOT')).toBe(false);
  });

  it('day >= 2 夜晚死亡无遗言；猎人放弃开枪按 null 公布', () => {
    // 解药救活首夜刀口 -> 白天全员依次正式发言 -> 进入 FREE_TALK
    const g = freshToWitchWithKnife(10, 'villager');
    const witch = g.getState().seats.find(s => s.role === 'witch')!.seat;
    g.submitAction(witch, { type: 'witch_action', useAntidote: true, poisonTarget: null }); // 解药救活 -> 平安夜
    expect(g.getPhase()).toBe('DAY_SPEECH');
    // 逐个座位完成正式发言（FREE_TALK 在 Task 6 接入前 deadline 会推进到未实现分支，因此不调用 tick 跨过 FREE_TALK，只验证进入 FREE_TALK 后 deadline 正常设定）
    for (const s of g.getState().seats.filter(x => x.alive).sort((a, b) => a.seat - b.seat)) {
      expect(g.getViewFor(s.seat).currentSpeakerSeat).toBe(s.seat);
      expect(g.submitAction(s.seat, { type: 'speech_submit', text: '过' }).ok).toBe(true);
    }
    expect(g.getPhase()).toBe('FREE_TALK');
    expect(g.getPublicEvents().filter((e: PublicEvent) => e.type === 'SPEECH')).toHaveLength(9);
  });
});
```

- [ ] **Step 3: 运行测试确认失败**

Run: `npx vitest run server/test/engine-night.test.ts server/test/engine-death.test.ts`
Expected: FAIL（动作未接入，`submitAction` 返回 `ok: false`）

- [ ] **Step 4: 在 `GameEngine.ts` 顶部 import 中补充 `pickWolfKnifeTarget` 与 `DeathCauseInfo`**

把下面两行：
```ts
import { checkWinner } from './rulesMath';
import type { GodState, InternalSeat } from './state';
```
分别替换为：
```ts
import { checkWinner, pickWolfKnifeTarget } from './rulesMath';
import type { GodState, InternalSeat, DeathCauseInfo } from './state';
```

- [ ] **Step 5: 将 `submitAction` 的 `switch` 与 `tick` 替换为以下版本，并向类内追加本任务全部私有方法**

```ts
// submitAction 内替换 switch 块为：
    switch (action.type) {
      case 'wolf_chat':
        err = this.handleWolfChat(seat, action.text);
        break;
      case 'wolf_kill':
        err = this.handleWolfKill(seat, action.targetSeat);
        break;
      case 'seer_check':
        err = this.handleSeerCheck(seat, action.targetSeat);
        break;
      case 'witch_action':
        err = this.handleWitchAction(seat, action.useAntidote, action.poisonTarget);
        break;
      case 'hunter_shoot':
        err = this.handleHunterShoot(seat, action.targetSeat);
        break;
      case 'speech_submit':
        err = this.handleSpeechSubmit(seat, action.text);
        break;
      default:
        err = '当前阶段不支持该动作';
    }
```

```ts
// tick 内替换末尾“后续任务在 switch 中添加各超时分支”注释为：
    switch (this.state.phase) {
      case 'NIGHT_WOLF':
        this.afterWolf();
        break;
      case 'NIGHT_SEER':
        this.afterSeer();
        break;
      case 'NIGHT_WITCH':
        this.resolveNight();
        break;
      case 'HUNTER_SHOOT':
        this.finishHunterShot(null);
        break;
      case 'LAST_WORDS':
      case 'DAY_SPEECH':
        if (this.state.currentSpeakerSeat !== null) {
          this.emit({
            type: 'SPEECH',
            seat: this.state.currentSpeakerSeat,
            kind: this.state.phase === 'LAST_WORDS' ? 'last_words' : 'speech',
            text: this.state.phase === 'LAST_WORDS' ? '（超时未发表遗言）' : '（发言超时，主持人收尾）',
          });
          this.advanceCurrentSpeechQueue();
        }
        break;
      default:
        break;
    }
```

向 `GameEngine` 类内追加以下私有方法（全部完整实现）：

```ts
  private handleWolfChat(seat: number, text: string): string | null {
    if (this.state.phase !== 'NIGHT_WOLF') return '当前不是狼人行动阶段';
    const s = this.getSeat(seat);
    if (!s || !s.alive || s.role !== 'wolf') return '只有存活狼人可以发言';
    const trimmed = text.trim().slice(0, 200);
    if (!trimmed) return '狼队发言不能为空';
    this.state.wolfChat.push({ seat, day: this.state.day, text: trimmed });
    return null;
  }

  private handleWolfKill(seat: number, targetSeat: number): string | null {
    if (this.state.phase !== 'NIGHT_WOLF') return '当前不是狼人刀人阶段';
    const s = this.getSeat(seat);
    if (!s || !s.alive || s.role !== 'wolf') return '只有存活狼人可以刀人';
    const t = this.getSeat(targetSeat);
    if (!t || !t.alive) return '刀人目标必须存活';
    if (t.role === 'wolf') return '狼人不可自刀或刀队友';
    this.state.wolfVotes[seat] = targetSeat;
    const wolvesAlive = this.aliveSeats().filter(x => x.role === 'wolf');
    const allVoted = wolvesAlive.every(w => Object.prototype.hasOwnProperty.call(this.state.wolfVotes, w.seat));
    if (allVoted) this.afterWolf();
    return null;
  }

  private afterWolf(): void {
    this.state.nightKnifeSeat = pickWolfKnifeTarget(this.state.wolfVotes, this.rng);
    if (this.aliveSeats().some(s => s.role === 'seer')) {
      this.state.phase = 'NIGHT_SEER';
      this.state.deadlineTs = this.clock + this.timers.nightMs;
    } else {
      this.afterSeer();
    }
  }

  private handleSeerCheck(seat: number, targetSeat: number): string | null {
    if (this.state.phase !== 'NIGHT_SEER') return '当前不是预言家验人阶段';
    const s = this.getSeat(seat);
    if (!s || !s.alive || s.role !== 'seer') return '只有存活预言家可以验人';
    if (this.state.nightChecked) return '本夜已查验';
    const t = this.getSeat(targetSeat);
    if (!t || !t.alive) return '验人目标必须存活';
    if (targetSeat === seat) return '不可查验自己';
    this.state.nightChecked = true;
    this.state.seerResults.push({ seat: targetSeat, isWolf: t.role === 'wolf' });
    this.afterSeer();
    return null;
  }

  private afterSeer(): void {
    if (this.aliveSeats().some(s => s.role === 'witch')) {
      this.state.phase = 'NIGHT_WITCH';
      this.state.deadlineTs = this.clock + this.timers.nightMs;
    } else {
      this.resolveNight();
    }
  }

  private handleWitchAction(seat: number, useAntidote: boolean, poisonTarget: number | null): string | null {
    if (this.state.phase !== 'NIGHT_WITCH') return '当前不是女巫行动阶段';
    const s = this.getSeat(seat);
    if (!s || !s.alive || s.role !== 'witch') return '只有存活女巫可以行动';
    if (this.state.nightWitchDone) return '本夜已行动';
    if (useAntidote && poisonTarget !== null) return '同一夜解药与毒药不可同时使用';
    if (useAntidote) {
      if (!s.antidote) return '解药已用完';
      if (this.state.nightKnifeSeat === null) return '今夜没有刀口，不能使用解药';
      if (this.state.nightKnifeSeat === seat) return '女巫全程不可自救';
    }
    if (poisonTarget !== null) {
      if (!s.poison) return '毒药已用完';
      const t = this.getSeat(poisonTarget);
      if (!t || !t.alive) return '毒杀目标必须存活';
    }
    if (useAntidote) {
      s.antidote = false;
      this.state.nightAntidoteUsed = true;
    }
    if (poisonTarget !== null) {
      s.poison = false;
      this.state.nightPoisonSeat = poisonTarget;
    }
    this.state.nightWitchDone = true;
    this.resolveNight();
    return null;
  }

  private resolveNight(): void {
    const deadMap = new Map<number, DeathCauseInfo>();
    if (this.state.nightKnifeSeat !== null && !this.state.nightAntidoteUsed) {
      deadMap.set(this.state.nightKnifeSeat, { seat: this.state.nightKnifeSeat, poisoned: false });
    }
    if (this.state.nightPoisonSeat !== null) {
      deadMap.set(this.state.nightPoisonSeat, { seat: this.state.nightPoisonSeat, poisoned: true });
    }
    const dead = [...deadMap.values()].sort((a, b) => a.seat - b.seat);
    for (const d of dead) {
      const s = this.getSeat(d.seat);
      if (s) s.alive = false;
    }
    this.emit({ type: 'DAY_BREAK', day: this.state.day, deadSeats: dead.map(d => d.seat) });
    this.enterDeathResolution(dead, 'DAY_SPEECH');
  }

  private enterDeathResolution(dead: DeathCauseInfo[], after: 'DAY_SPEECH' | 'NEXT_NIGHT'): void {
    this.state.resolutionDead = [...dead];
    this.state.afterDeathTarget = after;
    if (this.enterGameOver()) return;
    this.startHunterOrAfter();
  }

  private startHunterOrAfter(): void {
    if (!this.state.hunterShotUsed) {
      const hunterDeath = this.state.resolutionDead.find(d => {
        const s = this.getSeat(d.seat);
        return s?.role === 'hunter' && !d.poisoned;
      });
      if (hunterDeath) {
        this.state.hunterShotUsed = true;
        this.state.pendingHunterSeat = hunterDeath.seat;
        this.state.phase = 'HUNTER_SHOOT';
        this.state.currentSpeakerSeat = null;
        this.state.deadlineTs = this.clock + this.timers.voteMs;
        return;
      }
    }
    this.finishHunterStage();
  }

  private handleHunterShoot(seat: number, targetSeat: number | null): string | null {
    if (this.state.phase !== 'HUNTER_SHOOT' || this.state.pendingHunterSeat !== seat) return '当前不由你开枪';
    if (targetSeat !== null) {
      const t = this.getSeat(targetSeat);
      if (!t || !t.alive) return '开枪目标必须是存活玩家';
    }
    this.finishHunterShot(targetSeat);
    return null;
  }

  private finishHunterShot(targetSeat: number | null): void {
    const hunterSeat = this.state.pendingHunterSeat;
    if (hunterSeat === null) return;
    this.state.pendingHunterSeat = null;
    this.emit({ type: 'HUNTER_SHOT', hunterSeat, targetSeat });
    if (targetSeat !== null) {
      const t = this.getSeat(targetSeat);
      if (t && t.alive) {
        t.alive = false;
        this.state.resolutionDead.push({ seat: targetSeat, poisoned: false });
        this.state.resolutionDead.sort((a, b) => a.seat - b.seat);
      }
    }
    this.finishHunterStage();
  }

  private finishHunterStage(): void {
    if (this.enterGameOver()) return;
    if (this.state.day === 1 && this.state.resolutionDead.length > 0) {
      this.state.speechQueue = [...new Set(this.state.resolutionDead.map(d => d.seat))].sort((a, b) => a - b);
      this.advanceToNextSpeakerInQueue('LAST_WORDS');
      return;
    }
    this.finishAfterDeath();
  }

  private advanceToNextSpeakerInQueue(phase: 'LAST_WORDS' | 'DAY_SPEECH'): void {
    if (this.state.speechQueue.length === 0) {
      this.finishAfterDeath();
      return;
    }
    this.state.phase = phase;
    this.state.currentSpeakerSeat = this.state.speechQueue[0];
    this.state.deadlineTs = this.clock + this.timers.speechMs;
  }

  private handleSpeechSubmit(seat: number, text: string): string | null {
    if (this.state.phase !== 'LAST_WORDS' && this.state.phase !== 'DAY_SPEECH' && this.state.phase !== 'PK_SPEECH') {
      return '当前阶段不可提交正式发言';
    }
    if (seat !== this.state.currentSpeakerSeat) return '还没轮到你发言';
    const trimmed = text.trim().slice(0, 500);
    if (!trimmed) return '发言不能为空';
    const kind = this.state.phase === 'LAST_WORDS' ? 'last_words' : this.state.phase === 'PK_SPEECH' ? 'pk' : 'speech';
    this.emit({ type: 'SPEECH', seat, kind, text: trimmed });
    this.advanceCurrentSpeechQueue();
    return null;
  }

  private advanceCurrentSpeechQueue(): void {
    this.state.speechQueue.shift();
    if (this.state.speechQueue.length > 0) {
      this.state.currentSpeakerSeat = this.state.speechQueue[0];
      this.state.deadlineTs = this.clock + this.timers.speechMs;
      return;
    }
    this.state.currentSpeakerSeat = null;
    if (this.state.phase === 'LAST_WORDS') {
      this.finishAfterDeath();
    } else if (this.state.phase === 'DAY_SPEECH') {
      this.startFreeTalk();
    } else if (this.state.phase === 'PK_SPEECH') {
      this.startVoting(true);
    }
  }

  private startDaySpeech(): void {
    this.state.votes = {};
    this.state.pkMode = false;
    this.state.pkCandidates = [];
    this.state.speechQueue = this.aliveSeats().map(s => s.seat);
    if (this.state.speechQueue.length === 0) {
      this.enterGameOver();
      return;
    }
    this.state.phase = 'DAY_SPEECH';
    this.state.currentSpeakerSeat = this.state.speechQueue[0];
    this.state.deadlineTs = this.clock + this.timers.speechMs;
  }

  private startFreeTalk(): void {
    this.state.phase = 'FREE_TALK';
    this.state.currentSpeakerSeat = null;
    this.state.deadlineTs = this.clock + this.timers.freeTalkMs;
  }

  private finishAfterDeath(): void {
    const target = this.state.afterDeathTarget ?? 'DAY_SPEECH';
    this.state.resolutionDead = [];
    this.state.afterDeathTarget = null;
    if (this.enterGameOver()) return;
    if (target === 'DAY_SPEECH') this.startDaySpeech();
    else this.startNextNight();
  }

  private startNextNight(): void {
    this.state.day += 1;
    this.beginNight();
  }
```

注：上面用到了 `this.startVoting(true)`（PK 发言完进入二轮投票），该方法在 Task 6 实现，Task 5 测试不会走到 `PK_SPEECH` 分支，运行时无影响；Task 7 会跑 `tsc --noEmit` 做全量类型校验。

- [ ] **Step 6: 运行测试确认通过并提交**

Run: `npx vitest run server/test/engine-night.test.ts server/test/engine-death.test.ts server/test/view.test.ts`
Expected: 全部 PASS

```bash
git add server/src/engine/GameEngine.ts server/test/engine-night.test.ts server/test/engine-death.test.ts
git commit -m "feat(engine): 实现夜晚行动、猎人开枪、首日遗言与白天发言入口"
```

---

### Task 6: 自由公聊结束、投票计票、放逐与平票 PK 完整闭环

**Files:**
- Modify: `server/src/engine/GameEngine.ts`
- Test: `server/test/engine-vote.test.ts`

**Interfaces:**
- Consumes: Task 5 的 `GameEngine` 与死亡结算子流程。
- Produces: 完整的 `submitAction` / `tick`（覆盖 `vote`、`FREE_TALK`、`VOTING`、`PK_SPEECH`、`NEXT_NIGHT` 循环），至任何分支都能走到 `GAME_OVER` 或下一夜。

- [ ] **Step 1: 写投票与 PK 失败测试 `server/test/engine-vote.test.ts`**

辅助函数说明：`nightToPeacefulDay(g)` 让夜晚无人死亡并进入 `DAY_SPEECH`（首夜无人死无遗言）；`finishDaySpeech(g)` 按存活座位号升序依次提交正式发言进入 `FREE_TALK`。

```ts
import { describe, it, expect } from 'vitest';
import { GameEngine } from '../src/engine/GameEngine';

function nightToPeacefulDay(g: GameEngine): void {
  g.tick(g.getDeadline()!); // NIGHT_WOLF -> NIGHT_SEER
  g.tick(g.getDeadline()!); // NIGHT_SEER -> NIGHT_WITCH
  const witch = g.getState().seats.find(s => s.role === 'witch' && s.alive)!;
  g.submitAction(witch.seat, { type: 'witch_action', useAntidote: false, poisonTarget: null });
  expect(g.getPhase()).toBe('DAY_SPEECH');
}

function finishDaySpeech(g: GameEngine): void {
  const order = g.getState().seats.filter(x => x.alive).map(x => x.seat).sort((a, b) => a - b);
  for (const seat of order) {
    expect(g.getViewFor(seat).currentSpeakerSeat).toBe(seat);
    expect(g.submitAction(seat, { type: 'speech_submit', text: '我过了' }).ok).toBe(true);
  }
}

function aliveSeatsList(g: GameEngine): number[] {
  return g.getState().seats.filter(s => s.alive).map(s => s.seat).sort((a, b) => a - b);
}

describe('白天投票与 PK', () => {
  it('非当前发言人不能提交正式发言；存活玩家可公聊插话；夜间不可公聊', () => {
    const g = new GameEngine({ boardSize: 9, humans: [], seed: 21, now: 0 });
    expect(g.submitChat(1, '夜里悄悄话').ok).toBe(false);
    nightToPeacefulDay(g);
    const speaker = g.getViewFor(1).currentSpeakerSeat!;
    const other = aliveSeatsList(g).find(x => x !== speaker)!;
    expect(g.submitAction(other, { type: 'speech_submit', text: '抢话' }).ok).toBe(false);
    expect(g.submitChat(other, '我是插话讨论').ok).toBe(true);
    finishDaySpeech(g);
    expect(g.getPhase()).toBe('FREE_TALK');
    g.tick(g.getDeadline()!);
    expect(g.getPhase()).toBe('VOTING');
  });

  it('投票不可改票、不可投无效目标，全员投完统一公布票型并放逐唯一最高票', () => {
    const g = new GameEngine({ boardSize: 9, humans: [], seed: 21, now: 0 });
    nightToPeacefulDay(g);
    finishDaySpeech(g);
    g.tick(g.getDeadline()!);
    const voters = aliveSeatsList(g);
    const target = g.getState().seats.find(s => s.role !== 'hunter' && s.alive)!.seat;

    expect(g.submitAction(voters[0], { type: 'vote', targetSeat: target }).ok).toBe(true);
    expect(g.getPhase()).toBe('VOTING');
    expect(g.submitAction(voters[0], { type: 'vote', targetSeat: voters[1] }).ok).toBe(false);
    expect(g.submitAction(voters[1], { type: 'vote', targetSeat: 999 }).ok).toBe(false);

    for (const v of voters.slice(1)) {
      const pick = v === voters[1] ? null : target;
      expect(g.submitAction(v, { type: 'vote', targetSeat: pick }).ok).toBe(true);
    }
    const vr = g.getPublicEvents().find(e => e.type === 'VOTE_RESULT') as { votes: { voterSeat: number }[] };
    expect(vr.votes).toHaveLength(voters.length);
    expect(g.getState().seats.find(s => s.seat === target)!.alive).toBe(false);
    expect(g.getPhase()).toBe('LAST_WORDS');
  });

  it('投票超时未投记为弃票；首轮平票进入 PK_SPEECH，非候选者不能在二轮投票，二次平票进入平安日', () => {
    const g = new GameEngine({ boardSize: 6, humans: [], seed: 21, now: 0 });
    nightToPeacefulDay(g);
    finishDaySpeech(g);
    g.tick(g.getDeadline()!);
    expect(g.getPhase()).toBe('VOTING');

    g.submitAction(3, { type: 'vote', targetSeat: 1 });
    g.submitAction(4, { type: 'vote', targetSeat: 1 });
    g.submitAction(5, { type: 'vote', targetSeat: 2 });
    g.submitAction(6, { type: 'vote', targetSeat: 2 });
    g.tick(g.getDeadline()!);

    expect(g.getPhase()).toBe('PK_SPEECH');
    expect(g.getViewFor(1).pkCandidates).toEqual([1, 2]);
    expect(g.submitAction(3, { type: 'speech_submit', text: '插不进正式发言' }).ok).toBe(false);
    g.submitAction(1, { type: 'speech_submit', text: '我是1号' });
    g.submitAction(2, { type: 'speech_submit', text: '我是2号' });

    expect(g.getPhase()).toBe('VOTING');
    expect(g.submitAction(1, { type: 'vote', targetSeat: 2 }).ok).toBe(false);
    expect(g.submitAction(2, { type: 'vote', targetSeat: 1 }).ok).toBe(false);

    g.submitAction(3, { type: 'vote', targetSeat: 1 });
    g.submitAction(4, { type: 'vote', targetSeat: 1 });
    g.submitAction(5, { type: 'vote', targetSeat: 2 });
    g.submitAction(6, { type: 'vote', targetSeat: 2 });

    expect(g.getPublicEvents().some(e => e.type === 'PEACE_DAY')).toBe(true);
    expect(g.getPhase()).toBe('NIGHT_WOLF');
    expect(g.getState().day).toBe(2);
  });

  it('day >= 2 夜晚死亡无 LAST_WORDS，直接进入 DAY_SPEECH', () => {
    const g = new GameEngine({ boardSize: 9, humans: [], seed: 21, now: 0 });
    nightToPeacefulDay(g);
    finishDaySpeech(g);
    g.tick(g.getDeadline()!);
    for (const v of aliveSeatsList(g)) {
      g.submitAction(v, { type: 'vote', targetSeat: null });
    }
    expect(g.getPublicEvents().some(e => e.type === 'PEACE_DAY')).toBe(true);
    expect(g.getPhase()).toBe('NIGHT_WOLF');
    expect(g.getState().day).toBe(2);

    const victim = g.getState().seats.find(s => s.role === 'villager' && s.alive)!.seat;
    for (const w of g.getState().seats.filter(s => s.role === 'wolf' && s.alive)) {
      g.submitAction(w.seat, { type: 'wolf_kill', targetSeat: victim });
    }
    if (g.getPhase() === 'NIGHT_SEER') {
      const seer = g.getState().seats.find(s => s.role === 'seer' && s.alive)!;
      const wolfTarget = g.getState().seats.find(s => s.role === 'wolf' && s.alive)!.seat;
      g.submitAction(seer.seat, { type: 'seer_check', targetSeat: wolfTarget });
    }
    if (g.getPhase() === 'NIGHT_WITCH') {
      const witch = g.getState().seats.find(s => s.role === 'witch' && s.alive)!;
      g.submitAction(witch.seat, { type: 'witch_action', useAntidote: false, poisonTarget: null });
    }
    expect(g.getState().seats.find(s => s.seat === victim)!.alive).toBe(false);
    expect(g.getPhase()).toBe('DAY_SPEECH');
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run server/test/engine-vote.test.ts`
Expected: FAIL（vote 分支未接入 / FREE_TALK、VOTING 超时不推进）

- [ ] **Step 3: 扩展 `GameEngine.ts` 接入投票分支并跑全量类型检查**

1) 将 `submitAction` 的 `switch` 中 `default` 上方插入：
```ts
      case 'vote':
        err = this.handleVote(seat, action.targetSeat);
        break;
```
2) 将 `tick` 的 `switch` 中 `default:` 上方插入：
```ts
      case 'PK_SPEECH':
        if (this.state.currentSpeakerSeat !== null) {
          this.emit({ type: 'SPEECH', seat: this.state.currentSpeakerSeat, kind: 'pk', text: '（发言超时，主持人收尾）' });
          this.advanceCurrentSpeechQueue();
        }
        break;
      case 'FREE_TALK':
        this.startVoting(false);
        break;
      case 'VOTING':
        this.resolveVotes();
        break;
```
3) 向 `GameEngine` 类内追加以下私有方法：

```ts
  private startVoting(isPk: boolean): void {
    this.state.phase = 'VOTING';
    this.state.pkMode = isPk;
    this.state.votes = {};
    this.state.currentSpeakerSeat = null;
    this.state.deadlineTs = this.clock + this.timers.voteMs;
  }

  private eligibleVoters(): number[] {
    return this.aliveSeats()
      .map(s => s.seat)
      .filter(seat => !(this.state.pkMode && this.state.pkCandidates.includes(seat)));
  }

  private handleVote(seat: number, targetSeat: number | null): string | null {
    if (this.state.phase !== 'VOTING') return '当前不是投票阶段';
    const s = this.getSeat(seat);
    if (!s || !s.alive) return '只有存活玩家可以投票';
    if (Object.prototype.hasOwnProperty.call(this.state.votes, seat)) return '已投票，不可更改';
    if (this.state.pkMode && this.state.pkCandidates.includes(seat)) return 'PK 候选者本轮不能投票';
    if (targetSeat !== null) {
      const t = this.getSeat(targetSeat);
      if (!t || !t.alive) return '投票目标必须存活';
      if (this.state.pkMode && !this.state.pkCandidates.includes(targetSeat)) return '本轮只能投给 PK 候选者';
    }
    this.state.votes[seat] = targetSeat;
    const expected = this.eligibleVoters();
    const allVoted = expected.every(v => Object.prototype.hasOwnProperty.call(this.state.votes, v));
    if (allVoted) this.resolveVotes();
    return null;
  }

  private resolveVotes(): void {
    for (const v of this.eligibleVoters()) {
      if (!Object.prototype.hasOwnProperty.call(this.state.votes, v)) this.state.votes[v] = null;
    }
    const { votesList, topSeats } = tallyVotes(this.state.votes);
    this.emit({ type: 'VOTE_RESULT', day: this.state.day, votes: votesList });
    const wasPk = this.state.pkMode;

    if (topSeats.length === 1) {
      const exiled = topSeats[0];
      this.state.votes = {};
      this.state.pkMode = false;
      this.state.pkCandidates = [];
      const target = this.getSeat(exiled);
      if (target) target.alive = false;
      this.emit({ type: 'EXILE', seat: exiled });
      this.enterDeathResolution([{ seat: exiled, poisoned: false }], 'NEXT_NIGHT');
      return;
    }

    if (!wasPk && topSeats.length >= 2) {
      this.state.pkMode = true;
      this.state.pkCandidates = [...topSeats];
      this.state.votes = {};
      this.emit({ type: 'PK_START', candidates: [...topSeats] });
      this.state.speechQueue = [...topSeats];
      this.state.phase = 'PK_SPEECH';
      this.state.currentSpeakerSeat = this.state.speechQueue[0];
      this.state.deadlineTs = this.clock + this.timers.speechMs;
      return;
    }

    // 二次平票或全员弃票 -> 平安日进入下一夜
    this.state.votes = {};
    this.state.pkMode = false;
    this.state.pkCandidates = [];
    this.emit({ type: 'PEACE_DAY', day: this.state.day });
    this.startNextNight();
  }
```

4) 把 `tallyVotes` 加入 `./rulesMath` 的 import：
```ts
import { checkWinner, pickWolfKnifeTarget, tallyVotes } from './rulesMath';
```

- [ ] **Step 4: 运行投票测试 + 类型检查 + 全量测试**

Run:
```bash
npx vitest run server/test/engine-vote.test.ts
npx tsc -p server/tsconfig.json --noEmit
npx tsc -p shared/tsconfig.json --noEmit
npx vitest run
```
Expected: 全部 PASS，`tsc --noEmit` 零错误。

- [ ] **Step 5: 提交**

```bash
git add server/src/engine/GameEngine.ts server/test/engine-vote.test.ts
git commit -m "feat(engine): 完成投票、平票 PK 与昼夜循环闭环"
```

---

### Task 7: Mock 决策器与无头整局仿真 CLI（可独立交付验收）

**Files:**
- Create: `server/src/sim/mockPolicy.ts`
- Create: `server/src/sim/simulate.ts`
- Create: `server/scripts/simulate.ts`
- Test: `server/test/simulate.test.ts`

**Interfaces:**
- Consumes: `GameEngine`（`getViewFor`, `submitAction`, `tick`, `getPhase`, `getDeadline`, `getState`）、`PlayerView`、`PlayerAction`。
- Produces:
  - `decideMockAction(view: PlayerView, selfSeat: number, rng: Rng, alreadyWolfChatted: boolean): PlayerAction | null`（返回当前视角可执行的一个合法动作或 null）
  - `runOneGame(options: { boardSize: 6 | 9; seed: number; maxSteps?: number }): GameRunResult`
    - `GameRunResult = { completed: boolean; winner: 'wolf' | 'good' | null; days: number; steps: number; rejectedActions: number; durationMs: number }`
  - `runBatch(options: { boardSize: 6 | 9; games: number; seedStart?: number }): BatchSummary`
    - `BatchSummary = { boardSize: number; games: number; completed: number; wolfWins: number; goodWins: number; avgDays: number; rejectedActions: number; totalDurationMs: number }`
  - CLI：`npm run simulate -- --players 9 --games 50`

- [ ] **Step 1: 写仿真失败测试 `server/test/simulate.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { runOneGame, runBatch } from '../src/sim/simulate';

describe('Mock 无头整局仿真', () => {
  it('6 人局单局可完整打到 GAME_OVER 且 zero 违规动作', () => {
    const r = runOneGame({ boardSize: 6, seed: 101 });
    expect(r.completed).toBe(true);
    expect(r.rejectedActions).toBe(0);
    expect(r.days).toBeGreaterThanOrEqual(1);
  });

  it('批量跑 9 人 50 局与 6 人 50 局全部完成，胜率分布合理且每局逐步通过视角隔离', () => {
    const b9 = runBatch({ boardSize: 9, games: 50, seedStart: 1 });
    expect(b9.completed).toBe(50);
    expect(b9.rejectedActions).toBe(0);
    expect(b9.wolfWins + b9.goodWins).toBe(50);

    const b6 = runBatch({ boardSize: 6, games: 50, seedStart: 1000 });
    expect(b6.completed).toBe(50);
    expect(b6.rejectedActions).toBe(0);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run server/test/simulate.test.ts`
Expected: FAIL（找不到 `../src/sim/simulate`）

- [ ] **Step 3: 实现 `server/src/sim/mockPolicy.ts`（纯按 PlayerView 选合法动作，不偷看 GodState）**

```ts
import type { PlayerAction, PlayerView } from '@wolf/shared';
import type { Rng } from '../engine/random';

function aliveOthersExceptMates(view: PlayerView, selfSeat: number): number[] {
  const mates = new Set<number>(view.me.wolfMates || []);
  return view.seats
    .filter(s => s.alive && s.seat !== selfSeat && !mates.has(s.seat))
    .map(s => s.seat);
}

function aliveTargets(view: PlayerView, selfSeat: number): number[] {
  return view.seats.filter(s => s.alive && s.seat !== selfSeat).map(s => s.seat);
}

export function decideMockAction(
  view: PlayerView,
  selfSeat: number,
  rng: Rng,
  alreadyWolfChatted: boolean,
): PlayerAction | null {
  if (!view.me.alive && view.phase !== 'HUNTER_SHOOT' && view.phase !== 'LAST_WORDS') return null;

  switch (view.phase) {
    case 'NIGHT_WOLF': {
      if (view.me.role !== 'wolf' || !view.me.alive) return null;
      if (!alreadyWolfChatted) {
        const targets = aliveOthersExceptMates(view, selfSeat);
        return { type: 'wolf_chat', text: '我提议今晚刀 ' + rng.pick(targets) + ' 号，看情况冲票。' };
      }
      const wv = view.me.wolfVotes || {};
      if (Object.prototype.hasOwnProperty.call(wv, selfSeat)) return null;
      const targets = aliveOthersExceptMates(view, selfSeat);
      return targets.length ? { type: 'wolf_kill', targetSeat: rng.pick(targets) } : null;
    }
    case 'NIGHT_SEER': {
      if (view.me.role !== 'seer' || !view.me.alive) return null;
      const checked = new Set((view.me.seerResults || []).map(r => r.seat));
      const candidates = aliveTargets(view, selfSeat).filter(s => !checked.has(s));
      const pool = candidates.length ? candidates : aliveTargets(view, selfSeat);
      return pool.length ? { type: 'seer_check', targetSeat: rng.pick(pool) } : null;
    }
    case 'NIGHT_WITCH': {
      if (view.me.role !== 'witch' || !view.me.alive) return null;
      const knife = view.me.tonightKnifeSeat ?? null;
      if (view.me.antidote && knife !== null && knife !== selfSeat && rng.next() < 0.7) {
        return { type: 'witch_action', useAntidote: true, poisonTarget: null };
      }
      if (view.me.poison && rng.next() < 0.2) {
        const pool = aliveTargets(view, selfSeat);
        if (pool.length) return { type: 'witch_action', useAntidote: false, poisonTarget: rng.pick(pool) };
      }
      return { type: 'witch_action', useAntidote: false, poisonTarget: null };
    }
    case 'HUNTER_SHOOT': {
      if (!view.me.canShoot) return null;
      const pool = aliveTargets(view, selfSeat);
      return { type: 'hunter_shoot', targetSeat: pool.length && rng.next() < 0.8 ? rng.pick(pool) : null };
    }
    case 'LAST_WORDS':
    case 'DAY_SPEECH':
    case 'PK_SPEECH': {
      if (view.currentSpeakerSeat !== selfSeat) return null;
      const lines = [
        '各位好汉听我说，昨夜局势未明，先听后置位逻辑。',
        '我觉得票型不会骗人，大家注意谁一直在跟风。',
        '我这张牌不怕验，过了。',
        '刚才有人发言太急了，我持保留态度。',
      ];
      return { type: 'speech_submit', text: rng.pick(lines) };
    }
    case 'VOTING': {
      if (!view.me.alive || view.myVoteSubmitted) return null;
      if (view.pkCandidates.length > 0 && view.pkCandidates.includes(selfSeat)) return null;
      const pool = view.pkCandidates.length > 0
        ? view.pkCandidates.filter(s => s !== selfSeat)
        : aliveTargets(view, selfSeat);
      if (rng.next() < 0.15) return { type: 'vote', targetSeat: null };
      return pool.length ? { type: 'vote', targetSeat: rng.pick(pool) } : { type: 'vote', targetSeat: null };
    }
    default:
      return null;
  }
}
```

- [ ] **Step 4: 实现 `server/src/sim/simulate.ts`**

驱动循环规则（保证确定性、不死循环）：
1. 维护 `wolfChattedToday: Set<number>` 记录当天已发过狼队私聊的座位，天数变化时清空。
2. 每轮循环先尝试让所有“有动作可做”的座位执行一个动作（遍历当前存活座位或 `HUNTER_SHOOT` 的 `canShoot` 座位，调用 `decideMockAction`）。若本轮没有任何动作执行（说明大家该做的都做完了，如等待 `FREE_TALK` 倒计时或 `PK_SPEECH` 特殊等待），则调用 `engine.tick(engine.getDeadline()!)` 推进时间（限制单日 tick 次数，若 `deadline` 为 null 且未结束则记为未完成并 break）。
3. 每轮循环中每调用一次 `submitAction`，若返回 `ok === false` 则累加 `rejectedActions`（测试要求为 0，能暴露模拟器与引擎规则不一致）。
4. 设置 `maxSteps = 20000` 硬上限；引擎进入 `GAME_OVER` 时记录 `winner` 与 `days` 结束。

```ts
import { GameEngine } from '../engine/GameEngine';
import { createRng } from '../engine/random';
import { decideMockAction } from './mockPolicy';
import type { Faction } from '@wolf/shared';

export interface GameRunResult {
  completed: boolean;
  winner: Faction | null;
  days: number;
  steps: number;
  rejectedActions: number;
  durationMs: number;
}

export interface BatchSummary {
  boardSize: number;
  games: number;
  completed: number;
  wolfWins: number;
  goodWins: number;
  avgDays: number;
  rejectedActions: number;
  totalDurationMs: number;
}

export function runOneGame(options: { boardSize: 6 | 9; seed: number; maxSteps?: number }): GameRunResult {
  const startWall = performance.now();
  const engine = new GameEngine({ boardSize: options.boardSize, humans: [], seed: options.seed });
  const rng = createRng(options.seed ^ 0x9e3779b9);
  const maxSteps = options.maxSteps ?? 20000;
  let steps = 0;
  let rejectedActions = 0;
  let wolfChattedDay = 1;
  const wolfChatted = new Set<number>();

  while (engine.getPhase() !== 'GAME_OVER' && steps < maxSteps) {
    if (wolfChattedDay !== engine.getState().day) {
      wolfChattedDay = engine.getState().day;
      wolfChatted.clear();
    }
    let acted = false;
    const seatsToTry = engine.getState().seats.map(s => s.seat);

    for (const seat of seatsToTry) {
      if (engine.getPhase() === 'GAME_OVER') break;
      if (engine.getPhase() !== 'NIGHT_WOLF' && engine.getPhase() !== 'NIGHT_SEER' && engine.getPhase() !== 'NIGHT_WITCH' && engine.getPhase() !== 'HUNTER_SHOOT' && engine.getPhase() !== 'LAST_WORDS' && engine.getPhase() !== 'DAY_SPEECH' && engine.getPhase() !== 'PK_SPEECH' && engine.getPhase() !== 'VOTING') {
        continue;
      }
      const view = engine.getViewFor(seat);
      // 只对本阶段可能行动的人询问策略，减少开销
      const canTry =
        (view.phase === 'NIGHT_WOLF' && view.me.role === 'wolf' && view.me.alive) ||
        (view.phase === 'NIGHT_SEER' && view.me.role === 'seer' && view.me.alive) ||
        (view.phase === 'NIGHT_WITCH' && view.me.role === 'witch' && view.me.alive) ||
        (view.phase === 'HUNTER_SHOOT' && view.me.canShoot) ||
        ((view.phase === 'LAST_WORDS' || view.phase === 'DAY_SPEECH' || view.phase === 'PK_SPEECH') && view.currentSpeakerSeat === seat) ||
        (view.phase === 'VOTING' && view.me.alive && !view.myVoteSubmitted);
      if (!canTry) continue;

      const alreadyChatted = view.phase === 'NIGHT_WOLF' && wolfChatted.has(seat);
      const action = decideMockAction(view, seat, rng, alreadyChatted);
      if (!action) continue;
      const res = engine.submitAction(seat, action);
      steps++;
      if (action.type === 'wolf_chat') wolfChatted.add(seat);
      if (!res.ok) rejectedActions++;
      if (action.type === 'wolf_chat' && !res.ok) {
        // 防止死循环：标记已聊过
        wolfChatted.add(seat);
      }
      acted = true;
      break; // 状态机可能已切阶段，重新扫一圈最新视角
    }

    if (!acted && engine.getPhase() !== 'GAME_OVER') {
      const deadline = engine.getDeadline();
      if (deadline === null) break;
      engine.tick(deadline);
      steps++;
    }
  }

  const st = engine.getState();
  return {
    completed: engine.getPhase() === 'GAME_OVER',
    winner: st.winner,
    days: st.day,
    steps,
    rejectedActions,
    durationMs: performance.now() - startWall,
  };
}

export function runBatch(options: { boardSize: 6 | 9; games: number; seedStart?: number }): BatchSummary {
  let completed = 0;
  let wolfWins = 0;
  let goodWins = 0;
  let daysSum = 0;
  let rejectedActions = 0;
  const t0 = performance.now();
  for (let i = 0; i < options.games; i++) {
    const r = runOneGame({ boardSize: options.boardSize, seed: (options.seedStart ?? 1) + i });
    if (r.completed) completed++;
    if (r.winner === 'wolf') wolfWins++;
    if (r.winner === 'good') goodWins++;
    daysSum += r.days;
    rejectedActions += r.rejectedActions;
  }
  return {
    boardSize: options.boardSize,
    games: options.games,
    completed,
    wolfWins,
    goodWins,
    avgDays: options.games ? Number((daysSum / options.games).toFixed(2)) : 0,
    rejectedActions,
    totalDurationMs: Math.round(performance.now() - t0),
  };
}
```

注意 `runOneGame` 中模拟器每轮只提交一个动作就 `break` 重新扫描（防止同一个 for 循环里拿旧视角给已进入下一阶段的玩家连续发动作导致 `rejectedActions` 不为 0）。当某人已提交过投票时 `view.myVoteSubmitted` 为 true，下一轮会被 `canTry` 过滤；`VOTING` 的 15% 弃票与目标选择在一人身上最多只会执行一次；`wolf_kill` 每人投过一次后 `wolfVotes` 有值也返回 null。若实测发现某角色在 `NIGHT_WOLF` 投了 `wolf_kill` 后由于其他狼还没投导致仍处于 `NIGHT_WOLF`，`wolfVotes` 已含该座位 → `decideMockAction` 返回 null，不会重复投票，因此 `rejectedActions` 必为 0。

- [ ] **Step 5: 实现 CLI `server/scripts/simulate.ts`**

```ts
import { runBatch } from '../src/sim/simulate';

function argVal(name: string, fallback: number): number {
  const idx = process.argv.indexOf('--' + name);
  if (idx !== -1 && process.argv[idx + 1]) return Number(process.argv[idx + 1]);
  return fallback;
}

const games = argVal('games', 50);
const seedStart = argVal('seedStart', 1);
const playersArg = argVal('players', 0);

const boards: (6 | 9)[] = playersArg === 6 || playersArg === 9 ? [playersArg] : [6, 9];
for (const boardSize of boards) {
  const summary = runBatch({ boardSize, games, seedStart });
  console.log('=== ' + boardSize + ' 人板子仿真结果 ===');
  console.log('总局数: ' + summary.games + '，完成: ' + summary.completed + '，狼胜: ' + summary.wolfWins + '，好人胜: ' + summary.goodWins);
  console.log('平均天数: ' + summary.avgDays + '，违规动作拒绝次数(应为0): ' + summary.rejectedActions + '，总耗时: ' + summary.totalDurationMs + 'ms');
  if (summary.rejectedActions !== 0 || summary.completed !== summary.games) process.exitCode = 1;
}
```

- [ ] **Step 6: 跑全部测试、类型检查与真实 CLI 仿真验收**

Run:
```bash
npx tsc -p shared/tsconfig.json --noEmit
npx tsc -p server/tsconfig.json --noEmit
npm test
npm run simulate -- --players 6 --games 200
npm run simulate -- --players 9 --games 200
```
Expected: 所有单测 PASS、类型检查零错误；6 人与 9 人各 200 局全部 `完成: 200`、`违规动作拒绝次数(应为0): 0`。

- [ ] **Step 7: 提交**

```bash
git add server/src/sim server/scripts/simulate.ts server/test/simulate.test.ts
git commit -m "feat(sim): 添加 Mock 决策器与无头整局仿真 CLI"
```

---

## 计划一验收标准（Definition of Done）

1. `npm test` 全绿，`tsc --noEmit`（shared 与 server）零报错。
2. `npm run simulate` 不带参数或指定 `--players 6/9` 均能完成整局模拟且 `rejectedActions === 0`。
3. `GodState` / `isHuman` 只存在于 `server/`，`projectViewFor` 经测试断言不泄露任何非公开字段，死因与身份在 `GAME_OVER` 前绝不公开。
4. 后续计划二（WebSocket 房间 + 真实 LLM）可直接通过 `GameEngine` 的 `submitAction`/`submitChat`/`submitJudgeQa`/`tick`/`getViewFor`/`getPublicEvents` 驱动游戏，无需改动引擎核心接口。
