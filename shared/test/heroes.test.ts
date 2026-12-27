import { describe, it, expect } from 'vitest';
import { HEROES, getHeroById, BOARD_PRESETS, DEFAULT_TIMERS } from '../src/index';

describe('108 将名录与规则常量', () => {
  it('恰好 108 人，id 1..108 连续且姓名唯一', () => {
    expect(HEROES).toHaveLength(108);
    const ids = HEROES.map(h => h.id);
    expect(new Set(ids).size).toBe(108);
    expect(Math.min(...ids)).toBe(1);
    expect(Math.max(...ids)).toBe(108);
    expect(new Set(HEROES.map(h => h.name)).size).toBe(108);
  });

  it('关键好汉排位与小浣熊卡序号一致', () => {
    expect(getHeroById(1)).toMatchObject({ name: '宋江', nickname: '呼保义', star: '天魁星' });
    expect(getHeroById(3).name).toBe('吴用');
    expect(getHeroById(4)).toMatchObject({ name: '公孙胜', nickname: '入云龙' });
    expect(getHeroById(13)).toMatchObject({ name: '鲁智深', nickname: '花和尚' });
    expect(getHeroById(14)).toMatchObject({ name: '武松', nickname: '行者' });
    expect(getHeroById(22)).toMatchObject({ name: '李逵', nickname: '黑旋风' });
    expect(getHeroById(108).name).toBe('段景住');
  });

  it('每位好汉头像路径统一指向本地 /avatars/hero_xxx.webp', () => {
    expect(getHeroById(1).avatar).toBe('/avatars/hero_001.webp');
    expect(getHeroById(108).avatar).toBe('/avatars/hero_108.webp');
  });

  it('板子角色配置正确', () => {
    expect(BOARD_PRESETS[9].filter(r => r === 'wolf')).toHaveLength(3);
    expect(BOARD_PRESETS[9]).toHaveLength(9);
    expect(BOARD_PRESETS[6]).toHaveLength(6);
    expect(BOARD_PRESETS[6]).not.toContain('hunter');
    expect(DEFAULT_TIMERS.nightMs).toBe(45000);
  });
});
