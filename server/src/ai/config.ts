import type { LLMClient } from './llmGateway';
import { LLMGateway } from './llmGateway';
import { FakeLLMClient } from './fakeLLM';

export function buildLLMClientFromEnv(env: NodeJS.ProcessEnv = process.env): { client: LLMClient; mode: 'live' | 'local-fallback' } {
  const apiKey = env.LLM_API_KEY?.trim();
  if (apiKey) {
    const n = Number(env.LLM_CONCURRENCY || 4);
    const concurrency = Number.isInteger(n) && n >= 1 ? n : 4;
    const rawThink = env.LLM_ENABLE_THINKING?.trim().toLowerCase();
    const enableThinking = rawThink === 'true' ? true : rawThink === 'false' ? false : undefined;
    return {
      mode: 'live',
      client: new LLMGateway({
        apiKey,
        baseUrl: (env.LLM_BASE_URL || 'https://api.deepseek.com').trim(),
        model: (env.LLM_MODEL || 'deepseek-chat').trim(),
        concurrency,
        enableThinking,
      }),
    };
  }
  const client = new FakeLLMClient(req => {
    if (req.json) throw new Error('local-fallback 模式不使用 LLM JSON，直接走规则兜底');
    return '贫道夜观天象，吉凶皆在人心，诸君且凭本事定夺。';
  });
  return { mode: 'local-fallback', client };
}
