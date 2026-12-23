import { z } from 'zod';
import { field, wholeNumber } from '../config/fields.js';
import { defineSettings } from '../config/settings-registry.js';

/** The longest note body by default, in characters. */
export const DEFAULT_NOTES_MAX_LENGTH = 20_000;
/** The most `CCMS_NOTES_MAX_LENGTH` may be: the database holds no longer body either. */
export const NOTES_MAX_LENGTH_LIMIT = 1_000_000;

/** The notes' settings: part of `Env` (`src/settings.ts`). */
export const NotesEnv = z.object({
  /** The longest note body, in characters (1 to 1,000,000, default 20,000); a longer one is 422 `note-too-long`. */
  CCMS_NOTES_MAX_LENGTH: field(
    wholeNumber(1, NOTES_MAX_LENGTH_LIMIT).default(DEFAULT_NOTES_MAX_LENGTH),
  ),
});

/** The notes' settings (`src/settings.ts` registers them). */
export const NOTES_SETTINGS = defineSettings('notes', NotesEnv);
