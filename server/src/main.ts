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
  const parseNonNegativeInt = (raw: string | undefined): number | undefined => {
    if (!raw) return undefined;
    const n = Number.parseInt(raw, 10);
    return Number.isInteger(n) && n >= 0 ? n : undefined;
  };
  const streamDelayMs = parseNonNegativeInt(process.env.AI_STREAM_DELAY_MS);
  const turnDelayMs = parseNonNegativeInt(process.env.AI_TURN_DELAY_MS);
  const server = new WsServer({
    port,
    llm: client,
    ...(streamDelayMs !== undefined ? { streamDelayMs } : {}),
    ...(turnDelayMs !== undefined ? { turnDelayMs } : {}),
  });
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
