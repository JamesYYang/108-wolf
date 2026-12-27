export type Role = 'wolf' | 'seer' | 'witch' | 'hunter' | 'villager';
export type Faction = 'wolf' | 'good';

export type Phase =
  | 'NIGHT_WOLF'
  | 'NIGHT_SEER'
  | 'NIGHT_WITCH'
  | 'DAY_SPEECH'
  | 'FREE_TALK'
  | 'VOTING'
  | 'PK_SPEECH'
  | 'LAST_WORDS'
  | 'HUNTER_SHOOT'
  | 'GAME_OVER';

export interface TimerConfig {
  nightMs: number;
  speechMs: number;
  voteMs: number;
  freeTalkMs: number;
}

export interface HeroMeta {
  id: number;
  star: string;
  nickname: string;
  name: string;
  avatar: string;
}

export type PublicEvent =
  | { type: 'NIGHT_FALL'; day: number }
  | { type: 'DAY_BREAK'; day: number; deadSeats: number[] }
  | { type: 'HUNTER_SHOT'; hunterSeat: number; targetSeat: number | null }
  | { type: 'SPEECH'; seat: number; kind: 'last_words' | 'speech' | 'pk'; text: string }
  | { type: 'CHAT'; seat: number; text: string }
  | { type: 'JUDGE_QA'; questionSeat: number; question: string; answer: string }
  | { type: 'VOTE_RESULT'; day: number; votes: { voterSeat: number; targetSeat: number | null }[] }
  | { type: 'PK_START'; candidates: number[] }
  | { type: 'PEACE_DAY'; day: number }
  | { type: 'EXILE'; seat: number }
  | { type: 'GAME_OVER'; winner: Faction; reason: string; reveal: RevealSeat[] };

export interface RevealSeat {
  seat: number;
  heroId: number;
  role: Role;
  isHuman: boolean;
}

export type PlayerAction =
  | { type: 'wolf_chat'; text: string }
  | { type: 'wolf_kill'; targetSeat: number }
  | { type: 'seer_check'; targetSeat: number }
  | { type: 'witch_action'; useAntidote: boolean; poisonTarget: number | null }
  | { type: 'hunter_shoot'; targetSeat: number | null }
  | { type: 'speech_submit'; text: string }
  | { type: 'vote'; targetSeat: number | null };

export type SubmitResult =
  | { ok: true; events: PublicEvent[] }
  | { ok: false; error: string };

export interface PublicSeat {
  seat: number;
  heroId: number;
  star: string;
  nickname: string;
  name: string;
  avatar: string;
  alive: boolean;
  isSpeaking: boolean;
}

export interface PlayerView {
  seatId: number;
  day: number;
  phase: Phase;
  deadlineTs: number | null;
  winner: Faction | null;
  seats: PublicSeat[];
  currentSpeakerSeat: number | null;
  pkCandidates: number[];
  publicEvents: PublicEvent[];
  me: {
    role: Role;
    alive: boolean;
    antidote?: boolean;
    poison?: boolean;
    tonightKnifeSeat?: number | null;
    seerResults?: { seat: number; isWolf: boolean }[];
    wolfMates?: number[];
    wolfChat?: { seat: number; text: string }[];
    wolfVotes?: Record<number, number>;
    myVoteSubmitted?: boolean;
    canShoot?: boolean;
  };
}
