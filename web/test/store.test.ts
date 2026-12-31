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

  it('未知 streamId 的 done 帧不复活空气泡', () => {
    const s: ClientGameState = { ...initialClientState, entered: true };
    const next = reduceServerMessage(s, { type: 'stream', streamId: 'gone', kind: 'speech', seat: 2, text: '', done: true });
    expect(next).toBe(s);
    expect(next.streams).toEqual([]);
  });

  it('旧 streamId 的法官 done 帧不会清除当前更新的 judgeLive 或写入 feed', () => {
    let s: ClientGameState = { ...initialClientState, entered: true };
    s = reduceServerMessage(s, { type: 'stream', streamId: 'j-new', kind: 'judge', seat: null, text: '新一局旁白', done: false });
    const before = s;
    const next = reduceServerMessage(s, { type: 'stream', streamId: 'j-old', kind: 'judge', seat: null, text: '旧旁白', done: true });
    expect(next).toBe(before);
    expect(next.judgeLive).toEqual({ streamId: 'j-new', text: '新一局旁白' });
    expect(next.feed.some(f => f.type === 'judge' && f.text.includes('旧旁白'))).toBe(false);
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
it('断线恢复：events 推进 syncedEventCount，view 按 publicEvents 追补漏掉的历史且不重复，重复 view 不重复入 feed', () => {
    let s: ClientGameState = { ...initialClientState, entered: true, status: 'PLAYING' };
    const first3 = [
      { type: 'CHAT' as const, seat: 1, text: '开局先聊第一句' },
      { type: 'SPEECH' as const, seat: 2, kind: 'speech' as const, text: '二号正式发言甲' },
      { type: 'CHAT' as const, seat: 3, text: '跟一句公聊' },
    ];
    s = reduceServerMessage(s, { type: 'events', events: first3 });
    expect(s.syncedEventCount).toBe(3);
    expect(s.feed).toHaveLength(3);

    const all6 = [
      ...first3,
      { type: 'CHAT' as const, seat: 4, text: '断线期间漏掉的公聊A' },
      { type: 'SPEECH' as const, seat: 5, kind: 'speech' as const, text: '断线期间漏掉的发言B' },
      { type: 'DAY_BREAK' as const, day: 2, deadSeats: [] as number[] },
    ];
    const v = { ...fakeView(3), publicEvents: all6 };
    s = reduceServerMessage(s, { type: 'view', view: v });
    expect(s.syncedEventCount).toBe(6);
    expect(s.feed).toHaveLength(6);

    for (const text of ['开局先聊第一句', '二号正式发言甲', '跟一句公聊', '断线期间漏掉的公聊A', '断线期间漏掉的发言B']) {
      expect(s.feed.filter(f => 'text' in f && f.text === text)).toHaveLength(1);
    }
    expect(s.feed.filter(f => f.type === 'system' && f.text.includes('平安夜'))).toHaveLength(1);

    // 重复收到相同 publicEvents 的 view：不新增任何条目
    s = reduceServerMessage(s, { type: 'view', view: { ...v } });
    expect(s.feed).toHaveLength(6);
    expect(s.syncedEventCount).toBe(6);
  });

  it('view 追补时按当前发言阶段清理过期 stream，保留当前发言人未落定的打字气泡；新日志变短时游标重置', () => {
    let s: ClientGameState = { ...initialClientState, entered: true, status: 'PLAYING' };
    // 座位 2 留下半截流，当前发言人是 4 号，view 里已含 2 号 SPEECH
    s = reduceServerMessage(s, { type: 'stream', streamId: 's2', kind: 'speech', seat: 2, text: '2号没发完的半截', done: false });
    s = reduceServerMessage(s, { type: 'stream', streamId: 's4', kind: 'speech', seat: 4, text: '4号正在说', done: false });
    const viewOtherSpeaker = {
      ...fakeView(3),
      phase: 'DAY_SPEECH' as const,
      currentSpeakerSeat: 4,
      publicEvents: [{ type: 'SPEECH' as const, seat: 2, kind: 'speech' as const, text: '2号完整发言' }],
    };
    s = reduceServerMessage(s, { type: 'view', view: viewOtherSpeaker });
    expect(s.streams.map(x => x.streamId)).toEqual(['s4']);
    expect(s.feed.filter(f => f.type === 'speech' && f.seat === 2 && f.text === '2号完整发言')).toHaveLength(1);

    // 当前发言人仍是 2 且 publicEvents 尚无该座位 SPEECH：座位 2 的 stream 保留
    let s2state: ClientGameState = { ...initialClientState, entered: true, status: 'PLAYING' };
    s2state = reduceServerMessage(s2state, { type: 'stream', streamId: 's2-live', kind: 'speech', seat: 2, text: '2号正在输入', done: false });
    s2state = reduceServerMessage(s2state, {
      type: 'view',
      view: { ...fakeView(2), phase: 'DAY_SPEECH', currentSpeakerSeat: 2, publicEvents: [] },
    });
    expect(s2state.streams.map(x => x.streamId)).toEqual(['s2-live']);

    // 非发言阶段（如 VOTING）：所有 speech 残留清空
    s2state = reduceServerMessage(s2state, {
      type: 'view',
      view: { ...fakeView(2), phase: 'VOTING', currentSpeakerSeat: null, publicEvents: [] },
    });
    expect(s2state.streams).toEqual([]);

    // 新日志变短（换局）时游标重置追补
    let s3: ClientGameState = { ...initialClientState, entered: true, syncedEventCount: 10, status: 'PLAYING' };
    s3 = reduceServerMessage(s3, {
      type: 'view',
      view: { ...fakeView(1), publicEvents: [{ type: 'CHAT', seat: 1, text: '新局第一句' }] },
    });
    expect(s3.syncedEventCount).toBe(1);
    expect(s3.feed.some(f => 'text' in f && f.text === '新局第一句')).toBe(true);
  });

  it('room_state 回到 LOBBY 与 applyLocalReset 都将 syncedEventCount 归零', () => {
    let s = reduceServerMessage({ ...initialClientState, entered: true, status: 'PLAYING' }, {
      type: 'events', events: [{ type: 'CHAT', seat: 1, text: 'a' }, { type: 'CHAT', seat: 2, text: 'b' }],
    });
    expect(s.syncedEventCount).toBe(2);
    s = reduceServerMessage(s, {
      type: 'room_state', roomCode: '123456', status: 'LOBBY', boardSize: 9, autoHostByAI: true, deadFullView: false,
      isHost: true, members: [],
    });
    expect(s.syncedEventCount).toBe(0);
    expect(applyLocalReset({ ...s, syncedEventCount: 5 }).syncedEventCount).toBe(0);
  });
});

describe('speechHint reducer 处理', () => {
  it('在本人发言回合收到 speech_hint 时写入并附带当前 turnKey', () => {
    let s: ClientGameState = { ...initialClientState, view: fakeView(3) };
    s = reduceServerMessage(s, { type: 'speech_hint', reqId: 'r1', text: '参考内容' });
    expect(s.speechHint).toEqual({ reqId: 'r1', turnKey: 'DAY_SPEECH:1:1000:3', text: '参考内容' });
  });

  it('非本人发言回合收到 speech_hint 时忽略', () => {
    let s: ClientGameState = { ...initialClientState, view: fakeView(3) };
    s = reduceServerMessage(s, { type: 'view', view: { ...fakeView(3), currentSpeakerSeat: 4 } });
    s = reduceServerMessage(s, { type: 'speech_hint', reqId: 'r1', text: '迟到内容' });
    expect(s.speechHint).toBeNull();
  });

  it('view 回合变化（发言人/阶段/deadline 改变）时清空旧 speechHint', () => {
    let s: ClientGameState = { ...initialClientState, view: fakeView(3) };
    s = reduceServerMessage(s, { type: 'speech_hint', reqId: 'r1', text: '参考内容' });
    s = reduceServerMessage(s, { type: 'view', view: { ...fakeView(3), currentSpeakerSeat: 4 } });
    expect(s.speechHint).toBeNull();
  });

  it('view 同回合普通事件更新不清空 speechHint', () => {
    let s: ClientGameState = { ...initialClientState, view: fakeView(3) };
    s = reduceServerMessage(s, { type: 'speech_hint', reqId: 'r1', text: '参考内容' });
    s = reduceServerMessage(s, { type: 'view', view: { ...fakeView(3) } });
    expect(s.speechHint?.text).toBe('参考内容');
  });
});

