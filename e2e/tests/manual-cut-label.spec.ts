import { expect, test } from '@playwright/test';

test('a category awaiting a cut cannot open until its roster is set', async ({ page }) => {
  const round = { id: 1, name: 'Opening', order: 1, kind: 'SCORED', status: 'PENDING', advanceCount: null, carryOverWeight: null, dropExtremes: false, tieBreak: 'SHARED_RANK', categories: [], _count: { entries: 1 } };
  const event = { id: 4, name: 'Review event', date: null, venue: null, status: 'ACTIVE', testingMode: false, _count: { candidates: 1, judges: 1, rounds: 1 }, rounds: [round], groups: [] };
  await page.addInitScript(() => localStorage.setItem('tabulation.token', 'mock-token'));
  await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (body: unknown) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/auth/me') return json({ user: { id: 1, role: 'admin', name: 'Admin' } });
    if (path === '/api/branding') return json({ appName: 'Tally', organization: null, logoUrl: null, brandColor: null, liveEvent: null });
    if (path === '/api/events') return json([event]);
    if (path === '/api/events/4') return json(event);
    if (path === '/api/events/4/categories') return json([{ ...round, eventId: 4, rosterMode: 'CUT', candidateIds: [], judgeIds: [], entries: 0, fieldCut: null, criteria: [] }]);
    return route.abort();
  });
  await page.goto('/admin/events/4');
  const panel = page.locator('section.panel').filter({ has: page.getByRole('heading', { name: 'Program', exact: true }) });
  await expect(panel.getByRole('button', { name: /^Opening Waiting for a cut/ })).toBeVisible();
  const legend = panel.getByRole('list', { name: 'Program legend' });
  await expect(legend.getByRole('listitem')).toHaveText(['Open for judging', 'Pending, roster known', 'Waiting for a cut', 'Finalized']);
  await expect(panel.locator('.roster-unknown')).toHaveCSS('border-top-style', 'dashed');
  await expect(panel.getByRole('button', { name: 'Open Opening' })).toBeDisabled();
});
