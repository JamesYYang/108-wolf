import { useEffect, useState } from 'react';
import { HeroAvatar } from './HeroAvatar';

export interface HomeScreenProps {
  connected: boolean;
  initialRoomCode: string;
  errorBanner: string | null;
  onCreate: (boardSize: 6 | 9) => void;
  onJoin: (roomCode: string) => void;
  onClearError: () => void;
}

export function HomeScreen(props: HomeScreenProps) {
  const [boardSize, setBoardSize] = useState<6 | 9>(9);
  const [joinCode, setJoinCode] = useState(props.initialRoomCode);

  useEffect(() => {
    setJoinCode(props.initialRoomCode.replace(/\D/g, '').slice(0, 6));
  }, [props.initialRoomCode]);

  return (
    <div className="home-wrap">
      <div className="home-card">
        {props.errorBanner && (
          <div className="error-banner">
            <span>{props.errorBanner}</span>
            <button className="btn btn-sm btn-ghost" onClick={props.onClearError}>知道了</button>
          </div>
        )}
        <div className="home-emblem">
          <HeroAvatar heroId={4} name="公孙胜" size={84} />
        </div>
        <h1 className="home-title">梁山狼人杀</h1>
        <p className="home-subtitle">聚义厅上，谁是人杰，谁是狼影？</p>
        <div className="home-verse">
          入此厅者，皆领一百单八将名号。真人坐席？AI 补位？不揭面，只听言——待到曲终人散，方见真身。
        </div>
        {!props.connected && (
          <div style={{ fontSize: 12, color: 'var(--ink-dim)', marginBottom: 10 }}>
            正在连接聚义厅服务器……
          </div>
        )}
        <div className="board-picker">
          <button
            type="button"
            className={'board-choice' + (boardSize === 9 ? ' active' : '')}
            onClick={() => setBoardSize(9)}
          >
            <strong>9 人标准局</strong>
            <span>3狼 · 预女猎 · 3民</span>
          </button>
          <button
            type="button"
            className={'board-choice' + (boardSize === 6 ? ' active' : '')}
            onClick={() => setBoardSize(6)}
          >
            <strong>6 人精简局</strong>
            <span>2狼 · 预女 · 2民</span>
          </button>
        </div>
        <div className="home-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={!props.connected}
            onClick={() => props.onCreate(boardSize)}
          >
            创建聚义厅 · 开局选号
          </button>
          <div className="divider">或凭房号入席</div>
          <div className="input-row">
            <input
              className="text-input"
              maxLength={6}
              placeholder="输入 6 位聚义厅房号"
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            />
            <button
              type="button"
              className="btn btn-gold"
              disabled={!props.connected || joinCode.trim().length !== 6}
              onClick={() => props.onJoin(joinCode.trim())}
            >
              入席
            </button>
          </div>
        </div>
        <div className="home-tip">
          无需取昵称：所有人随机领取水浒名号与头像，不标真人或 AI。可邀请朋友输入房号或打开带 ?room=房号 的链接加入；人数不足由 AI 补满。
        </div>
      </div>
    </div>
  );
}
