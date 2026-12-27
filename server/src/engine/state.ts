import type { Faction, Phase, PublicEvent, Role } from '@wolf/shared';

export interface InternalSeat {
  seat: number;
  playerId: string;
  isHuman: boolean;
  heroId: number;
  role: Role;
  alive: boolean;
  antidote: boolean;
  poison: boolean;
}

export interface DeathCauseInfo {
  seat: number;
  poisoned: boolean;
}

export interface GodState {
  boardSize: 6 | 9;
  day: number;
  phase: Phase;
  deadlineTs: number | null;
  winner: Faction | null;
  winReason: string;
  seats: InternalSeat[];
  publicEvents: PublicEvent[];
  wolfVotes: Record<number, number>;
  wolfChat: { seat: number; day: number; text: string }[];
  nightKnifeSeat: number | null;
  nightAntidoteUsed: boolean;
  nightPoisonSeat: number | null;
  nightChecked: boolean;
  nightWitchDone: boolean;
  seerResults: { seat: number; isWolf: boolean }[];
  speechQueue: number[];
  currentSpeakerSeat: number | null;
  votes: Record<number, number | null>;
  pkMode: boolean;
  pkCandidates: number[];
  pendingHunterSeat: number | null;
  hunterShotUsed: boolean;
  resolutionDead: DeathCauseInfo[];
  afterDeathTarget: 'DAY_SPEECH' | 'NEXT_NIGHT' | null;
}
