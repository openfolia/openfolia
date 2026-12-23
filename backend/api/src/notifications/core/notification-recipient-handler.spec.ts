import { FakeUserDirectory } from '../../../tests/fakes/fake-user-directory.js';
import { actorWith } from '../../../tests/fakes/actors.js';
import type { OutboxEvent } from '../../outbox/core/outbox-feed.js';
import { FanOut } from './fan-out.js';
import {
  NotificationRecipientHandler,
  NotificationRecipientHandlers,
  type Recipients,
} from './notification-recipient-handler.js';

/** A handler for `group` that answers `answer` for any row (null: a bad payload). */
class Handler extends NotificationRecipientHandler {
  readonly calls: string[] = [];
  constructor(
    readonly group: string,
    private readonly answer: Recipients | null = {
      subject: { type: 'release', id: 'r' },
      cause: undefined,
      to: [],
      mayRead: () => true,
    },
  ) {
    super();
  }
  async recipients(event: OutboxEvent): Promise<Recipients | undefined> {
    this.calls.push(event.topic);
    return this.answer ?? undefined;
  }
}

const GROUPS = ['change-sets', 'translations', 'releases', 'backups', 'access'];
const every = () => GROUPS.map((g) => new Handler(g));

const row = (topic: string): OutboxEvent => ({
  position: { tx: '1', id: 7 },
  topic,
  key: 'k',
  payload: {},
  createdAt: new Date(0),
});

describe('NotificationRecipientHandlers', () => {
  it('takes one handler per registered group', () => {
    expect(() => new NotificationRecipientHandlers(every())).not.toThrow();
  });

  it('refuses a registered group without its handler, so the API does not start', () => {
    expect(
      () =>
        new NotificationRecipientHandlers(
          every().filter((h) => h.group !== 'access'),
        ),
    ).toThrow(/No notification recipient handler for access/);
    expect(() => new NotificationRecipientHandlers([])).toThrow(
      /No notification recipient handler for change-sets, translations, releases, backups, access/,
    );
  });

  it('refuses two handlers for one group, and one for a group that registers no kind', () => {
    expect(
      () =>
        new NotificationRecipientHandlers([
          ...every(),
          new Handler('releases'),
        ]),
    ).toThrow(/Two notification recipient handlers for releases/);
    expect(
      () =>
        new NotificationRecipientHandlers([
          ...every(),
          new Handler('comments'),
        ]),
    ).toThrow(/for comments, which registers no notification kind/);
  });

  it('loads once, and answers nothing before', () => {
    const handlers = new NotificationRecipientHandlers();
    expect(() => handlers.ofTopic('backup.failed')).toThrow(/not been loaded/);
    handlers.load(every());
    expect(() => handlers.load(every())).toThrow(/loaded already/);
  });

  it('finds each kind’s handler by the group that registered it, and none for a topic not registered', () => {
    const [changeSets, translations, releases, backups, access] = every();
    const handlers = new NotificationRecipientHandlers([
      access!,
      backups!,
      releases!,
      translations!,
      changeSets!,
    ]);
    expect(handlers.ofTopic('change-set.submit')).toBe(changeSets);
    expect(handlers.ofTopic('lock.break')).toBe(changeSets);
    expect(handlers.ofTopic('translation.import-failed')).toBe(translations);
    expect(handlers.ofTopic('release.output-recovered')).toBe(releases);
    expect(handlers.ofTopic('backup.overdue')).toBe(backups);
    expect(handlers.ofTopic('sign-in.break-glass')).toBe(access);
    expect(handlers.ofTopic('change-set.commit')).toBeUndefined();
    expect(handlers.ofTopic('constructor')).toBeUndefined();
  });

  it('reads a handler’s group once, as it loads', () => {
    const all = every();
    const handlers = new NotificationRecipientHandlers(all);
    (all[4] as { group: string }).group = 'releases';
    expect(handlers.ofTopic('sign-in.break-glass')).toBe(all[4]);
    expect(handlers.ofTopic('release.published')).toBe(all[2]);
  });
});

describe('FanOut over the handlers', () => {
  const me = { ...actorWith(['content.read']), id: 'me' };
  const you = { ...actorWith(['content.read']), id: 'you' };
  const fanOut = (handler: Handler, users = new FakeUserDirectory([me, you])) =>
    new FanOut(
      users,
      new NotificationRecipientHandlers(
        every().map((h) => (h.group === handler.group ? handler : h)),
      ),
    );
  const told = (
    to: string[],
    mayRead: Recipients['mayRead'] = () => true,
  ): Recipients => ({
    subject: { type: 'release', id: 'r' },
    cause: undefined,
    to: to.map((recipient) => ({ recipient, payload: {} })),
    mayRead,
  });
  const recipients = async (f: FanOut) =>
    (await f.of(row('release.published'), f.people()))?.map((n) => n.recipient);

  it('asks only the handler of the row’s kind, and notifies nobody of a topic not registered', async () => {
    const releases = new Handler('releases');
    const f = fanOut(releases);
    expect(await f.of(row('comment.created'), f.people())).toEqual([]);
    expect(releases.calls).toEqual([]);
    await f.of(row('release.published'), f.people());
    expect(releases.calls).toEqual(['release.published']);
  });

  it('passes a bad payload on as undefined', async () => {
    const f = fanOut(new Handler('backups', null));
    expect(await f.of(row('backup.failed'), f.people())).toBeUndefined();
  });

  it('tells only users, each once, never the one who caused it, whatever the handler answers', async () => {
    const payload = { releaseId: 'r' };
    const f = fanOut(
      new Handler('releases', {
        subject: { type: 'release', id: 'r' },
        cause: { kind: 'user', id: 'causer' },
        to: [
          { recipient: 'me', payload },
          { recipient: 'me', payload: { other: true } },
          { recipient: 'service:jobs', payload },
          { recipient: 'causer', payload },
          { recipient: 'you', payload },
        ],
        mayRead: () => true,
      }),
    );
    expect(await f.of(row('release.published'), f.people())).toEqual([
      {
        outboxId: 7,
        recipient: 'me',
        kind: 'release.published',
        subject: { type: 'release', id: 'r' },
        payload,
        createdAt: new Date(0),
      },
      {
        outboxId: 7,
        recipient: 'you',
        kind: 'release.published',
        subject: { type: 'release', id: 'r' },
        payload,
        createdAt: new Date(0),
      },
    ]);
  });

  it('tells only people now (#1010): not a deactivated user, one without a role, or one not in the directory', async () => {
    const users = new FakeUserDirectory([
      me,
      you,
      { ...actorWith([]), id: 'roleless' },
    ]);
    users.deactivated.set('you', new Date(0));
    const f = fanOut(
      new Handler('releases', told(['me', 'you', 'roleless', 'stranger'])),
      users,
    );
    expect(await recipients(f)).toEqual(['me']);
  });

  it('asks mayRead of each recipient as they are now, and tells only those it allows (#1010)', async () => {
    const asked: unknown[] = [];
    const users = new FakeUserDirectory([
      { ...actorWith(['admin.backups']), id: 'me' },
      you,
    ]);
    const f = fanOut(
      new Handler(
        'releases',
        told(['me', 'you'], async (person) => {
          asked.push(person);
          return person.id === 'you';
        }),
      ),
      users,
    );
    expect(await recipients(f)).toEqual(['you']);
    expect(asked).toEqual([
      await users.findActor('me'),
      await users.findActor('you'),
    ]);
  });

  it('reads no people when nobody is named', async () => {
    let reads = 0;
    const f = fanOut(new Handler('releases', told([])));
    const people = () => {
      reads++;
      return Promise.resolve([me]);
    };
    expect(await f.of(row('release.published'), people)).toEqual([]);
    expect(reads).toBe(0);
  });

  it('passes an error of mayRead on, so the row is tried again', async () => {
    const f = fanOut(
      new Handler(
        'releases',
        told(['me'], () => {
          throw new Error('directory down');
        }),
      ),
    );
    await expect(recipients(f)).rejects.toThrow('directory down');
  });
});
