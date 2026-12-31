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

export interface LatchedSpeechHint { reqId: string; turnKey: string; text: string; }

export function deriveSpeechHintDisplay(args: {
  turnActive: boolean;
  turnKey: string;
  hintReq: { reqId: string; turnKey: string; timedOut: boolean } | null;
  stateHint: { reqId: string; turnKey: string; text: string } | null;
  latchedHint: LatchedSpeechHint | null;
}): { matchingCurrentText: string; displayText: string; loading: boolean } {
  const { turnActive, turnKey, hintReq, stateHint, latchedHint } = args;
  const matchingCurrentText =
    turnActive &&
    hintReq &&
    stateHint &&
    stateHint.turnKey === turnKey &&
    hintReq.turnKey === turnKey &&
    stateHint.reqId === hintReq.reqId
      ? stateHint.text
      : '';
  const displayText =
    matchingCurrentText ||
    (turnActive && latchedHint && latchedHint.turnKey === turnKey ? latchedHint.text : '');
  const currentDraftLatched = Boolean(
    turnActive && hintReq && latchedHint && latchedHint.turnKey === turnKey && latchedHint.reqId === hintReq.reqId,
  );
  const loading = Boolean(
    hintReq && hintReq.turnKey === turnKey && !hintReq.timedOut && !matchingCurrentText && !currentDraftLatched,
  );
  return { matchingCurrentText, displayText, loading };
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
