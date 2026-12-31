import { z } from 'zod';
import type { PlayerAction, PublicEvent, PlayerView, RevealSeat } from './types';

export type RoomStatus = 'LOBBY' | 'PLAYING' | 'GAME_OVER';

export interface LobbyMemberView {
  key: string;
  heroId: number;
  nickname: string;
  name: string;
}

export type SpeechHintTone = 'hantiao' | 'biaoshui' | 'strong' | 'lowkey';
export const speechHintToneSchema = z.enum(['hantiao', 'biaoshui', 'strong', 'lowkey']);

export type ClientMessage =
  | { type: 'create_room'; boardSize: 6 | 9 }
  | { type: 'join_room'; roomCode: string }
  | { type: 'reconnect'; roomCode: string; playerToken: string }
  | { type: 'lobby_set_options'; boardSize?: 6 | 9; autoHostByAI?: boolean; deadFullView?: boolean }
  | { type: 'start_game' }
  | { type: 'restart_to_lobby' }
  | { type: 'action'; action: PlayerAction }
  | { type: 'chat'; text: string }
  | { type: 'ask_judge'; question: string }
  | { type: 'request_speech_hint'; reqId: string; tone: SpeechHintTone | null };

export interface StreamPayload {
  streamId: string;
  kind: 'judge' | 'speech' | 'chat';
  seat: number | null;
  text: string;
  done: boolean;
}

export interface DiaryEntry {
  day: number;
  kind: string;
  thought: string;
}

export interface GameOverSummaryData {
  reveal: RevealSeat[];
  diaries: { seat: number; heroName: string; entries: DiaryEntry[] }[];
  usage: { promptTokens: number; completionTokens: number; calls: number; fallbacks: number };
  comment: string;
}

export type ServerMessage =
  | { type: 'joined'; roomCode: string; playerToken: string; isHost: boolean; seatId: number | null }
  | {
      type: 'room_state';
      roomCode: string;
      status: RoomStatus;
      boardSize: 6 | 9;
      autoHostByAI: boolean;
      deadFullView: boolean;
      isHost: boolean;
      members: LobbyMemberView[];
    }
  | { type: 'view'; view: PlayerView }
  | { type: 'events'; events: PublicEvent[] }
  | ({ type: 'stream' } & StreamPayload)
  | ({ type: 'game_over' } & GameOverSummaryData)
  | { type: 'error'; message: string }
  | { type: 'speech_hint'; reqId: string; text: string };

const playerActionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('wolf_chat'), text: z.string().min(1).max(200) }),
  z.object({ type: z.literal('wolf_kill'), targetSeat: z.number().int().positive() }),
  z.object({ type: z.literal('seer_check'), targetSeat: z.number().int().positive() }),
  z.object({ type: z.literal('witch_action'), useAntidote: z.boolean(), poisonTarget: z.number().int().positive().nullable() }),
  z.object({ type: z.literal('hunter_shoot'), targetSeat: z.number().int().positive().nullable() }),
  z.object({ type: z.literal('speech_submit'), text: z.string().min(1).max(500) }),
  z.object({ type: z.literal('vote'), targetSeat: z.number().int().positive().nullable() }),
]);

export const clientMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('create_room'), boardSize: z.union([z.literal(6), z.literal(9)]) }),
  z.object({ type: z.literal('join_room'), roomCode: z.string().regex(/^\d{4,6}$/) }),
  z.object({ type: z.literal('reconnect'), roomCode: z.string().regex(/^\d{4,6}$/), playerToken: z.string().min(8).max(128) }),
  z.object({
    type: z.literal('lobby_set_options'),
    boardSize: z.union([z.literal(6), z.literal(9)]).optional(),
    autoHostByAI: z.boolean().optional(),
    deadFullView: z.boolean().optional(),
  }),
  z.object({ type: z.literal('start_game') }),
  z.object({ type: z.literal('restart_to_lobby') }),
  z.object({ type: z.literal('action'), action: playerActionSchema }),
  z.object({ type: z.literal('chat'), text: z.string().min(1).max(300) }),
  z.object({ type: z.literal('ask_judge'), question: z.string().min(1).max(200) }),
  z.object({ type: z.literal('request_speech_hint'), reqId: z.string().min(1).max(64), tone: speechHintToneSchema.nullable() }),
]);
