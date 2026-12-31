import type { PlayerView } from './types';

export function isSpeechHintPhase(phase: PlayerView['phase']): boolean {
  return phase === 'DAY_SPEECH' || phase === 'PK_SPEECH' || phase === 'LAST_WORDS';
}

export function computeSpeechHintTurnKey(
  view: Pick<PlayerView, 'phase' | 'day' | 'deadlineTs' | 'currentSpeakerSeat'>,
): string {
  return view.phase + ':' + view.day + ':' + view.deadlineTs + ':' + view.currentSpeakerSeat;
}

export function isHumanSpeechHintTurn(view: PlayerView | null): boolean {
  return Boolean(
    view &&
    isSpeechHintPhase(view.phase) &&
    view.currentSpeakerSeat !== null &&
    view.currentSpeakerSeat === view.seatId,
  );
}

export function shouldAcceptHintTab(args: {
  key: string;
  shiftKey: boolean;
  isComposing: boolean;
  keyCode?: number;
  speechText: string;
  hasHint: boolean;
}): boolean {
  if (args.key !== 'Tab' || args.shiftKey) return false;
  if (args.isComposing || args.keyCode === 229) return false;
  return args.speechText === '' && args.hasHint;
}
