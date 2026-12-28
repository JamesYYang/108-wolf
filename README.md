# AI 水浒狼人杀

AI 公孙胜担任法官播报与点评，真人玩家与 AI 同席竞技，聚义厅上只论言词、不揭真身。

## 玩法亮点

- **AI 公孙胜当裁判**：入云龙·公孙胜主持全流程（发牌、黑夜天亮、遗言、投票、PK、结算），播报点评江湖味十足，还可随时向法官提问规则。
- **108 将名号隐藏真人与 AI**：所有玩家随机领取梁山 108 将的星号、绰号、姓名与头像，界面不显示「真人玩家」或「AI 好汉」标签，人数不足自动由 AI 好汉补满。
- **AI 按梁山性格扮演**：每位 AI 好汉依据自身原著人设发言、推理、骗人、带队或藏锋，狼队还有夜间密语频道。
- **赛后揭晓真身与内心戏**：对局结束公开所有座位的真人/AI 真身与底牌，并披露 AI 整局的内心盘算与决策心路。

## 快速开始（最推荐玩法）

1. **环境准备**：Node.js >= 22。执行 `npm install` 安装依赖。
2. **配置模型**：复制 `.env.example` 为 `.env`，填入 `LLM_API_KEY`（DeepSeek 等 OpenAI 兼容 Key，可按需修改 `LLM_BASE_URL`、`LLM_MODEL`、`LLM_CONCURRENCY`）。不填 Key 也能玩——会自动进入本地规则兜底 AI（local-fallback）模式，虽无大模型智能，但完整对局流程全部可跑通。请勿提交真实 `.env` 或密钥。
3. **一键构建并启动**：
   ```bash
   npm run build:web
   npm run dev
   ```
   `npm run dev` 等价于 `npm run start:server`，服务端同时托管前端构建产物（`web/dist`）与同源 WebSocket（`/ws`），默认监听 `3001` 端口（可通过 `PORT` 环境变量修改），并已监听 `0.0.0.0`。
4. **进入游戏与多人联机**：浏览器打开 `http://localhost:3001`，点「创建聚义厅 · 开局选号」。朋友在同一局域网可访问 `http://<你的局域网IP>:3001/?room=<房号>`（或在首页输入房号点「入席」）加入。本机测试多人：多开几个浏览器窗口/标签页即可（登录态存于 sessionStorage，互相隔离不顶号），或用 Edge + Chrome 各开一页。
5. **开发热更新模式**：终端 1 跑 `npm run dev`（后端 3001），终端 2 跑 `npm run dev:web`（Vite 前端 5173，自动代理 `/ws` 到 3001），浏览器访问 `http://localhost:5173`。

## 测试与验收命令

- `npm test`：运行全部单元测试与集成测试（含生产静态页面与头像托管测试）。
- `npm run simulate`：无 LLM 的纯引擎批量仿真。
- `npm run sim:online`：带 LLM 网关的联机会话仿真，例如 `npm run sim:online -- --players 9 --humans 1`（支持 `--players 6|9` 与 `--humans N`）。
- `npm run build:web`：构建前端生产产物到 `web/dist`。
- `npm run avatars`：重新生成 108 将本地头像到 `web/public/avatars`。
- `npm run smoke:ui`：启动真实后端并用 playwright-core 驱动本机已安装的 Edge/Chrome 开两个隔离浏览器上下文做端到端冒烟（创建房间、房号链接加入、9 人开局、头像与反剧透校验，截图输出至 `tmp/ui-*.png`）。需先执行 `npm run build:web`，且本机装有 Edge/Chrome（非标准路径可用环境变量 `EDGE_PATH` 指定）。
- 类型检查：`npx tsc -p shared/tsconfig.json --noEmit`、`npx tsc -p server/tsconfig.json --noEmit`、`npx tsc -p web/tsconfig.json --noEmit`、`npx tsc -p scripts/tsconfig.json --noEmit`。

## 当前进度

- 计划一：核心狼人杀引擎（已完成）。
- 计划二：联机房间与 AI 网关、公孙胜裁判、人设 AI 玩家（已完成）。
- 计划三：聚义厅前端、108 将头像与端到端冒烟（已完成）。

## 素材版权

人物姓名与绰号来自公有领域名著《水浒传》；计划使用的插画素材版权限制详见 [assets/NOTICE.md](assets/NOTICE.md)，仅限个人学习与非商业娱乐用途。
