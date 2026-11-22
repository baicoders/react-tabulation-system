import { test, expect } from '@playwright/test';
import { Api, adminPassword, loginUi } from './helpers';

test('an admin sets up independent ballots and applies a combined cut from their finalized scores', async ({ browser, page }) => {
  const admin = await Api.login('admin', 'admin', adminPassword());
  const { data: events } = await admin.call('/events');
  test.skip(events.some((e: { status: string }) => e.status === 'ACTIVE'), 'Run this live-judge test on a scratch stack without another active event.');
  const created = await admin.call('/events', 'POST', { name: 'Explicit cuts browser test' });
  expect(created.status).toBe(201);
  const root = `/events/${created.data.id}`;
  const judgePage = await browser.newPage();
  try {
    for (const [number, name] of [[1, 'Ada'], [2, 'Bea'], [3, 'Cleo']]) expect((await admin.call(root + '/candidates', 'POST', { number, name })).status).toBe(201);
    await loginUi(page, 'admin', 'admin', adminPassword());
    page.on('dialog', dialog => dialog.accept());
    await page.goto('/admin' + root);
    await page.getByRole('link', { name: 'Categories and criteria' }).click();
    for (const name of ['Production', 'Costume', 'Final Interview', 'Presentation']) {
      await page.getByLabel('Category name').fill(name);
      await page.getByRole('button', { name: 'Add category', exact: true }).click();
      const card = page.getByRole('article').filter({ has: page.getByRole('heading', { name, exact: true }) });
      await card.getByRole('textbox', { name: 'Criterion name' }).fill('Performance');
      await card.getByRole('button', { name: 'Add criterion' }).click();
      await expect(card.getByRole('cell', { name: 'Performance' })).toBeVisible();
    }
    await page.getByRole('link', { name: 'Judges', exact: false }).click();
    await page.getByRole('button', { name: 'Add judge', exact: true }).click();
    await page.getByLabel('Name (also the username)').fill('Test judge');
    await page.getByLabel(/^Password/).fill('test-judge');
    await page.locator('form').getByRole('button', { name: 'Add judge' }).click();
    await expect(page.getByRole('checkbox', { name: 'Test judge scores Production' })).toBeChecked();
    await page.getByRole('link', { name: 'Overview' }).click();
    await page.getByRole('button', { name: 'Go live' }).click();
    await expect(page.getByRole('button', { name: 'Finish event' })).toBeVisible();
    for (const name of ['Production', 'Costume']) await page.getByRole('button', { name: 'Open ' + name, exact: true }).click();
    await loginUi(judgePage, 'judge', 'Test judge', 'test-judge');
    judgePage.on('dialog', dialog => dialog.accept());
    for (const [name, points] of [['Production', [10, 8, 6]], ['Costume', [8, 10, 7]]] as const) {
      await judgePage.getByRole('tab', { name: new RegExp(name) }).click();
      for (const [i, candidate] of ['Ada', 'Bea', 'Cleo'].entries()) await judgePage.getByRole('spinbutton', { name: 'Performance for ' + candidate }).fill(String(points[i]));
      await judgePage.getByRole('button', { name: 'Submit ' + name }).click();
      await expect(judgePage.getByRole('tab', { name: new RegExp(name + '.*Submitted') })).toBeVisible();
    }
    for (const name of ['Production', 'Costume']) {
      await page.getByRole('button', { name: 'Finalize ' + name, exact: true }).click();
      await expect(page.getByRole('button', { name: 'Reopen ' + name, exact: true })).toBeVisible();
    }
    await page.getByRole('link', { name: 'Advancement cuts', exact: true }).first().click();
    await page.getByLabel('Cut name').fill('Top two');
    await page.getByLabel('Production', { exact: true }).check();
    await page.getByLabel('Costume', { exact: true }).check();
    await page.getByLabel('Advance top').fill('2');
    await page.getByLabel('Final Interview', { exact: true }).check();
    await page.getByLabel('Presentation', { exact: true }).check();
    await page.getByRole('button', { name: 'Preview roster' }).click();
    await expect(page.getByRole('row').filter({ hasText: 'Ada' })).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: 'Bea' })).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: 'Cleo' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Apply cut' }).click();
    await expect(page.getByRole('heading', { name: 'Top two' })).toBeVisible();
    await page.getByRole('link', { name: 'Overview' }).click();
    await expect(page.getByText(/2 candidates · Top two/)).toHaveCount(2);
    await page.getByRole('link', { name: 'Reports', exact: true }).first().click();
    await page.getByRole('combobox', { name: 'Category', exact: true }).selectOption({ label: 'Costume' });
    await expect(page.getByRole('heading', { name: 'Costume ranking' })).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: 'Bea' })).toBeVisible();
  } finally {
    await judgePage.close();
    expect((await admin.call(root, 'DELETE')).status).toBe(204);
  }
});
