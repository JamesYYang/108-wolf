import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { chromium, type Browser } from 'playwright-core';
import { WsServer } from '../server/src/net/wsServer';
import { buildLLMClientFromEnv } from '../server/src/ai/config';

async function main(): Promise<void> {
  const distIndex = path.resolve(process.cwd(), 'web/dist/index.html');
  const avatarSample = path.resolve(process.cwd(), 'web/public/avatars/hero_014.webp');
  if (!existsSync(distIndex) || !existsSync(avatarSample)) {
    console.error('未找到前端构建产物或头像文件（web/dist/index.html、web/public/avatars/hero_014.webp），请先运行 npm run build:web');
    process.exit(1);
  }

  const candidates = [
    process.env.EDGE_PATH,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/microsoft-edge',
    '/usr/bin/chromium',
    '/usr/bin/google-chrome',
  ].filter((p): p is string => Boolean(p));
  const edgePath = candidates.find(p => existsSync(p));
  if (!edgePath) {
    console.error('未找到本机 Edge/Chrome 可执行文件，请通过环境变量 EDGE_PATH 指定浏览器路径。');
    process.exit(1);
  }

  mkdirSync('tmp', { recursive: true });

  const { client } = buildLLMClientFromEnv({});
  const server = new WsServer({
    port: 0,
    llm: client,
    timers: { nightMs: 2500, speechMs: 8000, voteMs: 6000, freeTalkMs: 3000 },
    turnDelayMs: 900,
    streamDelayMs: 0,
  });
  const port = await server.start();
  const base = 'http://127.0.0.1:' + port;

  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({
      executablePath: edgePath,
      headless: true,
      args: ['--no-sandbox', '--disable-gpu'],
    });

    const ctxA = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const ctxB = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();

    await pageA.goto(base);
    await pageA.locator('h1', { hasText: '梁山狼人杀' }).waitFor({ timeout: 15000 });
    await pageA.waitForFunction(() => {
      return Array.from(document.querySelectorAll('button')).some(
        b => (b.textContent || '').includes('创建聚义厅') && !b.disabled,
      );
    }, undefined, { timeout: 15000 });
    await pageA.screenshot({ path: 'tmp/ui-1-home.png' });

    await pageA.getByRole('button', { name: /创建聚义厅/ }).click();
    await pageA.locator('.room-code-big').waitFor({ timeout: 15000 });
    const code = (await pageA.locator('.room-code-big').innerText()).trim();
    if (!/^\d{6}$/.test(code)) {
      throw new Error('房号格式不正确: ' + JSON.stringify(code));
    }

    await pageB.goto(base + '/?room=' + code);
    const joinInput = pageB.locator('input[placeholder="输入 6 位聚义厅房号"]');
    await joinInput.waitFor({ timeout: 15000 });
    const inputVal = await joinInput.inputValue();
    if (inputVal !== code) {
      throw new Error('B 端加入输入框未自动填入房号，期望 ' + code + '，实际 ' + inputVal);
    }
    await pageB.getByRole('button', { name: /入席/ }).first().click();

    await pageA.getByText(/已就位 2/).waitFor({ timeout: 15000 });
    await pageB.getByText(/已就位 2/).waitFor({ timeout: 15000 });
    await pageA.screenshot({ path: 'tmp/ui-2-lobby.png' });

    // 保持默认 9 人板直接开局
    await pageA.getByRole('button', { name: /开坛作法/ }).click();

    for (const page of [pageA, pageB]) {
      await page.locator('.judge-banner').waitFor({ timeout: 20000 });
      await page.locator('.seat-card').nth(8).waitFor({ timeout: 20000 });
    }
    await pageA.waitForSelector('.app-shell.theme-night', { timeout: 10000 });
    await pageA.waitForFunction(
      () => Array.from(document.images).every(img => img.complete && img.naturalWidth > 0),
      undefined,
      { timeout: 10000 },
    );
    await pageA.waitForTimeout(300);

    await pageA.screenshot({ path: 'tmp/ui-3-game.png', fullPage: true });
    await pageB.screenshot({ path: 'tmp/ui-4-game-b.png', fullPage: true });

    for (const [label, page] of [['A', pageA], ['B', pageB]] as const) {
      await page.waitForFunction(
        () => Array.from(document.images).every(img => img.complete && img.naturalWidth > 0),
        undefined,
        { timeout: 10000 },
      );
      const allLoaded = await page.evaluate(() =>
        Array.from(document.images).every(img => img.complete && img.naturalWidth > 0),
      );
      if (!allLoaded) throw new Error(label + ' 端存在未加载成功或破图的头像 <img>');

      const bodyText = await page.locator('body').innerText();
      if (bodyText.includes('真人玩家') || bodyText.includes('AI 好汉')) {
        throw new Error(label + ' 端对局页面泄露了真人/AI 标签');
      }
    }

    const mySeatA = (await pageA.locator('.seat-card.is-me .seat-name').innerText()).trim();
    const mySeatB = (await pageB.locator('.seat-card.is-me .seat-name').innerText()).trim();
    if (mySeatA === mySeatB) {
      throw new Error('两端绑定到了同一个座位: ' + mySeatA);
    }

    const nightClass = await pageA.locator('.app-shell').getAttribute('class');
    const isNight = await pageA.locator('.app-shell').evaluate(el => el.classList.contains('theme-night'));
    if (!isNight) throw new Error('开局根节点应为 theme-night，实际: ' + nightClass);
    const nightBg = await pageA.locator('.app-shell').evaluate(el => getComputedStyle(el).backgroundImage);
    const nightOverlayOpacity = await pageA.locator('.app-shell').evaluate(el => getComputedStyle(el, '::after').opacity);
    if (nightOverlayOpacity !== '0') throw new Error('夜晚白昼遮罩层 opacity 应为 0，实际: ' + nightOverlayOpacity);
    const nightBadge = await pageA.locator('.daynight-badge.night-badge').innerText();

    const chatBox = await pageA.locator('.chat-panel').boundingBox();
    if (!chatBox || chatBox.width < 450 || chatBox.height < 650) {
      throw new Error('议事面板尺寸不足: ' + JSON.stringify(chatBox) + '（期望宽>=450、高>=650）');
    }

    // 矮屏笔记本分辨率下座位网格不得与法官横幅或底部操作面板重叠
    for (const vp of [{ width: 1280, height: 720 }, { width: 1366, height: 768 }]) {
      await pageA.setViewportSize(vp);
      await pageA.waitForTimeout(150);
      await pageA.locator('.game-main').evaluate(el => { el.scrollTop = 0; });
      const judgeBox = await pageA.locator('.judge-banner').boundingBox();
      const gridBox = await pageA.locator('.seats-grid').boundingBox();
      const actionBox = await pageA.locator('.action-panel').boundingBox();
      if (!judgeBox || !gridBox || !actionBox) {
        throw new Error('矮屏布局元素缺失: ' + JSON.stringify({ vp, judgeBox, gridBox, actionBox }));
      }
      const noJudgeOverlap = gridBox.y >= judgeBox.y + judgeBox.height - 2;
      const noActionOverlap = gridBox.y + gridBox.height <= actionBox.y + 2;
      if (!noJudgeOverlap || !noActionOverlap) {
        throw new Error('矮屏座位网格重叠 (' + vp.width + 'x' + vp.height + '): ' + JSON.stringify({ judgeBox, gridBox, actionBox }));
      }
      const scrollable = await pageA.locator('.game-main').evaluate(el => {
        el.scrollTop = el.scrollHeight;
        const ok = el.scrollTop > 0 || el.scrollHeight <= el.clientHeight;
        el.scrollTop = 0;
        return ok;
      });
      if (!scrollable) throw new Error('矮屏 .game-main 无法内部滚动 (' + vp.width + 'x' + vp.height + ')');
      console.log('矮屏无重叠确认: ' + vp.width + 'x' + vp.height);
    }
    await pageA.setViewportSize({ width: 1366, height: 900 });

    await pageA.waitForSelector('.app-shell.theme-day', { timeout: 20000 });
    await pageA.waitForTimeout(1250);
    await pageA.screenshot({ path: 'tmp/ui-5-day-game.png', fullPage: true });

    const dayClass = await pageA.locator('.app-shell').getAttribute('class');
    const dayOverlay = await pageA.locator('.app-shell').evaluate(el => ({
      bg: getComputedStyle(el, '::after').backgroundImage,
      opacity: getComputedStyle(el, '::after').opacity,
      bannerOnTop: (() => {
        const banner = document.querySelector('.judge-banner');
        if (!banner) return false;
        const r = banner.getBoundingClientRect();
        return Boolean(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('.judge-banner'));
      })(),
    }));
    if (dayOverlay.opacity !== '1' || !dayOverlay.bg.includes('gradient') || dayOverlay.bg === nightBg) {
      throw new Error('白天渐变遮罩层未正确生效: ' + JSON.stringify(dayOverlay));
    }
    if (!dayOverlay.bannerOnTop) {
      throw new Error('白天渐变遮罩层覆盖了面板内容或拦截层级异常');
    }
    const dayBadge = await pageA.locator('.daynight-badge.day-badge').innerText();

    console.log('UI 冒烟通过');
    console.log('A 端座位: ' + mySeatA + ' | B 端座位: ' + mySeatB);
    console.log('议事面板尺寸: ' + Math.round(chatBox.width) + 'x' + Math.round(chatBox.height));
    console.log('夜晚确认 class=' + nightClass + ' 徽章=' + nightBadge);
    console.log('白天确认 class=' + dayClass + ' 徽章=' + dayBadge);
    for (const f of ['tmp/ui-1-home.png', 'tmp/ui-2-lobby.png', 'tmp/ui-3-game.png', 'tmp/ui-4-game-b.png', 'tmp/ui-5-day-game.png']) {
      console.log('截图: ' + path.resolve(f));
    }
  } finally {
    if (browser) await browser.close();
    await server.close();
  }
}

main().catch(err => {
  console.error(err instanceof Error ? err.stack : err);
  process.exit(1);
});
