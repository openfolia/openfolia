import type { Page } from '@playwright/test';
import {
  docxBytes,
  docxFixtures,
  li,
  p,
  run,
} from '@openfolia/docx/fixtures';
import { unique } from '../src/api.ts';
import { expect, signIn, test, USERS } from '../src/fixtures.ts';

const DOCX =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** Chooses the Word document `bytes` as `name` in the file step, as the file dialog would. */
async function chooseDocx(page: Page, name: string, bytes: Uint8Array) {
  await page.locator('#import-file-zone').setInputFiles({
    name,
    mimeType: DOCX,
    buffer: Buffer.from(bytes),
  });
}

/** A manual of two chapters, a section and a list, an underline and a page break the import does not keep. */
const manual = () =>
  docxBytes({
    body:
      p('Pump manual', 'Title') +
      p('Installation', 'Heading1') +
      `<w:p>${run('Unpack', '<w:u w:val="single"/>')}${run(' the pump.')}</w:p>` +
      p('Tools', 'Heading2') +
      li('A spanner', 1) +
      li('A level', 1) +
      '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' +
      p('Operation', 'Heading1') +
      p('Switch it on.'),
  });

// The Word import (#1011): an admin brings a .docx in, reads what was not kept and opens the
// draft in review. One test at a time, as the other imports (at most two checked at once).
test.describe.configure({ mode: 'serial' });

test.describe('word import @area:admin @api:imports @api:change-sets', () => {
  test('imports a Word document as a draft, lists what was not kept, and opens it in review', async ({
    page,
    api,
  }) => {
    const admin = await api(USERS.admin);
    const name = `pump ${unique('e2e').toLowerCase()}.docx`;
    await signIn(page, USERS.admin);
    await page.goto('/admin/import');
    await page.getByRole('radio', { name: /Word document/ }).click();
    await expect(page).toHaveURL(/importer=docx/);
    await expect(page.locator('[data-slot="drop-zone"]')).toContainText(
      'Drop a Word document (.docx) here',
    );
    await expect(page.locator('#import-file-zone')).toHaveAttribute(
      'accept',
      /\.docx/,
    );

    await chooseDocx(page, name, manual());
    await expect(page.locator('[data-slot="file-name"]')).toHaveText(name);
    await page.getByRole('button', { name: 'Start dry run' }).click();

    // Two chapters and the manual, all created.
    await expect(page.locator('[data-slot="count-create"]')).toContainText('3');
    await expect(page.locator('[data-slot="count-refuse"]')).toContainText('0');
    const rows = page.locator('[data-slot="report-item"]');
    await expect(rows).toHaveCount(3);
    await expect(rows.filter({ hasText: '-installation' })).toHaveCount(1);

    // What was not kept as it was: the underline and the page break, each named.
    const dropped = page.locator('[data-slot="dropped"]');
    await expect(dropped).toContainText('2 things were not kept as they were');
    const notes = dropped.locator('[data-slot="dropped-note"]');
    await expect(notes).toHaveCount(2);
    await expect(notes.locator('[data-slot="dropped-kind"]')).toHaveText([
      'Formatting',
      'Page break',
    ]);
    await expect(notes.first()).toContainText(
      'Underlined text was kept without its underline.',
    );

    await page.getByRole('button', { name: 'Import 3 items' }).click();
    const done = page.locator('[data-slot="done"]');
    await expect(done).toBeVisible({ timeout: 30_000 });
    await done.locator('[data-slot="open-review"]').click();
    await expect(page).toHaveURL(/\/review\?.*cs=/);
    admin.adopt(new URL(page.url()).searchParams.get('cs') ?? '');
    await expect(page.getByText(`Import of ${name}`).first()).toBeVisible();
  });

  test.describe('a damaged file', () => {
    // The API refuses the upload (422): the browser reports it.
    test.use({ consoleAllow: [/status of 422/] });

    test('refuses a damaged Word document and says why, under the file', async ({
      page,
    }) => {
      await signIn(page, USERS.admin);
      await page.goto('/admin/import?importer=docx');
      await chooseDocx(
        page,
        'damaged.docx',
        docxFixtures()['malformed.docx'] as Uint8Array,
      );
      await page.getByRole('button', { name: 'Start dry run' }).click();
      await expect(page.locator('[data-slot="file-error"]')).toContainText(
        'This is no Word document the import can read',
      );
      await expect(page).not.toHaveURL(/import=/);
    });
  });
});
