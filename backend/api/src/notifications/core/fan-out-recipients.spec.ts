import { printModule } from '@openfolia/content-model';
import { actorWith } from '../../../tests/fakes/actors.js';
import { FakeAuthoredBranches } from '../../../tests/fakes/fake-authored-branches.js';
import { FakeChangeSetBranches } from '../../../tests/fakes/fake-change-set-branches.js';
import { FakeChangeSetStore } from '../../../tests/fakes/fake-change-set-store.js';
import {
  config,
  FakeSnapshot,
  manifest,
  module,
} from '../../../tests/fakes/fake-content.js';
import { FakeJobQueue } from '../../../tests/fakes/fake-job-queue.js';
import {
  FakeMailSettings,
  FakeMailStore,
} from '../../../tests/fakes/fake-mail.js';
import { FakeNotificationEmailQueue } from '../../../tests/fakes/fake-notification-email-queue.js';
import { FakeNotificationStore } from '../../../tests/fakes/fake-notification-store.js';
import { recipientHandlers } from '../../../tests/fakes/notification-recipients.js';
import { FakePreferenceStore } from '../../../tests/fakes/fake-preference-store.js';
import { fakeSealer } from '../../../tests/fakes/fake-secret-key.js';
import { FakeUserDirectory } from '../../../tests/fakes/fake-user-directory.js';
import type { Actor, Scope } from '../../access/core/actor.js';
import type { Permission } from '../../access/core/permissions.js';
import {
  type ChangeSet,
  changeSetBranch,
  newChangeSetId,
} from '../../change-sets/core/change-set.js';
import { OpenSnapshotAction } from '../../content/core/actions/open-snapshot.action.js';
import {
  ContentRepository,
  type ContentSnapshot,
} from '../../content/core/content.repository.js';
import { MailOutbox } from '../../mail/core/mail-outbox.js';
import type { OutboxEvent } from '../../outbox/core/outbox-feed.js';
import { FanOut } from './fan-out.js';
import { NOTIFICATION_KINDS, type NewNotification } from './notification.js';
import { NotificationRouting } from './notification-routing.js';

/**
 * Who hears of what, for every registered kind (#985): the recipients, kinds, subjects and
 * payloads the fan-out makes of one outbox row, pinned whole, with the people who may not read
 * the subject (out of scope, below the audience, without drafts, deactivated) getting nothing.
 * Every kind has a "deactivated" and a "no read access" row (#1010): its recipient deactivated,
 * or their roles changed since, before the row is fanned out.
 */

const READS: Permission[] = ['content.read', 'content.read.draft'];
const user = (
  id: string,
  permissions: Permission[],
  scope: Scope = {},
): Actor => ({ ...actorWith([...READS, ...permissions], scope), id });
const only = (id: string, permissions: Permission[], scope: Scope = {}) => ({
  ...actorWith(permissions, scope),
  id,
});

const author = user('author', ['content.edit', 'content.review']);
const reviewer = user('reviewer', ['content.review'], { languages: ['en'] });
const germanReviewer = user('reviewer-de', ['content.review'], {
  languages: ['de'],
});
/** Reviews, but reads no drafts. */
const blindReviewer = only('reviewer-blind', [
  'content.read',
  'content.review',
]);
const publisher = only('publisher', ['content.read', 'release.publish']);
/** Publishes and reads the public level only: never hears of the internal manual. */
const publicPublisher = only(
  'publisher-public',
  ['content.read', 'release.publish'],
  { maxAudience: 'public' },
);
/** Publishes everywhere, but reads nothing: may not open the release, so hears of none. */
const blindPublisher = only('publisher-blind', ['release.publish']);
/** Publishes everywhere, but is deactivated: hears of nothing. */
const gonePublisher = only('publisher-gone', ['release.publish']);
const reader = only('reader', ['content.read']);
/** Reads the public level only. */
const publicReader = only('reader-public', ['content.read'], {
  maxAudience: 'public',
});
const backups = only('backups', ['admin.backups']);
/** Manages translations: hears of their own imports. */
const translator = only('translator', ['translation.manage']);
const admin = user('admin', ['admin.roles']);
const otherAdmin = only('admin-other', ['content.read']);

const PEOPLE = [
  author,
  reviewer,
  germanReviewer,
  blindReviewer,
  publisher,
  publicPublisher,
  gonePublisher,
  blindPublisher,
  reader,
  publicReader,
  backups,
  translator,
  admin,
  otherAdmin,
];

class Repository extends ContentRepository {
  readonly byRef = new Map<string, ContentSnapshot>();
  main!: ContentSnapshot;
  async at(ref: string) {
    return ref === 'main' ? this.main : this.byRef.get(ref);
  }
  async refs() {
    return { branches: [{ name: 'main', commit: this.main.commit }], tags: [] };
  }
}

/**
 * Two audience levels; `guide` is public, `service` internal. A change set by `author` changes
 * `charging` (en) in one commit; another by a service.
 */
function setUp() {
  const content = {
    config: {
      ...config,
      audiences: [
        { id: 'public', label: 'Public' },
        { id: 'internal', label: 'Internal' },
      ],
    },
    modules: [module('charging')],
    manifests: [
      manifest('guide', ['charging']),
      { ...manifest('service', ['charging']), audience: 'internal' },
    ],
  };
  const repository = new Repository();
  const main = new FakeSnapshot(content);
  repository.main = main;
  repository.byRef.set(main.commit, main);
  const head = new FakeSnapshot({
    ...content,
    modules: [module('charging', 'en', 'Changed.')],
  });
  repository.byRef.set(head.commit, head);
  const branches = new FakeChangeSetBranches();
  const id = newChangeSetId();
  branches.commits.set(head.commit, {
    branch: changeSetBranch(id),
    parent: main.commit,
    changes: [
      {
        path: 'modules/en/charging.adoc',
        content: printModule(module('charging', 'en', 'Changed.')),
      },
    ],
    message: 'Changed',
    author: { kind: 'user', id: author.id },
    changeSetId: id,
    tree: 'tree',
  });
  const now = new Date();
  const changeSet: ChangeSet = {
    id,
    title: 'Clearer charging',
    description: null,
    author: { kind: 'user', id: author.id },
    baseRef: 'main',
    baseCommit: main.commit,
    baseReleased: true,
    branch: changeSetBranch(id),
    state: 'in-review',
    reviewHead: head.commit,
    createdAt: now,
    updatedAt: now,
  };
  const byService: ChangeSet = {
    ...changeSet,
    id: newChangeSetId(),
    author: { kind: 'service', id: 'service:jobs' },
  };
  const changeSets = new FakeChangeSetStore([changeSet, byService]);
  const open = new OpenSnapshotAction(repository, new FakeAuthoredBranches());
  const users = new FakeUserDirectory(PEOPLE);
  users.deactivated.set(gonePublisher.id, now);
  const fanOut = new FanOut(
    users,
    recipientHandlers(changeSets, branches, open),
  );
  return {
    fanOut,
    users,
    changeSet,
    byService,
    head: head.commit,
    main: main.commit,
  };
}

type Setup = ReturnType<typeof setUp>;

let rows = 0;
const row = (topic: string, payload: Record<string, unknown>): OutboxEvent => ({
  position: { tx: String(++rows), id: rows },
  topic,
  key: `key-${rows}`,
  payload,
  createdAt: new Date(0),
});

/** What the fan-out makes of one row, without the row's own position and time. */
async function made(
  s: Setup,
  topic: string,
  payload: Record<string, unknown>,
): Promise<Omit<NewNotification, 'outboxId' | 'createdAt'>[] | undefined> {
  const out = await s.fanOut.of(row(topic, payload), s.fanOut.people());
  return out?.map(({ recipient, kind, subject, payload }) => ({
    recipient,
    kind,
    subject,
    payload,
  }));
}

const by = (a: Actor) => ({ kind: 'user', id: a.id }) as const;

/** `a` deactivated before the row is fanned out (#1010). */
const deactivate = (s: Setup, a: Actor) =>
  s.users.deactivated.set(a.id, new Date(0));
/** `a` holding only `permissions` now, everywhere (none: no role left, so no person). */
const nowHolds = (s: Setup, a: Actor, permissions: Permission[]) =>
  s.users.put(only(a.id, permissions));
/** Who the fan-out tells of one row. */
const recipientsOf = async (
  s: Setup,
  topic: string,
  payload: Record<string, unknown>,
) => (await made(s, topic, payload))?.map((n) => n.recipient);

describe('who hears of each kind', () => {
  it('covers every registered kind in this spec', () => {
    // A kind added without its rows here fails this line.
    expect([...NOTIFICATION_KINDS]).toEqual([
      'change-set.submit',
      'change-set.return',
      'change-set.approve',
      'change-set.sign-off',
      'change-set.merge',
      'lock.break',
      'translation.imported',
      'translation.import-failed',
      'release.published',
      'release.output-failed',
      'release.output-recovered',
      'backup.failed',
      'backup.overdue',
      'sign-in.break-glass',
    ]);
  });

  it('change-set.submit: the reviewers who may review and read all of it as a draft, never its author', async () => {
    const s = setUp();
    const subject = { type: 'change-set', id: s.changeSet.id };
    expect(
      await made(s, 'change-set.submit', {
        changeSetId: s.changeSet.id,
        actor: by(author),
        to: 'in-review',
        head: s.head,
      }),
    ).toEqual([
      {
        recipient: reviewer.id,
        kind: 'change-set.submit',
        subject,
        payload: {
          changeSetId: s.changeSet.id,
          title: 'Clearer charging',
          by: by(author),
          state: 'in-review',
        },
      },
    ]);
    // Submitted by someone else: still not the author, who reviews too.
    expect(
      (
        await made(s, 'change-set.submit', {
          changeSetId: s.changeSet.id,
          actor: by(reviewer),
          to: 'in-review',
          head: s.head,
        })
      )?.map((n) => n.recipient),
    ).toEqual([]);
    // No head: nobody can be judged, nobody hears.
    expect(
      await made(s, 'change-set.submit', {
        changeSetId: s.changeSet.id,
        actor: by(author),
      }),
    ).toEqual([]);
  });

  it.each(['return', 'approve', 'sign-off', 'merge'])(
    'change-set.%s: the change set’s author, never the one who did it, never a service',
    async (name) => {
      const s = setUp();
      const topic = `change-set.${name}`;
      expect(
        await made(s, topic, {
          changeSetId: s.changeSet.id,
          actor: by(reviewer),
          to: 'draft',
          reason: 'head-moved',
        }),
      ).toEqual([
        {
          recipient: author.id,
          kind: topic,
          subject: { type: 'change-set', id: s.changeSet.id },
          payload: {
            changeSetId: s.changeSet.id,
            title: 'Clearer charging',
            by: by(reviewer),
            state: 'draft',
            reason: 'head-moved',
          },
        },
      ]);
      expect(
        await made(s, topic, {
          changeSetId: s.changeSet.id,
          actor: by(author),
        }),
      ).toEqual([]);
      expect(
        await made(s, topic, {
          changeSetId: s.byService.id,
          actor: by(reviewer),
        }),
      ).toEqual([]);
      // A change set not there, a payload not what the topic writes: undefined.
      expect(
        await made(s, topic, { changeSetId: 'gone', actor: by(reviewer) }),
      ).toBeUndefined();
      expect(await made(s, topic, { changeSetId: 42 })).toBeUndefined();
    },
  );

  it('lock.break: the holder when they wrote the change set, with at most 20 subjects named', async () => {
    const s = setUp();
    const subjects = Array.from({ length: 25 }, (_, i) => `module/en/m${i}`);
    expect(
      await made(s, 'lock.break', {
        changeSetId: s.changeSet.id,
        actor: by(admin),
        holder: by(author),
        subjects,
        count: 25,
      }),
    ).toEqual([
      {
        recipient: author.id,
        kind: 'lock.break',
        subject: { type: 'change-set', id: s.changeSet.id },
        payload: {
          changeSetId: s.changeSet.id,
          title: 'Clearer charging',
          by: by(admin),
          count: 25,
          subjects: subjects.slice(0, 20),
        },
      },
    ]);
    // A holder who is not the change set's author hears nothing of it.
    expect(
      await made(s, 'lock.break', {
        changeSetId: s.changeSet.id,
        actor: by(admin),
        holder: by(reviewer),
        subjects: ['module/en/charging'],
        count: 1,
      }),
    ).toEqual([]);
    expect(
      await made(s, 'lock.break', { changeSetId: s.changeSet.id }),
    ).toBeUndefined();
  });

  it.each(['translation.imported', 'translation.import-failed'])(
    '%s: the importer, a person, not when they did it themselves',
    async (topic) => {
      const s = setUp();
      const job = { kind: 'service', id: 'service:jobs' };
      expect(
        await made(s, topic, {
          importId: 'imp-1',
          importer: by(translator),
          actor: job,
          changeSetId: s.changeSet.id,
        }),
      ).toEqual([
        {
          recipient: translator.id,
          kind: topic,
          subject: { type: 'import', id: 'imp-1' },
          payload: { importId: 'imp-1', changeSetId: s.changeSet.id },
        },
      ]);
      expect(
        await made(s, topic, {
          importId: 'imp-2',
          importer: by(translator),
          actor: job,
        }),
      ).toEqual([
        {
          recipient: translator.id,
          kind: topic,
          subject: { type: 'import', id: 'imp-2' },
          payload: { importId: 'imp-2' },
        },
      ]);
      expect(
        await made(s, topic, {
          importId: 'imp-3',
          importer: by(translator),
          actor: by(translator),
        }),
      ).toEqual([]);
      expect(
        await made(s, topic, { importId: 'imp-4', importer: job, actor: job }),
      ).toEqual([]);
      expect(await made(s, topic, { importId: 'imp-5' })).toBeUndefined();
    },
  );

  it.each(['release.output-failed', 'release.output-recovered'])(
    '%s: the active publishers over the manual’s audience, never one below it',
    async (topic) => {
      const s = setUp();
      const failed = (manualId: string, extra: Record<string, unknown> = {}) =>
        made(s, topic, {
          releaseId: 'rel-1',
          manualId,
          commit: s.main,
          ...extra,
        });
      const told = (manualId: string, ...ids: string[]) =>
        ids.map((recipient) => ({
          recipient,
          kind: topic,
          subject: { type: 'release', id: 'rel-1' },
          payload: { releaseId: 'rel-1', manualId },
        }));
      // Not the deactivated publisher, nor the one who reads nothing (#1010).
      expect(await failed('guide')).toEqual(
        told('guide', publisher.id, publicPublisher.id),
      );
      // The internal manual: not the publisher of the public level only.
      expect(await failed('service')).toEqual(told('service', publisher.id));
      // Not the publisher who caused it.
      expect(await failed('guide', { actor: by(publisher) })).toEqual(
        told('guide', publicPublisher.id),
      );
      // A manual not there at the commit: nobody.
      expect(await failed('missing')).toEqual([]);
      // An offline package, judged by its audience level.
      expect(
        await failed('*', { kind: 'offline-package', audience: 'internal' }),
      ).toEqual(told('*', publisher.id));
      expect(
        await failed('*', { kind: 'offline-package', audience: 'public' }),
      ).toEqual(told('*', publisher.id, publicPublisher.id));
      expect(
        await made(s, topic, { releaseId: 'rel-1', manualId: 'guide' }),
      ).toBeUndefined();
    },
  );

  it('release.published: a major one only, to the readers of its manuals, each told only of those they read', async () => {
    const s = setUp();
    const published = (level: string, actor: Actor = publisher) =>
      made(s, 'release.published', {
        releaseId: `rel-${level}`,
        manualIds: ['guide', 'service', 'missing', 'guide'],
        commit: s.main,
        level,
        actor: by(actor),
      });
    expect(await published('minor')).toEqual([]);
    expect(await published('patch')).toEqual([]);
    const told = (recipient: string, manualIds: string[]) => ({
      recipient,
      kind: 'release.published',
      subject: { type: 'release', id: 'rel-major' },
      payload: { releaseId: 'rel-major', level: 'major', manualIds },
    });
    // In the directory's order (by ID); not the publisher, who caused it, nor those who read
    // nothing (`release.publish`, `admin.backups` or `translation.manage` alone), nor a
    // deactivated person.
    expect(await published('major')).toEqual([
      told(admin.id, ['guide', 'service']),
      told(otherAdmin.id, ['guide', 'service']),
      told(author.id, ['guide', 'service']),
      told(publicPublisher.id, ['guide']),
      told(reader.id, ['guide', 'service']),
      told(publicReader.id, ['guide']),
      told(reviewer.id, ['guide', 'service']),
      told(blindReviewer.id, ['guide', 'service']),
      told(germanReviewer.id, ['guide', 'service']),
    ]);
    expect(
      await made(s, 'release.published', { releaseId: 'rel-x' }),
    ).toBeUndefined();
  });

  it('backup.failed, backup.overdue: every admin.backups holder, nobody else', async () => {
    const s = setUp();
    const runId = '10000000-0000-4000-8000-000000000001';
    expect(
      await made(s, 'backup.failed', { runId, error: 'verify-failed' }),
    ).toEqual([
      {
        recipient: backups.id,
        kind: 'backup.failed',
        subject: { type: 'backup', id: runId },
        payload: { error: 'verify-failed' },
      },
    ]);
    expect(
      await made(s, 'backup.overdue', {
        lastGoodRunId: runId,
        lastGoodAt: '2026-01-01T00:00:00.000Z',
        warnAfterHours: 26,
      }),
    ).toEqual([
      {
        recipient: backups.id,
        kind: 'backup.overdue',
        subject: { type: 'backup', id: 'instance' },
        payload: { lastGoodAt: '2026-01-01T00:00:00.000Z', warnAfterHours: 26 },
      },
    ]);
    expect(await made(s, 'backup.failed', { runId })).toBeUndefined();
    expect(
      await made(s, 'backup.overdue', { lastGoodRunId: null }),
    ).toBeUndefined();
  });

  it('sign-in.break-glass: the administrators named, who are people now, the account’s own person too', async () => {
    const s = setUp();
    const told = (recipient: string) => ({
      recipient,
      kind: 'sign-in.break-glass',
      subject: { type: 'user', id: admin.id },
      payload: { by: by(admin) },
    });
    expect(
      await made(s, 'sign-in.break-glass', {
        userId: admin.id,
        admins: [admin.id, otherAdmin.id, 'gone', 'service:jobs'],
      }),
    ).toEqual([told(admin.id), told(otherAdmin.id)]);
    expect(
      await made(s, 'sign-in.break-glass', { userId: admin.id }),
    ).toBeUndefined();
  });

  it('a topic no component registered notifies nobody', async () => {
    const s = setUp();
    expect(
      await made(s, 'change-set.commit', { changeSetId: s.changeSet.id }),
    ).toEqual([]);
    expect(await made(s, 'comment.created', {})).toEqual([]);
  });
});

describe('who no longer hears of each kind (#1010)', () => {
  const submit = (s: Setup) =>
    recipientsOf(s, 'change-set.submit', {
      changeSetId: s.changeSet.id,
      actor: by(author),
      to: 'in-review',
      head: s.head,
    });

  it('change-set.submit: not a reviewer deactivated, nor one who no longer reads drafts', async () => {
    let s = setUp();
    expect(await submit(s)).toEqual([reviewer.id]);
    deactivate(s, reviewer);
    expect(await submit(s)).toEqual([]);
    s = setUp();
    nowHolds(s, reviewer, ['content.read', 'content.review']);
    expect(await submit(s)).toEqual([]);
  });

  const authorRows: [string, (s: Setup) => Record<string, unknown>][] = [
    ...['return', 'approve', 'sign-off', 'merge'].map(
      (name) =>
        [
          `change-set.${name}`,
          (s: Setup) => ({ changeSetId: s.changeSet.id, actor: by(reviewer) }),
        ] as [string, (s: Setup) => Record<string, unknown>],
    ),
    [
      'lock.break',
      (s) => ({
        changeSetId: s.changeSet.id,
        actor: by(admin),
        holder: by(author),
        subjects: ['module/en/charging'],
        count: 1,
      }),
    ],
  ];

  it.each(authorRows)(
    '%s: not the author deactivated, nor one with no role left; a role with no content permission still reads their own',
    async (topic, payload) => {
      let s = setUp();
      deactivate(s, author);
      expect(await recipientsOf(s, topic, payload(s))).toEqual([]);
      s = setUp();
      nowHolds(s, author, []);
      expect(await recipientsOf(s, topic, payload(s))).toEqual([]);
      // Authors always read their own change set (#126), whatever else they hold.
      s = setUp();
      nowHolds(s, author, ['admin.backups']);
      expect(await recipientsOf(s, topic, payload(s))).toEqual([author.id]);
    },
  );

  it.each(['translation.imported', 'translation.import-failed'])(
    '%s: not the importer deactivated, nor one who no longer manages translations',
    async (topic) => {
      const imported = {
        importId: 'imp-1',
        importer: by(translator),
        actor: { kind: 'service', id: 'service:jobs' },
      };
      let s = setUp();
      deactivate(s, translator);
      expect(await recipientsOf(s, topic, imported)).toEqual([]);
      s = setUp();
      nowHolds(s, translator, ['content.read']);
      expect(await recipientsOf(s, topic, imported)).toEqual([]);
      // An importer who never held it (an author) is not told either.
      s = setUp();
      expect(
        await recipientsOf(s, topic, { ...imported, importer: by(author) }),
      ).toEqual([]);
    },
  );

  it.each(['release.output-failed', 'release.output-recovered'])(
    '%s: not a publisher deactivated, nor one who no longer reads the manual',
    async (topic) => {
      const failed = (s: Setup) =>
        recipientsOf(s, topic, {
          releaseId: 'rel-1',
          manualId: 'service',
          commit: s.main,
        });
      let s = setUp();
      expect(await failed(s)).toEqual([publisher.id]);
      deactivate(s, publisher);
      expect(await failed(s)).toEqual([]);
      s = setUp();
      nowHolds(s, publisher, ['release.publish']);
      expect(await failed(s)).toEqual([]);
      // Reads the public level only now: not the internal manual's.
      s = setUp();
      s.users.put(
        only(publisher.id, ['content.read', 'release.publish'], {
          maxAudience: 'public',
        }),
      );
      expect(await failed(s)).toEqual([]);
    },
  );

  it('release.published: not a reader deactivated, nor one who no longer reads', async () => {
    const published = async (s: Setup) =>
      (await made(s, 'release.published', {
        releaseId: 'rel-major',
        manualIds: ['guide'],
        commit: s.main,
        level: 'major',
        actor: by(publisher),
      }))!.map((n) => n.recipient);
    let s = setUp();
    expect(await published(s)).toContain(reader.id);
    deactivate(s, reader);
    expect(await published(s)).not.toContain(reader.id);
    s = setUp();
    nowHolds(s, reader, ['admin.backups']);
    expect(await published(s)).not.toContain(reader.id);
  });

  it.each([
    [
      'backup.failed',
      {
        runId: '10000000-0000-4000-8000-000000000001',
        error: 'verify-failed',
      },
    ],
    [
      'backup.overdue',
      { lastGoodRunId: null, lastGoodAt: null, warnAfterHours: 26 },
    ],
  ])(
    '%s: not an admin.backups holder deactivated, nor one who no longer holds it',
    async (topic, payload) => {
      let s = setUp();
      expect(await recipientsOf(s, topic, payload)).toEqual([backups.id]);
      deactivate(s, backups);
      expect(await recipientsOf(s, topic, payload)).toEqual([]);
      s = setUp();
      nowHolds(s, backups, ['content.read']);
      expect(await recipientsOf(s, topic, payload)).toEqual([]);
    },
  );

  it('sign-in.break-glass: not an administrator deactivated, nor one with no role left; one holding anything else still hears (#378)', async () => {
    const used = { userId: admin.id, admins: [admin.id, otherAdmin.id] };
    let s = setUp();
    deactivate(s, otherAdmin);
    expect(await recipientsOf(s, 'sign-in.break-glass', used)).toEqual([
      admin.id,
    ]);
    s = setUp();
    nowHolds(s, otherAdmin, []);
    expect(await recipientsOf(s, 'sign-in.break-glass', used)).toEqual([
      admin.id,
    ]);
    // `otherAdmin` holds `content.read` alone, no `admin.roles` any more: still told.
    s = setUp();
    expect(await recipientsOf(s, 'sign-in.break-glass', used)).toEqual([
      admin.id,
      otherAdmin.id,
    ]);
  });
});

describe('the kind nobody can turn off', () => {
  it('keeps sign-in.break-glass for a person who turned every notification off, and drops the others', async () => {
    const preferences = new FakePreferenceStore();
    await preferences.write(admin.id, { notifications: { allOff: true } });
    const routing = new NotificationRouting(
      preferences,
      new FakeNotificationEmailQueue(new FakeNotificationStore()),
      new MailOutbox(
        new FakeMailSettings(),
        new FakeMailStore(),
        fakeSealer(1),
        new FakeJobQueue(),
      ),
    );
    const of = (kind: NewNotification['kind']): NewNotification => ({
      outboxId: 1,
      recipient: admin.id,
      kind,
      subject: { type: 'user', id: admin.id },
      payload: {},
      createdAt: new Date(0),
    });
    const { keep } = await routing.route([
      of('sign-in.break-glass'),
      of('change-set.return'),
      of('backup.failed'),
    ]);
    expect(keep.map((n) => n.kind)).toEqual(['sign-in.break-glass']);
  });
});
