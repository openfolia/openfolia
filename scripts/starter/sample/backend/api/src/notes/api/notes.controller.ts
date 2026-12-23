import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import {
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import { ApiPermission } from '../../access/api/api-permission.decorator.js';
import type { Actor } from '../../access/core/actor.js';
import { CurrentActor } from '../../base/api/current-actor.decorator.js';
import {
  Filters,
  JsonApi,
  PageParams,
  Paged,
} from '../../base/api/json-api.decorators.js';
import { ErrorDocument, toPagedDocument } from '../../base/api/json-api.js';
import { NamesPeople } from '../../base/api/people.js';
import type { PageRequest } from '../../base/core/paging.js';
import { CreateNoteAction } from '../core/actions/create-note.action.js';
import { DeleteNoteAction } from '../core/actions/delete-note.action.js';
import { EditNoteAction } from '../core/actions/edit-note.action.js';
import { GetNoteAction } from '../core/actions/get-note.action.js';
import { ListNotesAction } from '../core/actions/list-notes.action.js';
import {
  AuthorFilter,
  CreateNoteDocument,
  EditNoteDocument,
  NoteDocument,
  NotePageDocument,
  toNoteResource,
} from './note.resources.js';

type Document = z.infer<typeof NoteDocument>;

const NOTE_ID = {
  name: 'noteId',
  description:
    // Not validated by the route: the permission is checked first (403), then an ID that is no
    // UUID names no note (404), as for comments.
    'The note’s ID (a UUID). One that names no note, malformed or not, is 404.',
  schema: { type: 'string', format: 'uuid' },
} as const;

const NOT_FOUND = {
  description: '`not-found`: no note with this ID.',
  standardSchema: ErrorDocument,
};

const TOO_LONG = {
  description:
    '`note-too-long`: the body is longer than `CCMS_NOTES_MAX_LENGTH` characters (`source.pointer` at it, `meta.max` the limit).',
  standardSchema: ErrorDocument,
};

const TIMEOUT = {
  description:
    '`database-timeout`: the transaction waited too long for the note’s row, held by another write (`CCMS_DATABASE_WRITE_LOCK_TIMEOUT_MS`); nothing was written. `Retry-After` says when to try again.',
  standardSchema: ErrorDocument,
};

const NO_TEXT =
  'The audit event names the note by ID and never holds its title or text.';

/**
 * Notes (`/notes`): short plain-text notes any holder of `notes.read` reads and any holder of
 * `notes.write` writes, edits and deletes. Edits are optimistic: they name the version they were
 * made to.
 */
@ApiTags('notes')
@Controller('notes')
@JsonApi()
@NamesPeople()
export class NotesController {
  constructor(
    private readonly listNotes: ListNotesAction,
    private readonly getNote: GetNoteAction,
    private readonly createNote: CreateNoteAction,
    private readonly editNote: EditNoteAction,
    private readonly deleteNote: DeleteNoteAction,
  ) {}

  @Get()
  @Paged()
  @Filters({
    name: 'author',
    description: '`me`: only the caller’s own notes.',
  })
  @ApiOperation({
    summary: 'List the notes',
    description:
      'The notes, the most recently changed first (`updatedAt`). Needs the `notes.read` permission.',
  })
  @ApiPermission('notes.read')
  @ApiOkResponse({ standardSchema: NotePageDocument })
  async list(
    @Req() req: Request,
    @CurrentActor() actor: Actor,
    @PageParams() page: PageRequest,
    @Query('filter[author]', { schema: AuthorFilter.optional() })
    author?: 'me',
  ): Promise<z.infer<typeof NotePageDocument>> {
    const result = await this.listNotes.handle({
      actor,
      mine: author === 'me',
      page,
    });
    return toPagedDocument(req, page, result, toNoteResource);
  }

  @Get(':noteId')
  @ApiOperation({
    summary: 'Read a note',
    description: 'Needs the `notes.read` permission.',
  })
  @ApiParam(NOTE_ID)
  @ApiPermission('notes.read')
  @ApiOkResponse({ standardSchema: NoteDocument })
  @ApiNotFoundResponse(NOT_FOUND)
  async get(
    @CurrentActor() actor: Actor,
    @Param('noteId') noteId: string,
  ): Promise<Document> {
    return {
      data: toNoteResource(await this.getNote.handle({ actor, noteId })),
    };
  }

  @Post()
  @ApiOperation({
    summary: 'Write a note',
    description: `A new note by the caller, at version 1, with a \`note.create\` audit event and a \`note.created\` webhook event (its ID, title, author and time; never its body). ${NO_TEXT} Needs the \`notes.write\` permission.`,
  })
  @ApiPermission('notes.write')
  @ApiCreatedResponse({
    standardSchema: NoteDocument,
    headers: {
      Location: { description: 'The new note.', schema: { type: 'string' } },
    },
  })
  @ApiUnprocessableEntityResponse(TOO_LONG)
  async create(
    @CurrentActor() actor: Actor,
    @Body({ schema: CreateNoteDocument }) body: CreateNoteDocument,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Document> {
    const { title, body: text = '' } = body.data.attributes;
    const note = await this.createNote.handle({ actor, title, body: text });
    res.setHeader('Location', `/notes/${note.id}`);
    return { data: toNoteResource(note) };
  }

  @Patch(':noteId')
  @ApiOperation({
    summary: 'Edit a note',
    description: `Changes the title, the body or both, of any note: send the \`version\` you read in \`meta.version\`. When the note was saved since, the edit is 409 \`note-version-conflict\` and nothing changes: read it again. What is the same already changes nothing; an edit that changes nothing is no new version. Recorded with a \`note.edit\` audit event (the new version and the names of the fields changed). ${NO_TEXT} When the editor is not the note’s author, the author is notified (\`note.changed\`). Needs the \`notes.write\` permission.`,
  })
  @ApiParam(NOTE_ID)
  @ApiPermission('notes.write')
  @ApiOkResponse({ standardSchema: NoteDocument })
  @ApiNotFoundResponse(NOT_FOUND)
  @ApiConflictResponse({
    description:
      '`note-version-conflict`: the note is at another version than `meta.version` (`meta.version`: the current one); read it again. `id-mismatch`: `data.id` is not the path’s.',
    standardSchema: ErrorDocument,
  })
  @ApiUnprocessableEntityResponse(TOO_LONG)
  @ApiServiceUnavailableResponse(TIMEOUT)
  async edit(
    @CurrentActor() actor: Actor,
    @Param('noteId') noteId: string,
    @Body({ schema: EditNoteDocument }) body: EditNoteDocument,
  ): Promise<Document> {
    const { title, body: text } = body.data.attributes;
    const note = await this.editNote.handle({
      actor,
      noteId,
      resourceId: body.data.id,
      version: body.meta.version,
      change: {
        ...(title !== undefined && { title }),
        ...(text !== undefined && { body: text }),
      },
    });
    return { data: toNoteResource(note) };
  }

  @Delete(':noteId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete a note',
    description: `Deletes any note for good, recorded with a \`note.delete\` audit event. ${NO_TEXT} When the deleter is not the note’s author, the author is notified (\`note.changed\`). Needs the \`notes.write\` permission.`,
  })
  @ApiParam(NOTE_ID)
  @ApiPermission('notes.write')
  @ApiNoContentResponse({ description: 'Deleted.' })
  @ApiNotFoundResponse(NOT_FOUND)
  @ApiServiceUnavailableResponse(TIMEOUT)
  async delete(
    @CurrentActor() actor: Actor,
    @Param('noteId') noteId: string,
  ): Promise<void> {
    await this.deleteNote.handle({ actor, noteId });
  }
}
