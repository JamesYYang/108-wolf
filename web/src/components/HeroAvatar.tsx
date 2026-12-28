import { useState } from 'react';
import { getHeroById } from '@wolf/shared';

export interface HeroAvatarProps {
  heroId: number;
  name: string;
  size?: number;
  dead?: boolean;
  speaking?: boolean;
  badge?: string;
  badgeTone?: 'wolf' | 'vote' | 'host';
}

export function HeroAvatar({ heroId, name, size = 64, dead = false, speaking = false, badge, badgeTone }: HeroAvatarProps) {
  const [failed, setFailed] = useState(false);
  const src = getHeroById(heroId).avatar;
  const cls = [
    'hero-avatar-wrap',
    speaking ? 'speaking' : '',
    dead ? 'dead' : '',
  ].filter(Boolean).join(' ');

  return (
    <div className={cls} style={{ width: size, height: size }}>
      {failed ? (
        <div className="hero-seal" style={{ fontSize: Math.round(size * 0.42) }}>{name.slice(0, 1)}</div>
      ) : (
        <img
          src={src}
          alt={name}
          width={size}
          height={size}
          draggable={false}
          onError={() => setFailed(true)}
        />
      )}
      {dead && <div className="dead-stamp">殁</div>}
      {badge && <div className={'seat-badge badge-' + (badgeTone || 'vote')}>{badge}</div>}
    </div>
  );
}
