# AI 水浒狼人杀

AI 公孙胜担任法官播报与点评，玩家随机获得梁山 108 将星号名号（不显示真人/AI 标签），AI 玩家按好汉性格扮演发言与行动；赛后揭晓各座位真身，并公开 AI 的内心戏。

## 环境要求与安装

- Node.js >= 22
- 安装依赖：`npm install`

## 配置模型

```bash
cp .env.example .env
```

在 `.env` 中填入 `LLM_API_KEY`（默认使用 DeepSeek 兼容接口，可按需修改 `LLM_BASE_URL`、`LLM_MODEL`、`LLM_CONCURRENCY`）。不填 Key 也能以本地兜底 AI（local-fallback）模式完整跑通对局流程。请勿提交真实 `.env` 或密钥。

## 当前进度

- 计划一：核心狼人杀引擎（已完成）。
- 计划二：联机房间与 AI 网关、公孙胜裁判、人设 AI 玩家（本计划完成后可用）。运行服务端：`npm run start:server`（默认 3001 端口，`/health` 健康检查）。
- 计划三：前端开发中。

## 常用命令

- `npm test`：运行全部单测与集成测试。
- `npm run simulate`：无 LLM 的纯引擎批量仿真。
- `npm run start:server`：启动 WebSocket/HTTP 服务端。
- 前端开发：开两个终端分别运行 `npm run dev`（启动服务端）和 `npm run dev:web`（启动 Vite 前端，代理 `/ws`）。
- `npm run build:web`：构建前端；`npm run avatars`：生成 108 将本地头像。
- `npm run sim:online -- --players 9 --humans 1`：带 LLM 网关的联机会话仿真（支持 `--players 6|9` 与 `--humans N`），在终端观察公孙胜播报、AI 发言与赛后真身揭晓。

## 素材版权

人物姓名与绰号来自公有领域名著《水浒传》；计划使用的插画素材版权限制详见 [assets/NOTICE.md](assets/NOTICE.md)，仅限个人学习与非商业娱乐用途。
