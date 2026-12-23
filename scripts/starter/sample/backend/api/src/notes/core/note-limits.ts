import { UnprocessableProblems } from '../../base/core/errors.js';
import { lengthOf } from './note.js';

/** The notes' limits, from the settings (`CCMS_NOTES_MAX_LENGTH`, `notes.settings.ts`). */
export abstract class NoteLimits {
  /** The longest body, in characters. */
  abstract readonly maxLength: number;
}

/** Refuses a body longer than the limit: 422 `note-too-long`, pointing at the body. */
export function checkBodyLength(body: string, limits: NoteLimits): void {
  if (lengthOf(body) <= limits.maxLength) return;
  const detail = `A note's body holds at most ${limits.maxLength} characters.`;
  throw new UnprocessableProblems('note-too-long', detail, [
    {
      detail,
      pointer: '/data/attributes/body',
      meta: { max: limits.maxLength },
    },
  ]);
}
