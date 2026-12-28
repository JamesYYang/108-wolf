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

describe('LLMGateway enable_thinking 参数透传', () => {
  it('配置 enableThinking 时写入 enable_thinking，未配置时不带该字段', async () => {
    const bodies: Record<string, unknown>[] = [];
    const fakeFetch: typeof fetch = async (_u, init) => { bodies.push(JSON.parse(String(init?.body))); return okJson('ok'); };
    const gw1 = new LLMGateway({ baseUrl: 'https://x.test', apiKey: 'k', model: 'm', maxRetries: 0, enableThinking: false, fetchImpl: fakeFetch });
    await gw1.complete({ system: 's', user: 'u' });
    expect(bodies[0].enable_thinking).toBe(false);
    const gw2 = new LLMGateway({ baseUrl: 'https://x.test', apiKey: 'k', model: 'm', maxRetries: 0, fetchImpl: fakeFetch });
    await gw2.complete({ system: 's', user: 'u' });
    expect('enable_thinking' in bodies[1]).toBe(false);
  });
});
