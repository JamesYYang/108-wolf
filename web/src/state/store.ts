import { computeSpeechHintTurnKey, isHumanSpeechHintTurn } from '@wolf/shared';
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
  speechHint: { reqId: string; turnKey: string; text: string } | null;
  gameOver: GameOverSummaryData | null;
  errorBanner: string | null;
  syncedEventCount: number;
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
  speechHint: null,
  gameOver: null,
  errorBanner: null,
  syncedEventCount: 0,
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

function eventsToFeed(events: PublicEvent[]): {
  items: FeedItem[];
  speechSeats: Set<number>;
  chatEvents: { seat: number; text: string }[];
} {
  const items: FeedItem[] = [];
  const speechSeats = new Set<number>();
  const chatEvents: { seat: number; text: string }[] = [];
  for (const e of events) {
    if (e.type === 'SPEECH') {
      items.push({ id: nextId(), type: 'speech', seat: e.seat, kind: e.kind, text: e.text });
      speechSeats.add(e.seat);
    } else if (e.type === 'CHAT') {
      items.push({ id: nextId(), type: 'chat', seat: e.seat, text: e.text });
      chatEvents.push({ seat: e.seat, text: e.text });
    } else if (e.type === 'JUDGE_QA') {
      items.push({ id: nextId(), type: 'qa', questionSeat: e.questionSeat, question: e.question, answer: e.answer });
    } else {
      const line = systemLineFor(e);
      if (line) items.push({ id: nextId(), type: 'system', text: line.text, tone: line.tone });
    }
  }
  return { items, speechSeats, chatEvents };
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
        speechHint: backToLobby ? null : state.speechHint,
        feed: backToLobby ? [] : state.feed,
        streams: backToLobby ? [] : state.streams,
        judgeLive: backToLobby ? null : state.judgeLive,
        lastJudgeText: backToLobby ? '' : state.lastJudgeText,
        gameOver: backToLobby ? null : state.gameOver,
        syncedEventCount: msg.status === 'LOBBY' ? 0 : state.syncedEventCount,
      };
    }
    case 'view': {
      const all = msg.view.publicEvents;
      let start = state.syncedEventCount;
      if (start > all.length) start = 0;
      const { items: missedItems, speechSeats: missedSpeechSeats } = eventsToFeed(all.slice(start));
      const speaker = msg.view.currentSpeakerSeat;
      const keepSpeakerStream =
        (msg.view.phase === 'DAY_SPEECH' || msg.view.phase === 'LAST_WORDS' || msg.view.phase === 'PK_SPEECH') &&
        speaker !== null;
      const streams = state.streams.filter(s =>
        keepSpeakerStream &&
        s.kind === 'speech' &&
        s.seat === speaker &&
        !(s.seat !== null && missedSpeechSeats.has(s.seat))
      );
      const speechHint = state.speechHint && state.speechHint.turnKey === computeSpeechHintTurnKey(msg.view) && isHumanSpeechHintTurn(msg.view) ? state.speechHint : null;
      return {
        ...state,
        view: msg.view,
        speechHint,
        status: msg.view.phase === 'GAME_OVER' ? 'GAME_OVER' : 'PLAYING',
        feed: pushFeed(state.feed, missedItems),
        streams,
        syncedEventCount: all.length,
      };
    }
    case 'events': {
      const { items: feedAdd, speechSeats, chatEvents } = eventsToFeed(msg.events);
      const streams = state.streams.filter(s => {
        if (s.kind === 'speech' && s.seat !== null && speechSeats.has(s.seat)) return false;
        if (s.kind === 'chat' && s.seat !== null && chatEvents.some(c => c.seat === s.seat && textsMatch(s.text, c.text))) return false;
        return true;
      });
      return {
        ...state,
        feed: pushFeed(state.feed, feedAdd),
        streams,
        syncedEventCount: state.syncedEventCount + msg.events.length,
      };
    }
    case 'stream': {
      if (msg.kind === 'judge') {
        if (msg.done) {
          if (!state.judgeLive || state.judgeLive.streamId !== msg.streamId) return state;
          const finalText = state.judgeLive.text + msg.text;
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
        if (msg.done) return state;
        return { ...state, streams: [...state.streams, { streamId: msg.streamId, kind, seat: msg.seat, text: msg.text, done: msg.done }] };
      }
      const next = state.streams.slice();
      const old = next[idx];
      next[idx] = { ...old, text: msg.done ? old.text : old.text + msg.text, done: msg.done };
      return { ...state, streams: next };
    }
    case 'speech_hint': {
      if (!state.view || !isHumanSpeechHintTurn(state.view)) return state;
      if (!msg.text.trim()) return state;
      return {
        ...state,
        speechHint: { reqId: msg.reqId, turnKey: computeSpeechHintTurnKey(state.view), text: msg.text },
      };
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
