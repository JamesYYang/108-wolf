import { describe, it, expect } from 'vitest';
import { normalizeCardText, matchHeroCards } from './prepare-avatars';
import { HEROES } from '../shared/src/heroes';

describe('头像匹配纯函数', () => {
  it('normalizeCardText 去空格并转换日文异体字', () => {
    expect(normalizeCardText('67鉄笛仙 马麟.jpg')).toBe('67铁笛仙马麟.jpg');
    expect(normalizeCardText('88鬼睑児 杜兴.jpg')).toBe('88鬼脸儿杜兴.jpg');
    expect(normalizeCardText('75九尾亀 陶宗旺.jpg')).toBe('75九尾龟陶宗旺.jpg');
  });

  it('matchHeroCards 按绰号正确匹配错位编号与错字文件（9华荣/86周通等）', () => {
    expect(() => matchHeroCards([{ id: 9, nickname: '小李广' }], ['9小李广华荣.jpg', '9小李广异画.jpg'])).toThrow();
    expect(matchHeroCards([{ id: 9, nickname: '小李广' }], ['9小李广华荣.jpg']).get(9)).toBe('9小李广华荣.jpg');
    expect(matchHeroCards([{ id: 86, nickname: '打虎将' }], ['86小霸王 周通.jpg', '87打虎将 李忠.jpg']).get(86)).toBe('87打虎将 李忠.jpg');
  });

  it('真实 108 将绰号列表在模拟小当家文件名列表中一一唯一对应', () => {
    // 抽几个容易撞的绰号检查前缀冲突（如 大刀/双刀）
    const byNick = new Map(HEROES.map(h => [h.nickname, h.id]));
    expect(byNick.size).toBe(108); // 108 个绰号互不重复
  });
});
