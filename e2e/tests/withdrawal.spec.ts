import { expect, test } from '@playwright/test';
import { Api, adminPassword, loginUi, newPage, shot } from './helpers';

test('withdrawing from a live ballot keeps earned standings visible and prevents future selection', async ({ browser, page }) => {
  const admin = await Api.login('admin', 'admin', adminPassword());
  const events = (await admin.call('/events')).data;
  test.skip(events.some((event: { status: string }) => event.status === 'ACTIVE'), 'Use a scratch stack without a live event.');
  const event = await admin.call('/events', 'POST', { name: 'Withdrawal rehearsal' });
  expect(event.status).toBe(201);
  const root = '/events/' + event.data.id;
  const desktop = await newPage(browser);
  const phone = await newPage(browser, { width: 390, height: 844, mobile: true });
  try {
    const candidates = [];
    for (const [index, name] of ['Ada Reyes', 'Bea Santos', 'Cleo Lim'].entries()) {
      const candidate = await admin.call(root + '/candidates', 'POST', { number: index + 1, name });
      expect(candidate.status).toBe(201);
      candidates.push(candidate.data);
    }
    const categories = [];
    for (const name of ['Production', 'Evening Gown', 'Final Interview']) {
      const category = await admin.call(root + '/categories', 'POST', { name, rosterMode: name === 'Final Interview' ? 'CUT' : 'ALL' });
      expect(category.status).toBe(201);
      const criterion = await admin.call(`/categories/${category.data.id}/criteria`, 'POST', { name: 'Performance', minPoints: 0, maxPoints: 10 });
      expect(criterion.status).toBe(201);
      categories.push({ id: category.data.id, criterionId: criterion.data.id });
    }
    const [source, live] = categories;
    expect((await admin.call(root + '/judges', 'POST', { name: 'Rehearsal Judge', password: 'browser-test', categoryIds: categories.map(category => category.id) })).status).toBe(201);
    expect((await admin.call(root, 'PATCH', { status: 'ACTIVE' })).status).toBe(200);
    const judge = await Api.login('judge', 'Rehearsal Judge', 'browser-test');
    expect((await admin.call(`/categories/${source.id}/open`, 'POST')).status).toBe(200);
    expect((await judge.call('/judge/scores', 'PUT', { categoryId: source.id, scores: candidates.map((candidate, index) => ({
      candidateId: candidate.id, criterionId: source.criterionId, points: 10 - index,
    })) })).status).toBe(200);
    expect((await judge.call(`/judge/categories/${source.id}/submit`, 'POST')).status).toBe(200);
    expect((await admin.call(`/categories/${source.id}/close`, 'POST')).status).toBe(200);
    expect((await admin.call(`/categories/${live.id}/open`, 'POST')).status).toBe(200);

    await loginUi(desktop, 'judge', 'Rehearsal Judge', 'browser-test');
    await expect(desktop.getByRole('spinbutton', { name: 'Performance for Ada Reyes' })).toBeVisible();
    await loginUi(page, 'admin', 'admin', adminPassword());
    await page.goto('/admin' + root + '/candidates');
    await page.getByRole('row', { name: /Ada Reyes/ }).getByRole('button', { name: 'Withdraw', exact: true }).click();
    await page.getByLabel('Reason for withdrawal').fill('Candidate voluntarily withdrew.');
    await page.getByRole('dialog').getByRole('button', { name: 'Withdraw candidate' }).click();
    await expect(page.getByRole('row', { name: /Ada Reyes/ })).toContainText('Withdrawn');
    await expect(desktop.getByRole('row', { name: /Ada Reyes/ })).toContainText('Withdrawn');
    await expect(desktop.getByRole('spinbutton', { name: 'Performance for Ada Reyes' })).toHaveCount(0);
    await expect(desktop.getByRole('spinbutton', { name: 'Performance for Bea Santos' })).toBeVisible();
    if (process.env.SCREENSHOT_DIR) await shot(desktop, 'withdrawal-judge-desktop');

    await loginUi(phone, 'judge', 'Rehearsal Judge', 'browser-test');
    const card = phone.getByRole('article', { name: /Ada Reyes/ });
    await expect(card).toContainText('Withdrawn');
    await expect(card.getByRole('spinbutton')).toHaveCount(0);
    if (process.env.SCREENSHOT_DIR) await shot(phone, 'withdrawal-judge-mobile');

    await page.goto('/admin' + root + '/cuts');
    await page.getByLabel('Selection method').selectOption('MANUAL');
    await page.getByLabel('Production', { exact: true }).check();
    const row = page.getByRole('row', { name: /Ada Reyes/ });
    await expect(row).toContainText('#1 · 100.00');
    await expect(row).toContainText('Withdrawn from event');
    await expect(row.getByRole('checkbox')).toBeDisabled();
    if (process.env.SCREENSHOT_DIR) await shot(page, 'withdrawal-cut-picker');
  } finally {
    await admin.call(root, 'DELETE');
    await desktop.context().close();
    await phone.context().close();
  }
});
