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
