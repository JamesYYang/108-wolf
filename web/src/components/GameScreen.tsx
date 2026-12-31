import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type UIEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { getHeroById, computeSpeechHintTurnKey, deriveSpeechHintDisplay, isHumanSpeechHintTurn, shouldAcceptHintTab } from '@wolf/shared';
import type { LatchedSpeechHint, PlayerAction, PlayerView, SpeechHintTone } from '@wolf/shared';
import type { ClientGameState } from '../state/store';
import { ROLE_LABELS, PHASE_LABELS, roleHint, phaseHint, heroLabel } from '../labels';
import { HeroAvatar } from './HeroAvatar';
import { GameOverModal } from './GameOverModal';

export interface GameScreenProps {
  state: ClientGameState;
  onAction: (action: PlayerAction) => void;
  onChat: (text: string) => void;
  onAskJudge: (question: string) => void;
  onRequestSpeechHint: (reqId: string, tone: SpeechHintTone | null) => void;
  onRestart: () => void;
  onLeave: () => void;
}

function useCountdown(deadlineTs: number | null, view: PlayerView | null): { seconds: number; pct: number } {
  const [st, setSt] = useState({ remainAtReceipt: 0, receivedAtLocal: Date.now(), totalMs: 1 });
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    const now = Date.now();
    if (deadlineTs === null) {
      setSt({ remainAtReceipt: 0, receivedAtLocal: now, totalMs: 1 });
      return;
    }
    const rem = Math.max(0, deadlineTs - now);
    setSt({ remainAtReceipt: rem, receivedAtLocal: now, totalMs: Math.max(1000, rem) });
  }, [deadlineTs, view]);
  useEffect(() => {
    if (deadlineTs === null) return;
    setNowTick(Date.now());
    const id = setInterval(() => {
      setNowTick(Date.now());
    }, 500);
    return () => clearInterval(id);
  }, [deadlineTs]);
  const remainMs = Math.max(0, st.remainAtReceipt - (nowTick - st.receivedAtLocal));
  return {
    seconds: Math.ceil(remainMs / 1000),
    pct: st.totalMs > 0 ? Math.max(0, Math.min(100, Math.round((remainMs / st.totalMs) * 100))) : 0,
  };
}

export function GameScreen({ state, onAction, onChat, onAskJudge, onRequestSpeechHint, onRestart, onLeave }: GameScreenProps) {
  const view = state.view;
  const [selectedSeat, setSelectedSeat] = useState<number | null>(null);
  const [speechText, setSpeechText] = useState('');
  const [hintReq, setHintReq] = useState<{ reqId: string; turnKey: string; timedOut: boolean } | null>(null);
  const [latchedHint, setLatchedHint] = useState<LatchedSpeechHint | null>(null);
  const [ghostFullHeight, setGhostFullHeight] = useState<number | null>(null);
  const autoHintTurnRef = useRef<string | null>(null);
  const ghostRef = useRef<HTMLDivElement | null>(null);
  const [chatText, setChatText] = useState('');
  const [wolfChatText, setWolfChatText] = useState('');
  const [judgeQuestion, setJudgeQuestion] = useState('');
  const [localPending, setLocalPending] = useState(false);
  const [overDismissed, setOverDismissed] = useState(false);
  const [feedTab, setFeedTab] = useState<'all' | 'formal'>('all');
  const [feedFontSize, setFeedFontSize] = useState(16);
  const stickBottomRef = useRef(true);
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);

  const phase = view?.phase;
  const day = view?.day;
  useEffect(() => {
    setSelectedSeat(null);
    setSpeechText('');
  }, [phase, day]);

  const hintTurnActive = isHumanSpeechHintTurn(view ?? null);
  const hintTurnKey = view ? computeSpeechHintTurnKey(view) : '';
  const { displayText: activeHintText, loading: hintLoading } = deriveSpeechHintDisplay({
    turnActive: hintTurnActive,
    turnKey: hintTurnKey,
    hintReq,
    stateHint: state.speechHint,
    latchedHint,
  });

  // 仅把当前最新 reqId 的草稿 latch 住，换一条期间保留旧草稿且防迟到旧响应覆盖
  useEffect(() => {
    if (!hintTurnActive || !hintTurnKey || !state.speechHint) return;
    if (state.speechHint.turnKey !== hintTurnKey) return;
    if (!hintReq || state.speechHint.reqId !== hintReq.reqId) return;
    setLatchedHint({ reqId: state.speechHint.reqId, turnKey: state.speechHint.turnKey, text: state.speechHint.text });
  }, [hintTurnActive, hintTurnKey, hintReq, state.speechHint]);

  // 轮到本人发言时自动请求一次参考草稿（断线时重置标记，重连后补发一次）
  useEffect(() => {
    if (!state.connected) { autoHintTurnRef.current = null; return; }
    if (!hintTurnActive || !hintTurnKey) return;
    if (autoHintTurnRef.current === hintTurnKey) return;
    autoHintTurnRef.current = hintTurnKey;
    const reqId = makeHintReqId();
    setHintReq({ reqId, turnKey: hintTurnKey, timedOut: false });
    onRequestSpeechHint(reqId, null);
  }, [state.connected, hintTurnActive, hintTurnKey, onRequestSpeechHint]);

  // 15 秒无响应结束 loading（超时后可手动换一条重试）；当前请求已出草稿则取消计时
  useEffect(() => {
    if (!hintReq || hintReq.timedOut || !hintLoading) return;
    const reqId = hintReq.reqId;
    const timer = setTimeout(() => {
      setHintReq(cur => (cur && cur.reqId === reqId ? { ...cur, timedOut: true } : cur));
    }, 15000);
    return () => clearTimeout(timer);
  }, [hintReq, hintLoading]);

  // 展示真实参考草稿时让 textarea 高度撑满 ghost 全文，避免长草稿被截断
  useLayoutEffect(() => {
    if (!speechText && activeHintText && ghostRef.current) {
      setGhostFullHeight(Math.max(64, ghostRef.current.scrollHeight));
    } else {
      setGhostFullHeight(null);
    }
  }, [activeHintText, speechText, hintTurnKey]);

  function makeHintReqId(): string {
    return 'h_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  }

  function triggerSpeechHint(tone: SpeechHintTone | null) {
    if (!hintTurnActive || !hintTurnKey) return;
    const reqId = makeHintReqId();
    setHintReq({ reqId, turnKey: hintTurnKey, timedOut: false });
    onRequestSpeechHint(reqId, tone);
  }

  function handleSpeechKeyDown(e: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (!activeHintText) return;
    if (!shouldAcceptHintTab({
      key: e.key,
      shiftKey: e.shiftKey,
      isComposing: e.nativeEvent.isComposing,
      keyCode: e.keyCode,
      speechText,
      hasHint: true,
    })) return;
    e.preventDefault();
    setSpeechText(activeHintText);
  }

  useEffect(() => {
    setLocalPending(false);
  }, [view, state.errorBanner]);

  useEffect(() => {
    if (!state.gameOver) setOverDismissed(false);
  }, [state.gameOver]);

  useEffect(() => {
    if (stickBottomRef.current && listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [state.feed, state.streams, feedTab, feedFontSize]);

  function handleFeedScroll(e: UIEvent<HTMLDivElement>) {
    const el = e.currentTarget;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = dist < 90;
    stickBottomRef.current = nearBottom;
    setShowJumpToBottom(!nearBottom);
  }

  function switchFeedTab(tab: 'all' | 'formal') {
    setFeedTab(tab);
    stickBottomRef.current = true;
    setShowJumpToBottom(false);
    requestAnimationFrame(() => {
      if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
    });
  }

  function jumpToBottom() {
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
    stickBottomRef.current = true;
    setShowJumpToBottom(false);
  }

  const countdown = useCountdown(view && view.deadlineTs !== null ? view.deadlineTs : null, view);

  if (!view) {
    return (
      <div className="lobby-wrap">
        <div className="panel" style={{ textAlign: 'center' }}>
          <h2 className="panel-title" style={{ justifyContent: 'center' }}>公孙胜正在洗牌发牌……</h2>
          <p className="host-note">梁山名号与底牌正在统一洗派，马上开坛。</p>
        </div>
      </div>
    );
  }

  const labelOf = (n: number) => heroLabel(n, view.seats);
  const mySeatObj = view.seats.find(s => s.seat === view.seatId);
  const myHero = mySeatObj ? getHeroById(mySeatObj.heroId) : getHeroById(1);
  const wolfMateSet = new Set(view.me.wolfMates || []);
  const isMeWolfAlive = view.me.role === 'wolf' && view.me.alive;

  const isTargetablePhase =
    view.phase === 'NIGHT_WOLF' || view.phase === 'NIGHT_SEER' || view.phase === 'NIGHT_WITCH' ||
    view.phase === 'HUNTER_SHOOT' || view.phase === 'VOTING';

  function isValidTarget(seatNo: number): boolean {
    const s = view!.seats.find(x => x.seat === seatNo);
    if (!s) return false;
    switch (view!.phase) {
      case 'NIGHT_WOLF':
        return isMeWolfAlive && s.alive && seatNo !== view!.seatId && !wolfMateSet.has(seatNo);
      case 'NIGHT_SEER':
        return view!.me.role === 'seer' && view!.me.alive && s.alive && seatNo !== view!.seatId;
      case 'NIGHT_WITCH':
        return view!.me.role === 'witch' && view!.me.alive && s.alive && seatNo !== view!.seatId;
      case 'HUNTER_SHOOT':
        return Boolean(view!.me.canShoot) && s.alive;
      case 'VOTING':
        if (!view!.me.alive || view!.me.myVoteSubmitted) return false;
        if (view!.pkCandidates.length > 0 && view!.pkCandidates.includes(view!.seatId)) return false;
        if (view!.pkCandidates.length > 0) return view!.pkCandidates.includes(seatNo) && seatNo !== view!.seatId;
        return s.alive && seatNo !== view!.seatId;
      default:
        return false;
    }
  }

  function sendChatNow() {
    const t = chatText.trim();
    if (!t) return;
    onChat(t);
    setChatText('');
  }

  function sendWolfChat() {
    const t = wolfChatText.trim();
    if (!t) return;
    onAction({ type: 'wolf_chat', text: t });
    setWolfChatText('');
  }

  function sendFormalAction(action: PlayerAction) {
    if (localPending) return;
    setLocalPending(true);
    onAction(action);
  }

  function submitSpeech() {
    if (localPending) return;
    const t = speechText.trim();
    if (!t) return;
    sendFormalAction({ type: 'speech_submit', text: t });
    setSpeechText('');
    setHintReq(null);
  }

  const myWolfVote = view.me.wolfVotes ? view.me.wolfVotes[view.seatId] : undefined;
  const judgeTextToShow = state.judgeLive ? state.judgeLive.text : (state.lastJudgeText || '贫道今日开坛，恭候一百单八将入席。');
  const hasTimer = view.deadlineTs !== null && view.phase !== 'GAME_OVER';

  return (
    <div className="game-layout">
      <div className="game-main">
        <div className="judge-banner">
          <HeroAvatar heroId={4} name="公孙胜" size={68} speaking={Boolean(state.judgeLive)} />
          <div className="judge-info">
            <div className="judge-top">
              <span className="judge-title">入云龙 · 公孙胜（法官）</span>
              <span className="phase-tag">{PHASE_LABELS[view.phase]} · 第 {view.day} 天</span>
            </div>
            <div className={'judge-text' + (state.judgeLive ? ' typing-caret' : '')}>{judgeTextToShow}</div>
            {hasTimer && (
              <div className="timer-wrap">
                <div className="timer-bar-track"><div className="timer-bar-fill" style={{ width: countdown.pct + '%' }} /></div>
                <div className="timer-label">本阶段剩余约 {countdown.seconds} 秒</div>
              </div>
            )}
          </div>
        </div>

        {state.gameOver && overDismissed && (
          <div className="panel" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
            <strong style={{ color: '#e8c87e' }}>对局已结束（{state.gameOver.reveal.length} 个席位真身已可查看）</strong>
            <div className="action-row">
              <button className="btn btn-gold btn-sm" onClick={() => setOverDismissed(false)}>重新打开真身揭晓</button>
              {state.isHost && <button className="btn btn-primary btn-sm" onClick={onRestart}>再来一局</button>}
            </div>
          </div>
        )}

        <div className="board-table">
          <div className="panel-title" style={{ fontSize: 17 }}>
            <span>聚义厅座位</span>
            <span className="seat-sub">{phaseHint(view)}</span>
          </div>
          <div className="seats-grid">
            {view.seats.map(s => {
              const pkActive = view.pkCandidates.length > 0 && view.pkCandidates.includes(s.seat) &&
                (view.phase === 'PK_SPEECH' || view.phase === 'VOTING');
              let badge: string | undefined;
              let badgeTone: 'wolf' | 'vote' | 'host' | undefined;
              if (isMeWolfAlive && wolfMateSet.has(s.seat)) {
                badge = '狼队友';
                badgeTone = 'wolf';
              } else if (selectedSeat === s.seat && isTargetablePhase) {
                badge = '已选';
                badgeTone = 'vote';
              }
              const cls = [
                'seat-card',
                !s.alive ? 'dead' : '',
                s.isSpeaking ? 'speaking' : '',
                selectedSeat === s.seat ? 'selected' : '',
                s.seat === view.seatId ? 'is-me' : '',
              ].filter(Boolean).join(' ');
              return (
                <div
                  key={s.seat}
                  className={cls}
                  onClick={() => {
                    if (isValidTarget(s.seat)) setSelectedSeat(prev => (prev === s.seat ? null : s.seat));
                  }}
                >
                  <HeroAvatar heroId={s.heroId} name={s.name} size={84} dead={!s.alive} speaking={s.isSpeaking} badge={badge} badgeTone={badgeTone} />
                  <div className="seat-name">{s.seat}号 · {s.nickname}{s.name}{s.seat === view.seatId ? '（你）' : ''}</div>
                  <div className="seat-sub">{!s.alive ? '已出局' : pkActive ? 'PK 候选' : '在座'}</div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="action-panel">
          <div className="identity-card">
            <div className="seat-sub">我的梁山化身 · {myHero.star}</div>
            <div className="my-hero-line id-hero-name" style={{ fontFamily: 'var(--font-kai)', fontSize: 18, marginTop: 2 }}>
              {myHero.nickname} · {myHero.name}
            </div>
            <div className={'role-name-big' + (view.me.role === 'wolf' ? ' role-wolf' : '')}>
              底牌：{ROLE_LABELS[view.me.role]}
            </div>
            <div className="seat-sub" style={{ lineHeight: 1.6 }}>{roleHint(view.me.role)}</div>
            <div className="skill-list">
              {view.me.role === 'witch' && (
                <div>解药：{view.me.antidote ? '在手' : '已用'} ｜ 毒药：{view.me.poison ? '在手' : '已用'}</div>
              )}
              {view.me.role === 'seer' && (
                <div>
                  <div className="id-hero-name" style={{ marginBottom: 2 }}>验人记录：</div>
                  {(view.me.seerResults || []).length === 0 ? '尚未查验' : (view.me.seerResults || []).map((r, i) => (
                    <div key={i} className={r.isWolf ? 'id-danger-text' : 'id-good-text'}>
                      {labelOf(r.seat)} → {r.isWolf ? '狼人（查杀）' : '好人（金水）'}
                    </div>
                  ))}
                </div>
              )}
              {view.me.role === 'wolf' && (
                <div className="id-wolf-accent">狼队友座位：{(view.me.wolfMates || []).join('、') || '无'} 号</div>
              )}
              {view.me.role === 'hunter' && <div>猎人：被刀或放逐可开枪，被毒不可开枪</div>}
              {!view.me.alive && <div className="id-muted-dead" style={{ marginTop: 6 }}>你已出局 · 灵魂观战中（不可发言投票）</div>}
            </div>
            <div style={{ marginTop: 12 }}>
              <button className="btn btn-ghost btn-sm" onClick={onLeave}>退出聚义厅回首页</button>
            </div>
          </div>

          <div className="action-controls">
            <div className="action-hint">{phaseHint(view)}</div>
            {state.errorBanner && <div className="action-error-text" style={{ fontSize: 13 }}>{state.errorBanner}</div>}

            {view.phase === 'NIGHT_WOLF' && isMeWolfAlive && (
              <>
                <div className="wolf-chat-box">
                  <div className="id-danger-text" style={{ fontSize: 12, marginBottom: 6, fontWeight: 700 }}>狼队密语（仅存活狼可见）</div>
                  <div className="wolf-chat-list">
                    {(view.me.wolfChat || []).length === 0 ? '（还没有狼开口，先商量一下今晚战术）' : (view.me.wolfChat || []).map((c, i) => (
                      <div key={i}>{labelOf(c.seat)}：{c.text}</div>
                    ))}
                  </div>
                  <div className="input-row">
                    <input
                      className="text-input"
                      maxLength={200}
                      placeholder="跟狼队友商量刀谁……"
                      value={wolfChatText}
                      onChange={e => setWolfChatText(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Enter') sendWolfChat(); }}
                    />
                    <button className="btn btn-danger btn-sm" onClick={sendWolfChat} disabled={!wolfChatText.trim()}>发密语</button>
                  </div>
                </div>
                <div className="action-row">
                  <span className="seat-sub">当前我的刀票：{myWolfVote !== undefined ? myWolfVote + ' 号' : '未投'}</span>
                  <button
                    className="btn btn-danger"
                    disabled={selectedSeat === null || !isValidTarget(selectedSeat)}
                    onClick={() => { if (selectedSeat !== null) onAction({ type: 'wolf_kill', targetSeat: selectedSeat }); }}
                  >
                    夜刀 {selectedSeat !== null ? selectedSeat + ' 号' : '（先点座位选人）'}
                  </button>
                </div>
                <div className="seat-sub">所有存活狼都投完即进入下一环节；其他人投完前你可以改刀票。</div>
              </>
            )}

            {view.phase === 'NIGHT_SEER' && view.me.role === 'seer' && view.me.alive && (
              <div className="action-row">
                <button
                  className="btn btn-gold"
                  disabled={selectedSeat === null || !isValidTarget(selectedSeat)}
                  onClick={() => { if (selectedSeat !== null) onAction({ type: 'seer_check', targetSeat: selectedSeat }); }}
                >
                  查验 {selectedSeat !== null ? selectedSeat + ' 号' : '（先点座位选人）'}
                </button>
              </div>
            )}

            {view.phase === 'NIGHT_WITCH' && view.me.role === 'witch' && view.me.alive && (
              <>
                <div className="action-hint">
                  {typeof view.me.tonightKnifeSeat === 'number'
                    ? '今夜刀口：' + labelOf(view.me.tonightKnifeSeat)
                    : view.me.antidote ? '今夜暂无刀口（或无人被刀）' : '解药已用完，夜晚不再显示刀口'}
                </div>
                <div className="action-row">
                  {typeof view.me.tonightKnifeSeat === 'number' && view.me.tonightKnifeSeat !== view.seatId && (
                    <button
                      className="btn btn-gold"
                      disabled={localPending}
                      onClick={() => sendFormalAction({ type: 'witch_action', useAntidote: true, poisonTarget: null })}
                    >
                      用解药救 {view.me.tonightKnifeSeat} 号
                    </button>
                  )}
                  {view.me.poison && (
                    <button
                      className="btn btn-danger"
                      disabled={selectedSeat === null || !isValidTarget(selectedSeat) || localPending}
                      onClick={() => { if (selectedSeat !== null) sendFormalAction({ type: 'witch_action', useAntidote: false, poisonTarget: selectedSeat }); }}
                    >
                      毒杀 {selectedSeat !== null ? selectedSeat + ' 号' : '（点座位选人）'}
                    </button>
                  )}
                  <button
                    className="btn"
                    disabled={localPending}
                    onClick={() => sendFormalAction({ type: 'witch_action', useAntidote: false, poisonTarget: null })}
                  >
                    今夜不用药
                  </button>
                </div>
                <div className="seat-sub">提交任一选择后本夜立即结算天亮；全程不可自救，解药与毒药同夜只能选一样。</div>
              </>
            )}

            {view.phase === 'HUNTER_SHOOT' && view.me.canShoot && (
              <div className="action-row">
                <button
                  className="btn btn-danger"
                  disabled={selectedSeat === null || !isValidTarget(selectedSeat)}
                  onClick={() => { if (selectedSeat !== null) onAction({ type: 'hunter_shoot', targetSeat: selectedSeat }); }}
                >
                  开枪带走 {selectedSeat !== null ? selectedSeat + ' 号' : '（点座位选人）'}
                </button>
                <button className="btn" onClick={() => onAction({ type: 'hunter_shoot', targetSeat: null })}>放弃开枪</button>
              </div>
            )}

            {(view.phase === 'LAST_WORDS' || view.phase === 'DAY_SPEECH' || view.phase === 'PK_SPEECH') && (
              <>
                {view.currentSpeakerSeat === view.seatId && (
                  <>
                    <div className="speech-input-wrap">
                      {!speechText && (activeHintText || hintLoading) && (
                        <div className="speech-ghost" aria-hidden="true" ref={ghostRef}>{activeHintText || 'AI 参考起草中…'}</div>
                      )}
                      <textarea
                        className="textarea-input"
                        style={ghostFullHeight ? { height: ghostFullHeight + 'px', minHeight: ghostFullHeight + 'px' } : undefined}
                        maxLength={500}
                        placeholder={
                          (!speechText && (activeHintText || hintLoading)) ? '' :
                          view.phase === 'LAST_WORDS' ? '写下你的遗言……' :
                          view.phase === 'PK_SPEECH' ? '上台 PK，说服大家别投你……' : '发表你的正式观点（可跳身份、报验人、盘逻辑）……'
                        }
                        value={speechText}
                        onChange={e => setSpeechText(e.target.value)}
                        onKeyDown={handleSpeechKeyDown}
                        onScroll={e => {
                          if (ghostRef.current) ghostRef.current.scrollTop = e.currentTarget.scrollTop;
                        }}
                      />
                    </div>
                    {(activeHintText || hintReq?.turnKey === hintTurnKey) && (
                      <div className="speech-hint-bar">
                        {hintLoading && (activeHintText ? <span className="seat-sub">正在换一条…</span> : <span className="seat-sub">AI 参考起草中…</span>)}
                        {activeHintText && !speechText && !hintLoading && <span className="seat-sub">按 Tab 填入参考</span>}
                        {!hintLoading && activeHintText && speechText && (
                          <button type="button" className="btn btn-sm" onClick={() => setSpeechText(activeHintText)}>用 AI 参考替换输入框</button>
                        )}
                        <button type="button" className="btn btn-sm" disabled={hintLoading} onClick={() => triggerSpeechHint(null)}>换一条</button>
                        {(view.me.role === 'wolf'
                          ? ([['hantiao', '悍跳'], ['biaoshui', '表水']] as [SpeechHintTone, string][])
                          : ([['strong', '强硬找狼'], ['lowkey', '低调观察']] as [SpeechHintTone, string][])
                        ).map(([tone, label]) => (
                          <button key={tone} type="button" className="btn btn-sm" disabled={hintLoading} onClick={() => triggerSpeechHint(tone)}>{label}</button>
                        ))}
                      </div>
                    )}
                    <div className="action-row">
                      <button className="btn btn-primary" disabled={!speechText.trim() || localPending} onClick={submitSpeech}>
                        {view.phase === 'LAST_WORDS' ? '发表遗言' : view.phase === 'PK_SPEECH' ? '发表 PK 陈述' : '发表正式发言'}
                      </button>
                      <span className="seat-sub">{speechText.trim().length} / 500 字</span>
                    </div>
                  </>
                )}
                {view.me.alive && (
                  <div className="input-row">
                    <input
                      className="text-input"
                      maxLength={300}
                      placeholder="公聊插一句话（所有人可见）……"
                      value={chatText}
                      onChange={e => setChatText(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Enter') sendChatNow(); }}
                    />
                    <button className="btn btn-sm" onClick={sendChatNow} disabled={!chatText.trim()}>插话</button>
                  </div>
                )}
              </>
            )}

            {view.phase === 'FREE_TALK' && view.me.alive && (
              <div className="input-row">
                <input
                  className="text-input"
                  maxLength={300}
                  placeholder="自由公聊讨论……"
                  value={chatText}
                  onChange={e => setChatText(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') sendChatNow(); }}
                />
                <button className="btn btn-gold" onClick={sendChatNow} disabled={!chatText.trim()}>发言</button>
              </div>
            )}

            {view.phase === 'VOTING' && view.me.alive && (
              <div className="action-row">
                {view.pkCandidates.includes(view.seatId) ? (
                  <span className="action-hint">你是 PK 候选者，本轮静候其他好汉投票。</span>
                ) : view.me.myVoteSubmitted ? (
                  <span className="action-hint">你已投出选票，静候所有人投完后统一亮票……</span>
                ) : (
                  <>
                    <button
                      className="btn btn-primary"
                      disabled={selectedSeat === null || !isValidTarget(selectedSeat) || localPending}
                      onClick={() => { if (selectedSeat !== null) sendFormalAction({ type: 'vote', targetSeat: selectedSeat }); }}
                    >
                      投给 {selectedSeat !== null ? selectedSeat + ' 号' : '（点座位选人）'}
                    </button>
                    <button
                      className="btn"
                      disabled={localPending}
                      onClick={() => sendFormalAction({ type: 'vote', targetSeat: null })}
                    >
                      弃票
                    </button>
                  </>
                )}
              </div>
            )}

            {view.me.alive && view.phase !== 'GAME_OVER' && (
              <div className="input-row" style={{ marginTop: 6 }}>
                <input
                  className="text-input"
                  maxLength={200}
                  placeholder="不懂规则？问公孙胜（如：女巫能自救吗）"
                  value={judgeQuestion}
                  onChange={e => setJudgeQuestion(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && judgeQuestion.trim()) {
                      onAskJudge(judgeQuestion.trim());
                      setJudgeQuestion('');
                    }
                  }}
                />
                <button
                  className="btn btn-sm btn-ghost"
                  disabled={!judgeQuestion.trim()}
                  onClick={() => { onAskJudge(judgeQuestion.trim()); setJudgeQuestion(''); }}
                >
                  问公孙胜
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="chat-panel">
        <div className="chat-header">
          <span className="chat-header-title">聚义厅议事记录</span>
          <div className="chat-header-tools">
            <button
              type="button"
              className={'feed-tab-btn' + (feedTab === 'all' ? ' active' : '')}
              onClick={() => switchFeedTab('all')}
            >全部记录</button>
            <button
              type="button"
              className={'feed-tab-btn' + (feedTab === 'formal' ? ' active' : '')}
              onClick={() => switchFeedTab('formal')}
            >正式发言/复盘</button>
            <button
              type="button"
              className="feed-font-btn"
              aria-label="缩小议事文字"
              disabled={feedFontSize <= 14}
              onClick={() => setFeedFontSize(s => Math.max(14, s - 1))}
            >A-</button>
            <button
              type="button"
              className="feed-font-btn"
              aria-label="放大议事文字"
              disabled={feedFontSize >= 22}
              onClick={() => setFeedFontSize(s => Math.min(22, s + 1))}
            >A+</button>
          </div>
        </div>
        <div
          className="feed-list"
          ref={listRef}
          onScroll={handleFeedScroll}
          style={{ '--feed-font-size': feedFontSize + 'px' } as CSSProperties}
        >
          {(feedTab === 'formal'
            ? state.feed.filter(f => f.type === 'speech' || f.type === 'system' || f.type === 'judge')
            : state.feed
          ).map(f => {
            if (f.type === 'judge') return <div key={f.id} className="feed-item judge">公孙胜：{f.text}</div>;
            if (f.type === 'speech') {
              const tag = f.kind === 'last_words' ? '遗言' : f.kind === 'pk' ? 'PK' : '发言';
              return <div key={f.id} className="feed-item speech"><span className="feed-who">{labelOf(f.seat)}（{tag}）</span>{f.text}</div>;
            }
            if (f.type === 'chat') return <div key={f.id} className="feed-item chat"><span className="feed-who">{labelOf(f.seat)}</span>{f.text}</div>;
            if (f.type === 'qa') {
              return (
                <div key={f.id} className="feed-item qa">
                  <div><span className="feed-who">{labelOf(f.questionSeat)} 问</span>{f.question}</div>
                  <div style={{ marginTop: 4 }}><span className="feed-who">公孙胜</span>{f.answer}</div>
                </div>
              );
            }
            return <div key={f.id} className={'feed-item system' + (f.tone === 'normal' ? '' : ' ' + f.tone)}>{f.text}</div>;
          })}
        </div>
        {state.streams.length > 0 && (
          <div className="live-stream-box">
            {state.streams.map(s => (
              <div key={s.streamId} className="stream-typing typing-caret">
                {s.seat !== null ? labelOf(s.seat) : '公孙胜'}：{s.text}
              </div>
            ))}
          </div>
        )}
        {showJumpToBottom && (
          <button type="button" className="jump-bottom-btn" onClick={jumpToBottom}>↓ 有新消息，回到底部</button>
        )}
      </div>

      {state.gameOver && !overDismissed && (
        <GameOverModal
          data={state.gameOver}
          isHost={state.isHost}
          onRestart={onRestart}
          onClose={() => setOverDismissed(true)}
        />
      )}
    </div>
  );
}
