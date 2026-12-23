import type { Page } from '@playwright/test';

import { type Api, unique, type UserId } from '../src/api.ts';
import {
  expect,
  expectNoSideways,
  signIn,
  test,
  USERS,
} from '../src/fixtures.ts';

/**
 * A writer of the flow's own (the admin role holds every permission, notes too), so "Only mine"
 * starts empty whatever the other flows, the narrow run and a retry wrote.
 */
async function ownWriter(admin: Api): Promise<UserId> {
  const id = unique('e2e-notes')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-');
  await admin.json(
    admin.send('POST', '/users', {
      data: {
        type: 'User',
        id,
        attributes: {
          name: unique('Notes writer'),
          email: `${id}@example.test`,
        },
        relationships: { roles: { data: [{ type: 'Role', id: 'admin' }] } },
      },
    }),
    201,
  );
  // A user added for the flow, not one of the seeded ones `UserId` names.
  return id as UserId;
}

/** The API's answer to the screen's write of a note (eager: the next step waits for it). */
const answered = (page: Page, method: 'POST' | 'PATCH' | 'DELETE') =>
  page.waitForResponse(
    (r) =>
      r.request().method() === method &&
      /\/api\/notes(\/[^/?]+)?$/.test(r.url()),
  );

// Notes (`/notes`), the sample component: write, edit, an edit that meets someone else's save
// (409) and a text too long (422), delete. Each run writes notes of a writer of its own.
test.describe('notes @area:notes @api:notes @narrow', () => {
  // Both refusals are the flow's error paths: the browser logs their status.
  test.use({ consoleAllow: [/status of 4(09|22).*\/api\/notes/] });

  test('writes, edits, meets a conflict and deletes a note', async ({
    page,
    api,
  }) => {
    const writer = await ownWriter(await api(USERS.admin));
    await signIn(page, writer);
    await page.goto('/notes?author=me');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Notes' }),
    ).toBeVisible();
    await expect(
      page.getByText('You have not written a note yet'),
    ).toBeVisible();
    await expectNoSideways(page);

    // Write one: a title is needed, and the server's limit on the text is said at the field.
    await page.getByRole('button', { name: 'New note' }).first().click();
    const sheet = page.getByRole('dialog', { name: 'New note' });
    await sheet.getByRole('button', { name: 'Save note' }).click();
    await expect(sheet.getByText('Give the note a title.')).toBeVisible();
    const title = unique('E2E note');
    await sheet.getByRole('textbox', { name: 'Title' }).fill(title);
    const text = sheet.getByRole('textbox', { name: 'Text' });
    await text.fill('x'.repeat(20_001));
    const refused = answered(page, 'POST');
    await sheet.getByRole('button', { name: 'Save note' }).click();
    expect((await refused).status()).toBe(422);
    await expect(text).toHaveAttribute('aria-invalid', 'true');
    await expect(sheet.getByText(/a note holds at most 20,000/)).toBeVisible();
    await text.fill('First line\nSecond line');
    const created = answered(page, 'POST');
    await sheet.getByRole('button', { name: 'Save note' }).click();
    const { data } = (await (await created).json()) as { data: { id: string } };

    const list = page.getByRole('region', { name: 'Notes', exact: true });
    const row = list.getByRole('button', { name: title });
    await expect(row).toContainText('First line Second line');
    await expect(row).toContainText('Written by');

    // Edit it.
    await row.click();
    const edit = page.getByRole('dialog', { name: 'Edit note' });
    await edit.getByRole('textbox', { name: 'Text' }).fill('Edited text');
    const saved = answered(page, 'PATCH');
    await edit.getByRole('button', { name: 'Save note' }).click();
    expect((await saved).status()).toBe(200);
    await expect(row).toContainText('Edited text');
    await expect(row).toContainText('Edited by');

    // Someone else saves it while it is open here: this save is refused, and nothing is lost.
    // The sheet reads the note fresh as it opens; the other save comes after that read.
    const read = page.waitForResponse(
      (r) =>
        r.request().method() === 'GET' && r.url().endsWith(`/notes/${data.id}`),
    );
    await row.click();
    await read;
    await expect(edit.getByRole('textbox', { name: 'Text' })).toHaveValue(
      'Edited text',
    );
    const other = await api(writer);
    await other.json(
      other.send('PATCH', `/notes/${data.id}`, {
        data: { type: 'Note', id: data.id, attributes: { body: 'Theirs' } },
        meta: { version: 2 },
      }),
    );
    await edit.getByRole('textbox', { name: 'Text' }).fill('Mine');
    const conflict = answered(page, 'PATCH');
    await edit.getByRole('button', { name: 'Save note' }).click();
    expect((await conflict).status()).toBe(409);
    await expect(
      edit
        .getByRole('alert')
        .filter({ hasText: 'Someone else saved this note' }),
    ).toBeVisible();
    await expect(edit.getByRole('textbox', { name: 'Text' })).toHaveValue(
      'Mine',
    );
    await edit.getByRole('button', { name: 'Load current version' }).click();
    await expect(edit.getByRole('textbox', { name: 'Text' })).toHaveValue(
      'Theirs',
    );
    await expectNoSideways(page);

    // Delete it, after a clear question.
    await edit.getByRole('button', { name: 'Delete note' }).click();
    const question = page.getByRole('alertdialog');
    await expect(question).toContainText(title);
    const deleted = answered(page, 'DELETE');
    await question.getByRole('button', { name: 'Delete note' }).click();
    expect((await deleted).status()).toBe(204);
    await expect(
      page.getByText('You have not written a note yet'),
    ).toBeVisible();
    await expectNoSideways(page);
  });
});
