import type { Deck } from './deck.js';
import type { PresentationCommand, PresentationState } from './ipc.js';

/**
 * Messages between the desktop app's phone remote (src/main/phoneRemote.ts)
 * and the phone page (src/renderer/remote).
 */
export type DesktopToPhone =
  | { kind: 'deck'; deck: Deck }
  | { kind: 'theme'; css: string }
  | { kind: 'state'; state: PresentationState }
  /** The presentation closed; the phone stops reconnecting. */
  | { kind: 'ended' };

export type PhoneToDesktop = { kind: 'command'; command: PresentationCommand };

/**
 * The clicks a phone may send. A phone moves the show and blanks the screen;
 * it never ends the presentation or moves windows between displays.
 */
export function isPhoneRemoteCommand(value: unknown): value is PresentationCommand {
  if (!value || typeof value !== 'object') return false;
  const command = value as { type?: unknown; slide?: unknown; change?: unknown };
  switch (command.type) {
    case 'next':
    case 'prev':
    case 'toggleBlank':
      return true;
    case 'goTo':
      return typeof command.slide === 'number' && Number.isInteger(command.slide) && command.slide >= 0;
    case 'videoRate':
      return command.change === 'faster' || command.change === 'slower' || command.change === 'normal';
    default:
      return false;
  }
}
