import { useCallback, useEffect, useRef, useState } from 'react';
import type { ClientMessage, ServerMessage } from '@wolf/shared';
import { applyLocalReset, initialClientState, reduceServerMessage, type ClientGameState } from '../state/store';

const ROOM_CODE_KEY = 'wolf_room_code';
const PLAYER_TOKEN_KEY = 'wolf_player_token';

export function getWsUrl(loc?: { protocol: string; host: string }): string {
  const l = loc ?? window.location;
  return (l.protocol === 'https:' ? 'wss://' : 'ws://') + l.host + '/ws';
}

export function shouldAutoReconnect(
  savedRoomCode: string | null,
  savedToken: string | null,
  urlRoomCode: string | null,
): boolean {
  const urlMismatch = Boolean(urlRoomCode && urlRoomCode !== savedRoomCode);
  if (urlMismatch) return false;
  return Boolean(savedRoomCode && savedRoomCode.length > 0 && savedToken && savedToken.length >= 8);
}

export function readUrlRoomCode(search: string): string | null {
  const raw = new URLSearchParams(search).get('room');
  return raw && raw.length > 0 ? raw : null;
}

export function useWolfSocket(): {
  state: ClientGameState;
  send: (msg: ClientMessage) => void;
  createRoom: (boardSize: 6 | 9) => void;
  joinRoom: (code: string) => void;
  leaveToHome: () => void;
  clearError: () => void;
} {
  const [state, setState] = useState<ClientGameState>(initialClientState);
  const wsRef = useRef<WebSocket | null>(null);
  const pendingQueueRef = useRef<ClientMessage[]>([]);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reopenTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unmountedRef = useRef(false);
  const connectRef = useRef<() => void>(() => {});

  connectRef.current = () => {
    if (unmountedRef.current) return;
    if (reconnectTimerRef.current !== null) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (reopenTimerRef.current !== null) {
      clearTimeout(reopenTimerRef.current);
      reopenTimerRef.current = null;
    }
    const prev = wsRef.current;
    if (prev) {
      wsRef.current = null;
      prev.onopen = null;
      prev.onmessage = null;
      prev.onclose = null;
      prev.onerror = null;
      try { prev.close(); } catch { /* ignore */ }
    }

    const ws = new WebSocket(getWsUrl());
    wsRef.current = ws;

    ws.onopen = () => {
      if (unmountedRef.current || wsRef.current !== ws) return;
      setState(s => ({ ...s, connected: true }));
      try {
        const roomCode = sessionStorage.getItem(ROOM_CODE_KEY);
        const playerToken = sessionStorage.getItem(PLAYER_TOKEN_KEY);
        const urlRoom = readUrlRoomCode(window.location.search);
        if (urlRoom && urlRoom !== roomCode) {
          // 用户点了其他房号的邀请链接：清掉旧房凭证，停留在首页预填新房号
          sessionStorage.removeItem(ROOM_CODE_KEY);
          sessionStorage.removeItem(PLAYER_TOKEN_KEY);
        } else if (shouldAutoReconnect(roomCode, playerToken, urlRoom)) {
          const reconnectMsg: ClientMessage = { type: 'reconnect', roomCode: roomCode!, playerToken: playerToken! };
          ws.send(JSON.stringify(reconnectMsg));
        }
      } catch { /* sessionStorage unavailable */ }
      const queued = pendingQueueRef.current.splice(0);
      for (const msg of queued) {
        ws.send(JSON.stringify(msg));
      }
    };

    ws.onmessage = (ev: MessageEvent) => {
      if (unmountedRef.current || wsRef.current !== ws) return;
      let msg: ServerMessage;
      try {
        msg = JSON.parse(String(ev.data)) as ServerMessage;
      } catch {
        return;
      }
      if (msg.type === 'joined') {
        try {
          sessionStorage.setItem(ROOM_CODE_KEY, msg.roomCode);
          sessionStorage.setItem(PLAYER_TOKEN_KEY, msg.playerToken);
        } catch { /* ignore */ }
      } else if (msg.type === 'error' && msg.message.startsWith('重连失败')) {
        try {
          sessionStorage.removeItem(ROOM_CODE_KEY);
          sessionStorage.removeItem(PLAYER_TOKEN_KEY);
        } catch { /* ignore */ }
      }
      setState(s => reduceServerMessage(s, msg));
    };

    ws.onclose = () => {
      if (unmountedRef.current || wsRef.current !== ws) return;
      wsRef.current = null;
      setState(s => ({ ...s, connected: false }));
      if (reconnectTimerRef.current !== null) clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = setTimeout(() => {
        reconnectTimerRef.current = null;
        connectRef.current();
      }, 2500);
    };

    ws.onerror = () => {
      // 不弹 alert，等待 onclose 触发自动重连
    };
  };

  useEffect(() => {
    unmountedRef.current = false;
    connectRef.current();
    return () => {
      unmountedRef.current = true;
      if (reconnectTimerRef.current !== null) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (reopenTimerRef.current !== null) {
        clearTimeout(reopenTimerRef.current);
        reopenTimerRef.current = null;
      }
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws) {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onclose = null;
        ws.onerror = null;
        try { ws.close(); } catch { /* ignore */ }
      }
    };
  }, []);

  useEffect(() => {
    if (!state.errorBanner) return;
    const timer = setTimeout(() => {
      setState(s => ({ ...s, errorBanner: null }));
    }, 4000);
    return () => clearTimeout(timer);
  }, [state.errorBanner]);

  const send = useCallback((msg: ClientMessage) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
      return;
    }
    pendingQueueRef.current.push(msg);
    if (!ws || ws.readyState === WebSocket.CLOSED) {
      connectRef.current();
    }
  }, []);

  const createRoom = useCallback((boardSize: 6 | 9) => {
    send({ type: 'create_room', boardSize });
  }, [send]);

  const joinRoom = useCallback((code: string) => {
    const trimmed = code.replace(/\D/g, '');
    send({ type: 'join_room', roomCode: trimmed });
  }, [send]);

  const leaveToHome = useCallback(() => {
    try {
      sessionStorage.removeItem(ROOM_CODE_KEY);
      sessionStorage.removeItem(PLAYER_TOKEN_KEY);
    } catch { /* ignore */ }
    pendingQueueRef.current = [];
    if (reconnectTimerRef.current !== null) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (reopenTimerRef.current !== null) {
      clearTimeout(reopenTimerRef.current);
      reopenTimerRef.current = null;
    }
    const ws = wsRef.current;
    wsRef.current = null;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
      try { ws.close(); } catch { /* ignore */ }
    }
    setState(s => applyLocalReset(s));
    reopenTimerRef.current = setTimeout(() => {
      reopenTimerRef.current = null;
      connectRef.current();
    }, 500);
  }, []);

  const clearError = useCallback(() => {
    setState(s => ({ ...s, errorBanner: null }));
  }, []);

  return { state, send, createRoom, joinRoom, leaveToHome, clearError };
}
