import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import { WsServer } from '../src/net/wsServer';
import { buildLLMClientFromEnv } from '../src/ai/config';

// 本测试依赖先执行 npm run build:web 生成 web/dist；未构建时自动跳过以免 clone 后直接 npm test 报错。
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
