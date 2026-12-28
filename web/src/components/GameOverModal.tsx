import { getHeroById, type GameOverSummaryData, type Role } from '@wolf/shared';
import { ROLE_LABELS } from '../labels';
import { HeroAvatar } from './HeroAvatar';

export interface GameOverModalProps {
  data: GameOverSummaryData;
  isHost: boolean;
  onRestart: () => void;
  onClose: () => void;
}

export function GameOverModal({ data, isHost, onRestart, onClose }: GameOverModalProps) {
  return (
    <div className="game-over-overlay">
      <div className="game-over-modal">
        <h2 className="go-title">{data.reveal.length > 0 ? '聚义厅终局 · 真身揭晓' : '终局揭晓'}</h2>
        <div className="go-sub">面具卸下，诸位幕后究竟是人是 AI？</div>

        <div className="go-comment">
          <strong>公孙胜判词：</strong>{data.comment}
        </div>

        <h3 className="panel-title">一百单八席 · 真身名录</h3>
        <div className="reveal-grid">
          {data.reveal.map(r => {
            const hero = getHeroById(r.heroId); const roleName: Record<Role, string> = ROLE_LABELS;
            return (
              <div key={r.seat} className="reveal-card">
                <HeroAvatar heroId={r.heroId} name={hero.name} size={68} dead={false} />
                <div className="seat-name">{r.seat} 号 · {hero.nickname}{hero.name}</div>
                <div className="seat-sub">底牌：{roleName[r.role]}</div>
                <div className={'stamp-tag ' + (r.isHuman ? 'stamp-human' : 'stamp-ai')}>
                  {r.isHuman ? '真人玩家' : 'AI 好汉'}
                </div>
              </div>
            );
          })}
        </div>

        {data.diaries.length > 0 && (
          <div className="diary-section">
            <h3 className="panel-title">AI 内心戏小本本（它们当时在想什么）</h3>
            <div className="diary-box">
              {data.diaries.map((d, idx) => (
                <details key={d.seat} open={idx === 0} style={{ marginBottom: 8 }}>
                  <summary style={{ cursor: 'pointer', color: '#e8c87e', fontWeight: 700 }}>
                    {d.seat} 号 · {d.heroName}（{d.entries.length} 条私密想法）
                  </summary>
                  <div style={{ paddingTop: 8 }}>
                    {d.entries.map((en, i) => (
                      <div key={i} className="diary-item">
                        <span className="diary-meta">第{en.day}天 · {en.kind}</span>
                        {en.thought}
                      </div>
                    ))}
                  </div>
                </details>
              ))}
            </div>
          </div>
        )}

        <div className="usage-line">
          本局 LLM 调用 {data.usage.calls} 次 ｜ Tokens 入 {data.usage.promptTokens} / 出 {data.usage.completionTokens} ｜ 兜底触发 {data.usage.fallbacks} 次
        </div>

        <div style={{ display: 'flex', justifyContent: 'center', gap: 12, flexWrap: 'wrap' }}>
          <button className="btn" onClick={onClose}>返回桌面复盘</button>
          {isHost && (
            <button className="btn btn-primary" onClick={onRestart}>再来一局 · 回大厅重开</button>
          )}
        </div>
      </div>
    </div>
  );
}
