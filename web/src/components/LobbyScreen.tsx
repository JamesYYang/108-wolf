import { useEffect, useRef, useState } from 'react';
import type { ClientGameState } from '../state/store';
import { HeroAvatar } from './HeroAvatar';

export interface LobbyScreenProps {
  state: ClientGameState;
  onSetOptions: (opts: { boardSize?: 6 | 9; autoHostByAI?: boolean }) => void;
  onStart: () => void;
  onLeave: () => void;
}

export function LobbyScreen({ state, onSetOptions, onStart, onLeave }: LobbyScreenProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    };
  }, []);

  const copyRoomCode = () => {
    navigator.clipboard?.writeText(state.roomCode);
    setCopied(true);
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      setCopied(false);
      timerRef.current = null;
    }, 3000);
  };

  const copyInviteLink = () => {
    navigator.clipboard?.writeText(location.origin + '/?room=' + state.roomCode);
  };

  const emptyCount = Math.max(0, state.boardSize - state.members.length);

  return (
    <div className="lobby-wrap">
      <div className="lobby-grid">
        <div className="panel">
          <h2 className="panel-title">
            <span>梁山席位墙</span>
            <span style={{ fontSize: 14, fontFamily: 'var(--font-body)', color: 'var(--ink-dim)' }}>
              已就位 {state.members.length} / {state.boardSize} 人
            </span>
          </h2>
          <div className="room-code-box" style={{ marginBottom: 18 }}>
            <div style={{ fontSize: 13, color: 'var(--ink-dim)' }}>聚义厅房号</div>
            <div className="room-code-big">{state.roomCode}</div>
            <div style={{ display: 'flex', gap: 10, marginBottom: 14 }}>
              <button type="button" className="btn btn-sm" onClick={copyRoomCode}>
                {copied ? '已复制' : '复制房号'}
              </button>
              <button type="button" className="btn btn-sm" onClick={copyInviteLink}>
                复制邀请链接
              </button>
            </div>
          </div>
          <div className="member-wall">
            {state.members.map((m) => (
              <div className="member-tile" key={m.key}>
                <HeroAvatar heroId={m.heroId} name={m.name} size={64} />
                <div className="mt-nick">{m.nickname}</div>
                <div className="mt-name">{m.key}席 · {m.name}</div>
              </div>
            ))}
            {Array.from({ length: emptyCount }, (_, i) => (
              <div className="member-tile empty-seat" key={'empty-' + i}>
                <div className="hero-seal" style={{ width: 64, height: 64, fontSize: 26 }}>虚</div>
                <div className="mt-name">虚席待补</div>
                <div className="mt-nick">开局若未坐满将补位</div>
              </div>
            ))}
          </div>
        </div>

        <div className="panel">
          <h2 className="panel-title">设置面板</h2>
          <div className="option-row">
            <span>板子人数</span>
            <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ marginRight: 4 }}>{state.boardSize} 人局</span>
              <button
                type="button"
                className={'btn btn-sm' + (state.boardSize === 6 ? ' btn-gold' : '')}
                disabled={!state.isHost}
                onClick={() => onSetOptions({ boardSize: 6 })}
              >
                6 人
              </button>
              <button
                type="button"
                className={'btn btn-sm' + (state.boardSize === 9 ? ' btn-gold' : '')}
                disabled={!state.isHost}
                onClick={() => onSetOptions({ boardSize: 9 })}
              >
                9 人
              </button>
            </span>
          </div>
          <label className="option-row" style={{ cursor: state.isHost ? 'pointer' : 'default' }}>
            <span>掉线 AI 托管</span>
            <input
              type="checkbox"
              checked={state.autoHostByAI}
              disabled={!state.isHost}
              onChange={() => onSetOptions({ autoHostByAI: !state.autoHostByAI })}
            />
          </label>
          <div className="host-note">
            <div>
              {state.boardSize === 9
                ? '当前角色：3 狼 + 预言家/女巫/猎人 + 3 民，屠边局。'
                : '当前角色：2 狼 + 预言家/女巫 + 2 民。'}
            </div>
            <div>开局瞬间全员重新洗座位、名号与底牌，连线先后不影响座次。</div>
          </div>
          {state.isHost ? (
            <button
              type="button"
              className="btn btn-primary"
              style={{ width: '100%' }}
              disabled={state.members.length === 0}
              onClick={onStart}
            >
              开坛作法 · 入席开局
            </button>
          ) : (
            <div className="host-note" style={{ textAlign: 'center', border: '1px dashed var(--gold-dim)', borderRadius: 8, padding: 12 }}>
              静候房主开坛。你可以先把房号发给好友一起来玩。
            </div>
          )}
          <div style={{ marginTop: 16, textAlign: 'center' }}>
            <button type="button" className="btn btn-ghost btn-sm" onClick={onLeave}>
              离开聚义厅
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
