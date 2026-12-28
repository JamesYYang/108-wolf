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
  enableThinking?: boolean;
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export class LLMGateway implements LLMClient {
  private readonly cfg: Required<Omit<LLMGatewayConfig, 'fetchImpl' | 'enableThinking'>> & { fetchImpl: typeof fetch; enableThinking?: boolean };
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
      enableThinking: config.enableThinking,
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
          if (this.cfg.enableThinking !== undefined) body.enable_thinking = this.cfg.enableThinking;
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
