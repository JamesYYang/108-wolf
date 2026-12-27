import type { PlayerView, RoomStatus, LobbyMemberView, GameOverSummaryData, ServerMessage, PublicEvent } from '@wolf/shared';

export type FeedItem =
  | { id: string; type: 'judge'; text: string }
  | { id: string; type: 'speech'; seat: number; kind: 'last_words' | 'speech' | 'pk'; text: string }
  | { id: string; type: 'chat'; seat: number; text: string }
  | { id: string; type: 'qa'; questionSeat: number; question: string; answer: string }
  | { id: string; type: 'system'; text: string; tone: 'normal' | 'danger' | 'gold' };

export interface ActiveSpeechStream {
  streamId: string;
  kind: 'speech' | 'chat';
  seat: number | null;
  text: string;
  done: boolean;
}

export interface ClientGameState {
  connected: boolean;
  entered: boolean;
  roomCode: string;
  playerToken: string;
  isHost: boolean;
  status: RoomStatus;
  boardSize: 6 | 9;
  autoHostByAI: boolean;
  deadFullView: boolean;
  members: LobbyMemberView[];
  view: PlayerView | null;
  feed: FeedItem[];
  streams: ActiveSpeechStream[];
  judgeLive: { streamId: string; text: string } | null;
  lastJudgeText: string;
  gameOver: GameOverSummaryData | null;
  errorBanner: string | null;
}

export const initialClientState: ClientGameState = {
  connected: false,
  entered: false,
  roomCode: '',
  playerToken: '',
  isHost: false,
  status: 'LOBBY',
  boardSize: 9,
  autoHostByAI: true,
  deadFullView: false,
  members: [],
  view: null,
  feed: [],
  streams: [],
  judgeLive: null,
  lastJudgeText: '',
  gameOver: null,
  errorBanner: null,
};

const FEED_LIMIT = 400;
let feedSeq = 0;
const nextId = () => 'f_' + (++feedSeq);

function pushFeed(feed: FeedItem[], items: FeedItem[]): FeedItem[] {
  const out = [...feed, ...items];
  return out.length > FEED_LIMIT ? out.slice(out.length - FEED_LIMIT) : out;
}

function textsMatch(streamText: string, eventText: string): boolean {
  if (!streamText) return false;
  return streamText === eventText || streamText.startsWith(eventText) || eventText.startsWith(streamText);
}

function systemLineFor(e: PublicEvent): { text: string; tone: 'normal' | 'danger' | 'gold' } | null {
  switch (e.type) {
    case 'NIGHT_FALL': return { text: '—— 第 ' + e.day + ' 夜降临 ——', tone: 'normal' };
    case 'DAY_BREAK': return e.deadSeats.length
      ? { text: '天亮了，昨夜 ' + e.deadSeats.join('、') + ' 号出局。', tone: 'danger' }
      : { text: '天亮了，昨夜平安无事（平安夜）。', tone: 'normal' };
    case 'HUNTER_SHOT': return e.targetSeat === null
      ? { text: e.hunterSeat + ' 号猎人放弃开枪。', tone: 'normal' }
      : { text: e.hunterSeat + ' 号猎人开枪带走了 ' + e.targetSeat + ' 号！', tone: 'danger' };
    case 'VOTE_RESULT': return { text: '票型公布：' + e.votes.map(v => v.voterSeat + '号→' + (v.targetSeat === null ? '弃票' : v.targetSeat + '号')).join('，'), tone: 'normal' };
    case 'PK_START': return { text: '最高票平票！' + e.candidates.join('、') + ' 号进入 PK 发言。', tone: 'gold' };
    case 'PEACE_DAY': return { text: '今日平票未决/全弃票，平安日无人被放逐。', tone: 'normal' };
    case 'EXILE': return { text: e.seat + ' 号被公议放逐出局。', tone: 'danger' };
    case 'GAME_OVER': return { text: (e.winner === 'wolf' ? '狼人阵营' : '好人阵营') + '获胜：' + e.reason, tone: 'gold' };
    default: return null;
  }
}

export function applyLocalReset(state: ClientGameState): ClientGameState {
  return {
    ...initialClientState,
    connected: state.connected,
  };
}

export function reduceServerMessage(state: ClientGameState, msg: ServerMessage, _now = Date.now()): ClientGameState {
  switch (msg.type) {
    case 'joined': {
      return {
        ...state,
        entered: true,
        roomCode: msg.roomCode,
        playerToken: msg.playerToken,
        isHost: msg.isHost,
        errorBanner: null,
      };
    }
    case 'room_state': {
      const backToLobby = msg.status === 'LOBBY' && state.status !== 'LOBBY';
      return {
        ...state,
        roomCode: msg.roomCode,
        isHost: msg.isHost,
        status: msg.status,
        boardSize: msg.boardSize,
        autoHostByAI: msg.autoHostByAI,
        deadFullView: msg.deadFullView,
        members: msg.members,
        view: backToLobby ? null : state.view,
        feed: backToLobby ? [] : state.feed,
        streams: backToLobby ? [] : state.streams,
        judgeLive: backToLobby ? null : state.judgeLive,
        lastJudgeText: backToLobby ? '' : state.lastJudgeText,
        gameOver: backToLobby ? null : state.gameOver,
      };
    }
    case 'view': {
      return { ...state, view: msg.view, status: msg.view.phase === 'GAME_OVER' ? 'GAME_OVER' : 'PLAYING' };
    }
    case 'events': {
      const feedAdd: FeedItem[] = [];
      let streams = state.streams;
      for (const e of msg.events) {
        if (e.type === 'SPEECH') {
          feedAdd.push({ id: nextId(), type: 'speech', seat: e.seat, kind: e.kind, text: e.text });
          streams = streams.filter(s => !(s.kind === 'speech' && s.seat === e.seat && textsMatch(s.text, e.text)));
        } else if (e.type === 'CHAT') {
          feedAdd.push({ id: nextId(), type: 'chat', seat: e.seat, text: e.text });
          streams = streams.filter(s => !(s.kind === 'chat' && s.seat === e.seat && textsMatch(s.text, e.text)));
        } else if (e.type === 'JUDGE_QA') {
          feedAdd.push({ id: nextId(), type: 'qa', questionSeat: e.questionSeat, question: e.question, answer: e.answer });
        } else {
          const line = systemLineFor(e);
          if (line) feedAdd.push({ id: nextId(), type: 'system', text: line.text, tone: line.tone });
        }
      }
      return { ...state, feed: pushFeed(state.feed, feedAdd), streams };
    }
    case 'stream': {
      if (msg.kind === 'judge') {
        if (msg.done) {
          const finalText = ((state.judgeLive && state.judgeLive.streamId === msg.streamId) ? state.judgeLive.text : '') + msg.text;
          const clean = finalText.trim();
          const base = clean || state.lastJudgeText;
          return {
            ...state,
            judgeLive: null,
            lastJudgeText: base || state.lastJudgeText,
            feed: clean ? pushFeed(state.feed, [{ id: nextId(), type: 'judge', text: clean }]) : state.feed,
          };
        }
        const prev = state.judgeLive && state.judgeLive.streamId === msg.streamId ? state.judgeLive.text : '';
        return { ...state, judgeLive: { streamId: msg.streamId, text: prev + msg.text } };
      }
      const kind: 'speech' | 'chat' = msg.kind === 'chat' ? 'chat' : 'speech';
      const idx = state.streams.findIndex(s => s.streamId === msg.streamId);
      if (idx === -1) {
        return { ...state, streams: [...state.streams, { streamId: msg.streamId, kind, seat: msg.seat, text: msg.text, done: msg.done }] };
      }
      const next = state.streams.slice();
      const old = next[idx];
      next[idx] = { ...old, text: msg.done ? old.text : old.text + msg.text, done: msg.done };
      return { ...state, streams: next };
    }
    case 'game_over': {
      const data: GameOverSummaryData = {
        reveal: msg.reveal, diaries: msg.diaries, usage: msg.usage, comment: msg.comment,
      };
      const isFirst = !state.gameOver;
      return {
        ...state,
        gameOver: data,
        status: 'GAME_OVER',
        feed: isFirst ? pushFeed(state.feed, [{ id: nextId(), type: 'system', text: '对局结束，真身揭晓！', tone: 'gold' }]) : state.feed,
      };
    }
    case 'error': {
      if (msg.message.startsWith('重连失败')) {
        return { ...applyLocalReset(state), errorBanner: msg.message + '，请重新创建或加入房间。' };
      }
      return { ...state, errorBanner: msg.message };
    }
    default:
      return state;
  }
}
