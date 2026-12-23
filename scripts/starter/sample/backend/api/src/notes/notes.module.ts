import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditModule } from '../audit/audit.module.js';
import type { Env } from '../config/env.js';
import { NotesController } from './api/notes.controller.js';
import { CreateNoteAction } from './core/actions/create-note.action.js';
import { DeleteNoteAction } from './core/actions/delete-note.action.js';
import { EditNoteAction } from './core/actions/edit-note.action.js';
import { GetNoteAction } from './core/actions/get-note.action.js';
import { ListNotesAction } from './core/actions/list-notes.action.js';
import { NoteEvents } from './core/note-events.js';
import { NoteLimits } from './core/note-limits.js';
import { NoteRecipientHandler } from './core/note-recipient-handler.js';
import { NoteStore } from './core/note-store.js';
import { NoteWebhookHandler } from './core/note-webhook-handler.js';
import { DrizzleNoteStore } from './repos/drizzle-note-store.js';
import { OutboxNoteEvents } from './repos/outbox-note-events.js';

/**
 * Notes: short plain-text notes in Postgres, read with `notes.read` and written, edited and
 * deleted with `notes.write`, every change in the audit log. A new note is a `note.created`
 * webhook event (`NoteWebhookHandler`); an edit or delete by someone other than the author tells
 * the author (`note.changed`, `NoteRecipientHandler`). Both handlers are found among the app's
 * providers as it starts, so the webhooks and the notifications name nothing of this component.
 */
@Module({
  // `UnitOfWork` and `Database` come from `DatabaseModule` (global).
  imports: [AuditModule],
  controllers: [NotesController],
  providers: [
    ListNotesAction,
    GetNoteAction,
    CreateNoteAction,
    EditNoteAction,
    DeleteNoteAction,
    NoteWebhookHandler,
    NoteRecipientHandler,
    { provide: NoteStore, useClass: DrizzleNoteStore },
    { provide: NoteEvents, useClass: OutboxNoteEvents },
    {
      provide: NoteLimits,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>): NoteLimits => ({
        maxLength: config.get('CCMS_NOTES_MAX_LENGTH', { infer: true }),
      }),
    },
  ],
})
export class NotesModule {}
