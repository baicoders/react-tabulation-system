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
      await page.getByLabel('Initial roster').selectOption(['Final Interview', 'Presentation'].includes(name) ? 'CUT' : 'ALL');
      await page.getByRole('button', { name: 'Add category', exact: true }).click();
      const card = page.getByRole('article').filter({ has: page.getByRole('heading', { name, exact: true }) });
      await card.getByRole('textbox', { name: 'Criterion name' }).fill('Performance');
      await card.getByRole('button', { name: 'Add criterion' }).click();
      await expect(card.getByRole('cell', { name: 'Performance' })).toBeVisible();
    }
    const costumeCard = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Costume', exact: true }) });
    await costumeCard.getByRole('combobox', { name: 'Roster', exact: true }).selectOption('SELECTED');
    await costumeCard.getByLabel('#1 Ada').check();
    await costumeCard.getByLabel('#2 Bea').check();
    await costumeCard.getByRole('button', { name: 'Save roster' }).click();
    await expect(costumeCard.getByText(/2 candidates/)).toBeVisible();
    await page.getByRole('link', { name: 'Judges', exact: false }).click();
    await page.getByRole('button', { name: 'Add judge', exact: true }).click();
    await page.getByLabel('Name (also the username)').fill('Test judge');
    await page.getByLabel(/^Password/).fill('test-judge');
    await page.locator('form').getByRole('button', { name: 'Add judge' }).click();
    await expect(page.getByRole('checkbox', { name: 'Test judge scores Production' })).toBeChecked();
    await page.getByRole('link', { name: 'Overview' }).click();
    await page.getByRole('button', { name: 'Go live' }).click();
    await expect(page.getByRole('button', { name: 'Finish event' })).toBeVisible();
    const program = page.locator('.overview-program');
    const selectCategory = (name: string) => program.getByRole('button', { name: new RegExp('^' + name) }).click();
    for (const name of ['Production', 'Costume']) {
      await selectCategory(name);
      await page.getByRole('button', { name: 'Open ' + name, exact: true }).click();
      await expect(page.getByRole('button', { name: 'Finalize ' + name, exact: true })).toBeVisible();
    }
    await loginUi(judgePage, 'judge', 'Test judge', 'test-judge');
    judgePage.on('dialog', dialog => dialog.accept());
    for (const [name, points] of [['Production', [10, 8, 6]], ['Costume', [8, 10]]] as const) {
      await judgePage.getByRole('tab', { name: new RegExp(name) }).click();
      for (const [i, candidate] of ['Ada', 'Bea', 'Cleo'].slice(0, points.length).entries()) await judgePage.getByRole('spinbutton', { name: 'Performance for ' + candidate }).fill(String(points[i]));
      await judgePage.getByRole('button', { name: 'Submit ' + name }).click();
      await expect(judgePage.getByRole('tab', { name: new RegExp(name + '.*Submitted') })).toBeVisible();
    }
    for (const name of ['Production', 'Costume']) {
      await selectCategory(name);
      await page.getByRole('button', { name: 'Finalize ' + name, exact: true }).click();
      await expect(page.getByRole('button', { name: 'Reopen ' + name, exact: true })).toBeVisible();
    }
    await selectCategory('Final Interview');
    await page.getByRole('link', { name: 'Prepare cut' }).click();
    await page.getByLabel('Cut name').fill('Top two');
    await page.getByLabel('Production', { exact: true }).check();
    await page.getByLabel('Costume', { exact: true }).check();
    await page.getByLabel('Advance top').fill('2');
    await expect(page.getByLabel('Final Interview', { exact: true })).toBeChecked();
    await page.getByLabel('Presentation', { exact: true }).check();
    await page.getByRole('button', { name: 'Preview roster' }).click();
    await expect(page.getByRole('row').filter({ hasText: 'Ada' })).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: 'Bea' })).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: 'Cleo' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Apply cut' }).click();
    await expect(page.getByRole('heading', { name: 'Top two' })).toBeVisible();
    expect((await admin.call(root + '/categories', 'POST', { name: 'Manual callback', rosterMode: 'CUT' })).status).toBe(201);
    await page.goto('/admin' + root + '/cuts');
    await page.getByLabel('Cut name').fill('Organizer shortlist');
    await page.getByLabel('Selection method').selectOption('MANUAL');
    await page.getByLabel('Production', { exact: true }).check();
    await page.getByLabel('Costume', { exact: true }).check();
    const picker = page.getByRole('table', { name: 'Candidates and finalized source standings' });
    const cleo = picker.getByRole('row').filter({ hasText: 'Cleo' });
    await expect(cleo).toContainText('Did not compete');
    await expect(cleo).toContainText('#3 · 60.00');
    await picker.getByLabel('Select #3 Cleo').check();
    await page.getByLabel('Find candidate').fill('Bea');
    await expect(cleo).toHaveCount(0);
    await page.getByLabel('Sort by').selectOption({ label: 'Costume rank' });
    await page.getByLabel('Find candidate').clear();
    await expect(picker.getByRole('row').nth(1)).toContainText('Bea');
    await expect(picker.getByLabel('Select #3 Cleo')).toBeChecked();
    await page.getByLabel('Production', { exact: true }).uncheck();
    await expect(cleo).toHaveCount(0);
    await page.getByLabel('Production', { exact: true }).check();
    await expect(picker.getByLabel('Select #3 Cleo')).not.toBeChecked();
    await picker.getByLabel('Select #3 Cleo').check();
    await page.getByLabel('Manual callback', { exact: true }).check();
    await page.getByRole('button', { name: 'Preview roster' }).click();
    await expect(page.getByRole('columnheader', { name: 'Cut score' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Selected roster' })).toBeVisible();
    await page.getByLabel('Find candidate').fill('Cleo');
    await page.getByRole('button', { name: 'Apply cut' }).click();
    await expect(page.getByRole('heading', { name: 'Organizer shortlist' })).toBeVisible();
    const callback = (await admin.call(root + '/categories')).data.find((c: { name: string }) => c.name === 'Manual callback');
    expect(callback.candidateIds).toHaveLength(1);
    expect(callback.candidateIds[0]).toBe((await admin.call(root + '/cut-candidates')).data.find((c: { name: string }) => c.name === 'Cleo').id);
    await page.getByRole('link', { name: 'Overview' }).click();
    await expect(program.getByRole('button', { name: /2 candidates Top two/ })).toHaveCount(2);
    await page.route('**/api/events/*/stream', route => route.abort());
    await page.reload();
    await selectCategory('Final Interview');
    await expect(page.getByRole('button', { name: 'Open Final Interview' })).toBeVisible();
    expect((await admin.call(root + '/categories')).status).toBe(200);
    const { data: categories } = await admin.call(root + '/categories');
    const interview = categories.find((category: { name: string }) => category.name === 'Final Interview');
    expect((await admin.call(`/categories/${interview.id}/open`, 'POST')).status).toBe(200);
    await expect(page.getByRole('button', { name: 'Finalize Final Interview' })).toBeVisible({ timeout: 22_000 });
    await page.unroute('**/api/events/*/stream');
    await page.getByRole('link', { name: 'Reports', exact: true }).first().click();
    await page.getByRole('combobox', { name: 'Category', exact: true }).selectOption({ label: 'Costume' });
    await expect(page.getByRole('heading', { name: 'Costume ranking' })).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: 'Bea' })).toBeVisible();
    await page.getByRole('tab', { name: 'Combined categories' }).click();
    await page.getByLabel('Production', { exact: true }).check();
    await page.getByLabel('Costume', { exact: true }).check();
    await page.getByRole('button', { name: 'Calculate' }).click();
    await expect(page.getByRole('row').filter({ hasText: 'Cleo' })).toContainText('Incomplete');
  } finally {
    await judgePage.close();
    expect((await admin.call(root, 'DELETE')).status).toBe(204);
  }
});
