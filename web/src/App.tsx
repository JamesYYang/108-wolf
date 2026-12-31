import { useEffect, useState } from 'react';
import { useWolfSocket } from './hooks/useWolfSocket';
import { HomeScreen } from './components/HomeScreen';
import { LobbyScreen } from './components/LobbyScreen';
import { GameScreen } from './components/GameScreen';
import { RulesModal } from './components/RulesModal';

export function App() {
  const { state, send, createRoom, joinRoom, leaveToHome, clearError } = useWolfSocket();
  const [rulesOpen, setRulesOpen] = useState(false);
  const [initialRoomCode] = useState<string>(() => {
    const raw = new URLSearchParams(window.location.search).get('room') || '';
    return raw.replace(/\D/g, '').slice(0, 6);
  });

  const inGame = state.entered && state.status !== 'LOBBY';
  const phase = state.view?.phase;
  const themeMode: 'lobby' | 'night' | 'day' = !inGame
    ? 'lobby'
    : !phase || phase === 'NIGHT_WOLF' || phase === 'NIGHT_SEER' || phase === 'NIGHT_WITCH'
      ? 'night'
      : 'day';

  useEffect(() => {
    document.body.classList.toggle('in-game', inGame);
    return () => {
      document.body.classList.remove('in-game');
    };
  }, [inGame]);

  useEffect(() => {
    const url = new URL(window.location.href);
    if (state.entered && state.roomCode) url.searchParams.set('room', state.roomCode);
    else if (initialRoomCode) url.searchParams.set('room', initialRoomCode);
    else url.searchParams.delete('room');
    window.history.replaceState(null, '', url.pathname + url.search + url.hash);
  }, [state.entered, state.roomCode, initialRoomCode]);

  return (
    <div className={'app-shell' + (inGame ? ' in-game' : '') + (themeMode === 'night' ? ' theme-night' : themeMode === 'day' ? ' theme-day' : '')}>
      <header className="topbar">
        <div className="brand">梁山狼人杀 · 聚义厅</div>
        <div className="topbar-right">
          <button className="btn btn-sm rules-entry-btn" onClick={() => setRulesOpen(true)}>规则说明</button>
          {inGame && themeMode === 'night' && <span className="daynight-badge night-badge">夜 · 月黑风高</span>}
          {inGame && themeMode === 'day' && <span className="daynight-badge day-badge">昼 · 天光已亮</span>}
          {state.entered && state.roomCode && <span>房号 {state.roomCode}</span>}
          <span className={'conn-pill ' + (state.connected ? 'online' : 'offline')}>
            {state.connected ? '已连接' : '连接断开，重连中…'}
          </span>
        </div>
      </header>

      {state.errorBanner && (
        <div className="error-banner">
          <span>{state.errorBanner}</span>
          <button className="btn btn-sm btn-ghost" onClick={clearError}>知道了</button>
        </div>
      )}

      {!state.entered ? (
        <HomeScreen
          connected={state.connected}
          errorBanner={null}
          initialRoomCode={initialRoomCode}
          onCreate={createRoom}
          onJoin={joinRoom}
          onClearError={clearError}
        />
      ) : state.status === 'LOBBY' ? (
        <LobbyScreen
          state={state}
          onSetOptions={opts => send({ type: 'lobby_set_options', ...opts })}
          onStart={() => send({ type: 'start_game' })}
          onLeave={leaveToHome}
        />
      ) : (
        <GameScreen
          state={state}
          onAction={action => send({ type: 'action', action })}
          onChat={text => send({ type: 'chat', text })}
          onAskJudge={question => send({ type: 'ask_judge', question })}
          onRequestSpeechHint={(reqId, tone) => send({ type: 'request_speech_hint', reqId, tone })}
          onRestart={() => send({ type: 'restart_to_lobby' })}
          onLeave={leaveToHome}
        />
      )}

      {rulesOpen && <RulesModal onClose={() => setRulesOpen(false)} />}
    </div>
  );
}
