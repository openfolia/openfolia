import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Actor } from '../../access/core/actor.js';
import { allows, allowsManual, ANYWHERE } from '../../access/core/allows.js';
import type { Permission } from '../../access/core/permissions.js';
import { OpenSnapshotAction } from '../../content/core/actions/open-snapshot.action.js';
import {
  type Addressed,
  NOTIFIER,
  NotificationRecipientHandler,
  type People,
  type Recipients,
} from '../../notifications/core/notification-recipient-handler.js';
import type { OutboxEvent } from '../../outbox/core/outbox-feed.js';
import { RELEASE_NOTIFICATION_KINDS } from '../releases.notification-kinds.js';

const Id = z.string().min(1).max(200);
const Who = z.object({ kind: z.enum(['user', 'service']), id: Id });
const Commit = z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/);

/** `release.published` (#138): the release, its manuals, its commit, its level. */
const ReleasePublished = z.object({
  releaseId: Id,
  // A release that changed no manual names none (#138).
  manualIds: z.array(Id).max(1_000),
  commit: Commit,
  level: z.enum(['major', 'minor', 'patch']),
  actor: Who,
});

/**
 * `release.output-failed` (#249) and `release.output-recovered` (#551):
 * the release and the manual whose output failed, or was told failed and
 * is done after all.
 */
const OutputFailed = z.object({
  releaseId: Id,
  manualId: Id,
  commit: Commit,
  actor: Who.optional(),
  /** `offline-package` (#59): of no one manual, judged by its audience level. */
  kind: z.string().optional(),
  audience: Id.nullable().optional(),
});

type Covers = (person: Actor, permission: Permission) => boolean;

/**
 * Who hears of the releases' notification kinds (`releases.notification-kinds.ts`):
 *
 * - `release.output-failed` (#249): holders of `release.publish` over the
 *   manual, as it is at the release's commit, who read it there too
 *   (`content.read`, #1010).
 * - `release.output-recovered` (#551): the same people, once an output told
 *   failed is done after all (a late file, a retry, its group's file).
 * - `release.published` (#138), a `major` release only: the readers of its
 *   manuals (`content.read` over each manual's audience); each hears only
 *   of the manuals they read.
 */
@Injectable()
export class ReleaseRecipientHandler extends NotificationRecipientHandler {
  readonly group = RELEASE_NOTIFICATION_KINDS.group;

  constructor(private readonly openSnapshot: OpenSnapshotAction) {
    super();
  }

  async recipients(
    event: OutboxEvent,
    people: People,
  ): Promise<Recipients | undefined> {
    switch (event.topic) {
      case 'release.output-failed':
      case 'release.output-recovered':
        return this.output(event, people);
      case 'release.published':
        return this.published(event, people);
      default:
        return undefined;
    }
  }

  private async output(
    event: OutboxEvent,
    people: People,
  ): Promise<Recipients | undefined> {
    const parsed = OutputFailed.safeParse(event.payload);
    if (!parsed.success) return undefined;
    const p = parsed.data;
    const covers =
      p.kind === 'offline-package'
        ? await this.levelRule(p.commit, p.audience ?? undefined)
        : await this.manualRule(p.commit, p.manualId);
    const payload = { releaseId: p.releaseId, manualId: p.manualId };
    const to = covers
      ? (await people()).filter((a) => covers(a, 'release.publish'))
      : [];
    return {
      subject: { type: 'release', id: p.releaseId },
      cause: p.actor,
      to: to.map((a) => ({ recipient: a.id, payload })),
      // Reads the manual the notification names (`content.read` over its audience at the commit).
      mayRead: (person) => covers?.(person, 'content.read') ?? false,
    };
  }

  private async published(
    event: OutboxEvent,
    people: People,
  ): Promise<Recipients | undefined> {
    const parsed = ReleasePublished.safeParse(event.payload);
    if (!parsed.success) return undefined;
    const p = parsed.data;
    const subject = { type: 'release', id: p.releaseId } as const;
    // `GET /releases/{id}`'s permission; each reader is told only of the manuals they read (below).
    const mayRead = (person: Actor) => allows(person, 'content.read', ANYWHERE);
    if (p.level !== 'major')
      return { subject, cause: p.actor, to: [], mayRead };
    const rules = await Promise.all(
      [...new Set(p.manualIds)].map(
        async (id) => [id, await this.manualRule(p.commit, id)] as const,
      ),
    );
    const to: Addressed[] = [];
    for (const person of await people()) {
      const manualIds = rules
        .filter(([, covers]) => covers?.(person, 'content.read'))
        .map(([id]) => id);
      if (manualIds.length === 0) continue;
      to.push({
        recipient: person.id,
        payload: { releaseId: p.releaseId, level: p.level, manualIds },
      });
    }
    return { subject, cause: p.actor, to, mayRead };
  }

  /**
   * Whether a person holds a permission over the manual `manualId` as it
   * is at `commit` (its audience; a broken manifest: the most restricted
   * level); undefined when the manual is not there.
   */
  private async manualRule(
    commit: string,
    manualId: string,
  ): Promise<Covers | undefined> {
    const at = await this.openSnapshot.handle({ actor: NOTIFIER, ref: commit });
    const manifest = await at.manifestForCheck(manualId);
    if (manifest === undefined) return undefined;
    const config = await at.config();
    const target = {
      audiences: config.audiences.map((a) => a.id),
      audience: manifest === 'unreadable' ? undefined : manifest.audience,
      lang: undefined,
    };
    return (person, permission) => allowsManual(person, permission, target);
  }

  /**
   * Who an offline package (#59) of `audience` concerns, judged at `commit`
   * as a manual of that audience is: the package holds what that level reads.
   */
  private async levelRule(
    commit: string,
    audience: string | undefined,
  ): Promise<Covers> {
    const at = await this.openSnapshot.handle({ actor: NOTIFIER, ref: commit });
    const config = await at.config();
    const target = {
      audiences: config.audiences.map((a) => a.id),
      audience,
      lang: undefined,
    };
    return (person, permission) => allowsManual(person, permission, target);
  }
}
