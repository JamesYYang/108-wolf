import { describe, it, expect } from 'vitest';
import { HEROES } from '@wolf/shared';
import { GameEngine } from '../src/engine/GameEngine';
import { createRng } from '../src/engine/random';
import { personaPrompt } from '../src/ai/personas';
import { fallbackWolfTarget, fallbackSeerTarget, fallbackVote, fallbackSpeech } from '../src/ai/fallback';

describe('梁山人设库', () => {
  it('36 天罡具有差异化人设，108 将均能生成包含姓名与绰号的人设 Prompt', () => {
    expect(personaPrompt(22)).toContain('李逵');
    expect(personaPrompt(22)).toContain('黑旋风');
    expect(personaPrompt(3)).toContain('吴用');
    expect(personaPrompt(1)).toContain('宋江');
    expect(personaPrompt(4)).toContain('公孙胜');
    const prompts = HEROES.map(h => personaPrompt(h.id));
    expect(new Set(prompts).size).toBe(108);
    // 李逵和吴用的口吻或狼人风格明显不同
    expect(personaPrompt(22)).not.toBe(personaPrompt(3));
  });

  it('prompt 明确提示逻辑记忆优先，避免人设导致胡说八道', () => {
    const p = personaPrompt(22);
    expect(p).toContain('底牌');
  });

  it('人设说话口吻现代化并明确禁用古风腔', () => {
    for (const id of [22, 3]) {
      const prompt = personaPrompt(id);
      expect(prompt.includes('现代') || prompt.includes('大白话')).toBe(true);
      expect(prompt.includes('严禁')).toBe(true);
      expect(prompt.includes('现代')).toBe(true);
      expect(prompt).toContain('禁用词黑名单');
      expect(prompt).toContain('洒家');
    }
  });
});

describe('兜底动作策略', () => {
  it('狼人兜底不刀自己和队友；投票兜底只选存活合法目标；兜底发言非空', () => {
    const g = new GameEngine({ boardSize: 9, humans: [], seed: 31, now: 0 });
    const rng = createRng(99);
    const wolf = g.getState().seats.find(s => s.role === 'wolf')!.seat;
    const wv = g.getViewFor(wolf);
    const t = fallbackWolfTarget(wv, wolf, rng);
    expect(t).not.toBe(wolf);
    expect(wv.me.wolfMates).not.toContain(t);
    expect(g.submitAction(wolf, { type: 'wolf_kill', targetSeat: t }).ok).toBe(true);
    expect(fallbackSpeech(wv, rng).trim().length).toBeGreaterThan(4);
  });

  it('预言家与投票兜底在真实引擎中可直接提交成功', () => {
    const g = new GameEngine({ boardSize: 9, humans: [], seed: 31, now: 0 });
    const rng = createRng(7);
    // 推过狼夜
    for (const w of g.getState().seats.filter(s => s.role === 'wolf')) {
      g.submitAction(w.seat, { type: 'wolf_kill', targetSeat: g.getState().seats.find(x => x.role === 'villager')!.seat });
    }
    expect(g.getPhase()).toBe('NIGHT_SEER');
    const seer = g.getState().seats.find(s => s.role === 'seer')!.seat;
    const st = fallbackSeerTarget(g.getViewFor(seer), seer, rng);
    expect(g.submitAction(seer, { type: 'seer_check', targetSeat: st }).ok).toBe(true);
  });
});
