import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { HEROES } from '../shared/src/heroes';

const VARIANT_MAP: Record<string, string> = {
  鉄: '铁',
  亀: '龟',
  児: '儿',
  銭: '钱',
  遅: '迟',
  険: '险',
  睑: '脸',
};

export function normalizeCardText(s: string): string {
  let out = s.replace(/\s+/g, '');
  for (const [from, to] of Object.entries(VARIANT_MAP)) {
    out = out.replace(new RegExp(from, 'g'), to);
  }
  return out;
}

export function matchHeroCards(
  heroList: { id: number; nickname: string }[],
  filePaths: string[],
): Map<number, string> {
  const result = new Map<number, string>();
  const errors: string[] = [];
  for (const hero of heroList) {
    const nickname = normalizeCardText(hero.nickname);
    const matched = filePaths.filter((p) => normalizeCardText(p).includes(nickname));
    if (matched.length !== 1) {
      errors.push(`hero ${hero.id}(${hero.nickname}) matched ${matched.length}: [${matched.join(', ')}]`);
    } else {
      result.set(hero.id, matched[0]);
    }
  }
  if (errors.length > 0) {
    throw new Error(`头像卡片匹配失败（非唯一或未命中）:\n${errors.join('\n')}`);
  }
  return result;
}

export const CROP_OVERRIDES: Record<number, { left: number; top: number; size: number }> = {
  // 坐标基于原图参考分辨率 640×475，应用时按实际尺寸等比缩放
  1: { left: 40, top: 18, size: 238 }, // 宋江：避开右上角背面红角
  4: { left: 88, top: 36, size: 205 }, // 公孙胜：框住绿发道冠脸部与紫色道袍双肩、剑居中
  6: { left: 90, top: 50, size: 175 }, // 林冲：放大白毡帽红缨与脸部、避开左粉边
};

function pad3(n: number): string {
  return String(n).padStart(3, '0');
}

async function fetchJson(url: string): Promise<any> {
  const res = await fetch(url, { headers: { 'User-Agent': 'wolf-avatar-script' } });
  if (!res.ok) throw new Error(`GET ${url} failed: HTTP ${res.status}`);
  return res.json();
}

async function downloadWithRetry(url: string, dest: string): Promise<void> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'wolf-avatar-script' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      fs.writeFileSync(dest, buf);
      return;
    } catch (err) {
      lastErr = err;
      if (attempt < 3) await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw new Error(`下载失败（重试 3 次）${url}: ${String(lastErr)}`);
}

async function buildPreview(outFile: string): Promise<void> {
  const cols = 12;
  const cellW = 110;
  const cellH = 130;
  const sorted = [...HEROES].sort((a, b) => a.id - b.id);
  const composites: { input: Buffer; left: number; top: number }[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const h = sorted[i];
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = col * cellW;
    const y = row * cellH;
    const avatarBuf = await sharp(path.join('web/public/avatars', `hero_${pad3(h.id)}.webp`))
      .resize(96, 96)
      .toBuffer();
    composites.push({ input: avatarBuf, left: x + 7, top: y + 4 });
    const label = `${h.id} ${h.name}`.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const svg = Buffer.from(
      `<svg width="${cellW}" height="${cellH}" xmlns="http://www.w3.org/2000/svg"><text x="${cellW / 2}" y="121" text-anchor="middle" font-size="13" fill="#f5e6c8" font-family="sans-serif">${label}</text></svg>`,
    );
    composites.push({ input: svg, left: x, top: y });
  }
  await sharp({
    create: {
      width: cols * cellW,
      height: Math.ceil(sorted.length / cols) * cellH,
      channels: 3,
      background: '#241b14',
    },
  })
    .composite(composites)
    .jpeg({ quality: 90 })
    .toFile(outFile);
}

async function main(): Promise<void> {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const cacheDir = path.join(rootDir, 'tmp/raw-cards');
  const avatarDir = path.join(rootDir, 'web/public/avatars');
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.mkdirSync(avatarDir, { recursive: true });

  const treeData = await fetchJson('https://api.github.com/repos/a2337230/shuihuzhuan/git/trees/master?recursive=1');
  const imagePaths: string[] = (treeData.tree as { path: string; type: string }[])
    .filter((entry) => entry.type === 'blob' && !entry.path.includes('/') && /\.(jpg|png|webp)$/i.test(entry.path))
    .map((entry) => entry.path);
  console.log(`仓库根目录图片数: ${imagePaths.length}`);

  const matched = matchHeroCards(HEROES, imagePaths);
  console.log(`唯一匹配英雄数: ${matched.size}`);

  const heroes = [...HEROES].sort((a, b) => a.id - b.id);
  let cursor = 0;
  let downloaded = 0;
  const worker = async () => {
    while (cursor < heroes.length) {
      const h = heroes[cursor++];
      const filePath = matched.get(h.id)!;
      const cacheFile = path.join(cacheDir, `hero_${pad3(h.id)}.jpg`);
      if (!fs.existsSync(cacheFile)) {
        const url = 'https://raw.githubusercontent.com/a2337230/shuihuzhuan/master/' + encodeURIComponent(filePath);
        await downloadWithRetry(url, cacheFile);
        downloaded++;
      }
    }
  };
  await Promise.all(Array.from({ length: 8 }, () => worker()));
  console.log(`本次新下载原图: ${downloaded}`);

  const manifest: Record<string, { nickname: string; name: string; sourceFile: string; avatar: string }> = {};
  for (const h of heroes) {
    const sourceFile = matched.get(h.id)!;
    const cacheFile = path.join(cacheDir, `hero_${pad3(h.id)}.jpg`);
    const outFile = path.join(avatarDir, `hero_${pad3(h.id)}.webp`);
    const meta = await sharp(cacheFile).metadata();
    const W = meta.width;
    const H = meta.height;
    if (!W || !H) throw new Error(`无法读取原图尺寸: ${cacheFile}`);
    const override = CROP_OVERRIDES[h.id];
    let left: number;
    let top: number;
    let side: number;
    let cropHeight: number;
    if (override) {
      const sx = W / 640;
      const sy = H / 475;
      left = Math.round(override.left * sx);
      top = Math.round(override.top * sy);
      side = Math.round(override.size * sx);
      const sizeY = Math.round(override.size * sy);
      const cropW = Math.min(side, W - left);
      cropHeight = Math.min(sizeY, H - top);
      side = cropW;
    } else {
      const leftHalfW = W / H > 1.2 ? Math.floor(W / 2) : W;
      left = Math.round(leftHalfW * 0.14);
      side = Math.round(leftHalfW * 0.83);
      top = Math.round(H * 0.04);
      cropHeight = Math.min(side, H - top);
    }
    await sharp(cacheFile)
      .extract({ left, top, width: side, height: cropHeight })
      .resize(256, 256)
      .webp({ quality: 85 })
      .toFile(outFile);
    manifest[pad3(h.id)] = {
      nickname: h.nickname,
      name: h.name,
      sourceFile,
      avatar: `hero_${pad3(h.id)}.webp`,
    };
  }

  fs.writeFileSync(path.join(cacheDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  const previewFile = path.join(rootDir, 'tmp/avatar-preview.jpg');
  await buildPreview(previewFile);
  console.log(`已生成 108 张头像到 ${avatarDir}，预览图 ${previewFile}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
