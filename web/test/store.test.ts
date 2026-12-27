import { describe, it, expect } from 'vitest';
import type { ServerMessage, PlayerView } from '@wolf/shared';
import { initialClientState, reduceServerMessage, applyLocalReset } from '../src/state/store';
import type { ClientGameState } from '../src/state/store';

function fakeView(seatId = 3): PlayerView {
  return {
    seatId, day: 1, phase: 'DAY_SPEECH', deadlineTs: 1000, winner: null,
    seats: [], currentSpeakerSeat: seatId, pkCandidates: [], publicEvents: [],
    me: { role: 'villager', alive: true },
  };
}

describe('前端客户端状态 reducer', () => {
  it('joined 写入房间凭证并标记 entered；view 更新专属视角', () => {
    let s = initialClientState;
    s = reduceServerMessage(s, { type: 'joined', roomCode: '123456', playerToken: 'tok-12345678', isHost: true, seatId: null });
    expect(s.entered).toBe(true);
    expect(s.roomCode).toBe('123456');
    expect(s.isHost).toBe(true);
    s = reduceServerMessage(s, { type: 'view', view: fakeView(3) });
    expect(s.view?.seatId).toBe(3);
    expect(s.view?.me.role).toBe('villager');
  });

  it('speech 流式拼接在 SPEECH 事件到达时按 (seat, text) 移除对应 stream 并追加 feed；其他座位并行流不误删', () => {
    let s = { ...initialClientState, entered: true };
    const msgs: ServerMessage[] = [
      { type: 'stream', streamId: 'a', kind: 'speech', seat: 2, text: '诸位好汉', done: false },
      { type: 'stream', streamId: 'b', kind: 'speech', seat: 5, text: '我是预言家', done: false },
      { type: 'stream', streamId: 'a', kind: 'speech', seat: 2, text: '听我说', done: false },
      { type: 'stream', streamId: 'a', kind: 'speech', seat: 2, text: '', done: true },
    ];
    for (const m of msgs) s = reduceServerMessage(s, m, 100);
    expect(s.streams).toHaveLength(2);
    const a = s.streams.find(x => x.streamId === 'a')!;
    expect(a.text).toBe('诸位好汉听我说');
    expect(a.done).toBe(true); // done 后仍保留等 SPEECH 替换，防闪烁

    // 收到 2 号 SPEECH 事件：替换 a，保留 b
    s = reduceServerMessage(s, {
      type: 'events',
      events: [{ type: 'SPEECH', seat: 2, kind: 'speech', text: '诸位好汉听我说' }],
    }, 200);
    expect(s.streams.map(x => x.streamId)).toEqual(['b']);
    expect(s.feed.some(f => f.type === 'speech' && f.text === '诸位好汉听我说')).toBe(true);
  });

  it('发言中途超时收到兜底 SPEECH 时无条件清空该座位半截 speech stream，保留其他座位流', () => {
    let s = { ...initialClientState, entered: true };
    s = reduceServerMessage(s, { type: 'stream', streamId: 'p1', kind: 'speech', seat: 3, text: '没说完的话', done: false });
    s = reduceServerMessage(s, { type: 'stream', streamId: 'p2', kind: 'speech', seat: 4, text: '别人还在说', done: false });
    expect(s.streams).toHaveLength(2);
    s = reduceServerMessage(s, {
      type: 'events',
      events: [{ type: 'SPEECH', seat: 3, kind: 'speech', text: '（发言超时，主持人收尾）' }],
    });
    expect(s.streams.map(x => x.streamId)).toEqual(['p2']);
    expect(s.feed.some(f => f.type === 'speech' && f.text === '（发言超时，主持人收尾）')).toBe(true);
  });

  it('judge 流在打字中进 judgeLive，done 时归入 feed 并更新 lastJudgeText；重连失败清场回首页', () => {
    let s = { ...initialClientState, entered: true, roomCode: '123456' };
    s = reduceServerMessage(s, { type: 'stream', streamId: 'j1', kind: 'judge', seat: null, text: '天黑请', done: false });
    expect(s.judgeLive?.text).toBe('天黑请');
    expect(s.judgeLive?.streamId).toBe('j1');
    s = reduceServerMessage(s, { type: 'stream', streamId: 'j1', kind: 'judge', seat: null, text: '闭眼', done: true });
    expect(s.judgeLive).toBeNull();
    expect(s.lastJudgeText).toContain('天黑请闭眼');
    expect(s.feed.some(f => f.type === 'judge' && f.text.includes('天黑请闭眼'))).toBe(true);

    s = reduceServerMessage(s, { type: 'error', message: '重连失败：房间或玩家凭证无效' });
    expect(s.entered).toBe(false);
    expect(s.roomCode).toBe('');
    expect(s.errorBanner).toContain('重连失败');
  });

  it('room_state 从 GAME_OVER 回到 LOBBY 时清空旧局 view/feed/gameOver；game_over 第二次更新评语', () => {
    let s: ClientGameState = {
      ...initialClientState, entered: true, status: 'GAME_OVER' as const, roomCode: '123456',
      view: fakeView(1), gameOver: { reveal: [], diaries: [], usage: { promptTokens: 1, completionTokens: 1, calls: 1, fallbacks: 0 }, comment: '占位' },
    };
    s = reduceServerMessage(s, { type: 'game_over', ...s.gameOver!, comment: '正式判词' });
    expect(s.gameOver?.comment).toBe('正式判词');

    s = reduceServerMessage(s, {
      type: 'room_state', roomCode: '123456', status: 'LOBBY', boardSize: 9, autoHostByAI: true, deadFullView: false,
      isHost: true, members: [{ key: '1', heroId: 1, nickname: '呼保义', name: '宋江' }],
    });
    expect(s.status).toBe('LOBBY');
    expect(s.view).toBeNull();
    expect(s.gameOver).toBeNull();
    expect(s.members).toHaveLength(1);
  });

  it('applyLocalReset 清空本地房间状态保留 connected；feed 限制最大长度防止内存膨胀', () => {
    let s = reduceServerMessage({ ...initialClientState, connected: true, entered: true, roomCode: '123' }, { type: 'events', events: [{ type: 'CHAT', seat: 1, text: 'hi' }] });
    expect(s.feed).toHaveLength(1);
    s = applyLocalReset(s);
    expect(s.entered).toBe(false);
    expect(s.connected).toBe(true);
    expect(s.roomCode).toBe('');
    // 灌入 700 条公聊验证截断到上限 400
    const many = Array.from({ length: 700 }, (_, i) => ({ type: 'CHAT' as const, seat: 1, text: 'm' + i }));
    const big = reduceServerMessage(s, { type: 'events', events: many });
    expect(big.feed.length).toBe(400);
  });
});
