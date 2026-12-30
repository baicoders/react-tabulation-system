import { expect, test, type Browser, type Page } from '@playwright/test';
import {
  adminPassword,
  BASE,
  Api,
  closeRound,
  JUDGE_PASSWORD,
  JUDGES,
  judgeScoresOpenRound,
  judgeVotesOpenRound,
  loginUi,
  newPage,
  pageErrors,
  shot,
} from './helpers';

// The whole event day, in order: setup screens, judges scoring, live standings, every round, the reports.
// Each step saves screenshots into docs/screenshots for docs/screenshots.md.
test.describe.configure({ mode: 'serial' });

let admin: Api;
let eventId: number;
let rounds: { id: number; name: string; kind: string; status: string }[];
// The system's own branding (the school's seal and name). The settings test swaps in a temporary one to prove
// changes reach every screen, then puts this back, so every screenshot shows the real branding.
let savedBranding: { appName: string; organization: string | null; brandColor: string | null; logo: Buffer | null };

const roundId = (name: string) => rounds.find((r) => r.name === name)!.id;

async function adminPage(browser: Browser, opts?: Parameters<typeof newPage>[1]) {
  const page = await newPage(browser, opts);
  await loginUi(page, 'admin', 'admin', adminPassword());
  return page;
}

/** A plain head-and-shoulders placeholder portrait, drawn in the browser, so the lists show photos. */
async function portrait(page: Page, hue: number): Promise<Buffer> {
  await page.setContent(`
    <body style="margin:0">
      <svg id="p" width="600" height="800" viewBox="0 0 600 800" xmlns="http://www.w3.org/2000/svg">
        <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="hsl(${hue} 35% 78%)"/><stop offset="1" stop-color="hsl(${hue} 30% 58%)"/>
        </linearGradient></defs>
        <rect width="600" height="800" fill="url(#g)"/>
        <circle cx="300" cy="330" r="130" fill="hsl(${hue} 20% 32%)"/>
        <path d="M60 800 C80 580 190 500 300 500 C410 500 520 580 540 800 Z" fill="hsl(${hue} 22% 26%)"/>
      </svg>
    </body>`);
  return page.locator('#p').screenshot();
}

test.beforeAll(async () => {
  admin = await Api.login('admin', 'admin', adminPassword());
  const events = (await admin.call('/events')).data;
  const demo = events.find((e: any) => e.name.includes('(demo)'));
  expect(demo, 'run the demo seed first: docker compose exec api node dist/seed-demo.js').toBeTruthy();
  eventId = demo.id;
  const branding = await (await fetch(`${BASE}/api/branding`)).json();
  savedBranding = {
    appName: branding.appName,
    organization: branding.organization,
    brandColor: branding.brandColor,
    logo: branding.logoUrl ? Buffer.from(await (await fetch(BASE + branding.logoUrl)).arrayBuffer()) : null,
  };
  // Start with the seeded demo and discard only this suite’s disposable import fixture.
  for (const e of events.filter((e: any) => e.name === 'Sample Pageant (e2e)')) await admin.call(`/events/${e.id}`, 'DELETE');
  rounds = (await admin.call(`/events/${eventId}/categories`)).data;
  expect((await admin.call(`/events/${eventId}`, 'PATCH', { status: 'ACTIVE' })).status).toBe(200);
  expect((await admin.call(`/categories/${roundId('Production Number')}/open`, 'POST')).status).toBe(200);

});

async function restoreBranding() {
  const { logo, ...fields } = savedBranding;
  expect((await admin.call('/settings', 'PATCH', fields)).status).toBe(200);
  if (logo) {
    const form = new FormData();
    form.append('logo', new Blob([logo], { type: 'image/png' }), 'logo.png');
    expect((await admin.call('/settings/logo', 'POST', undefined, form)).status).toBe(200);
  } else {
    await admin.call('/settings/logo', 'DELETE');
  }
}

// Also after a failed run, so the running app never keeps the temporary branding.
test.afterAll(restoreBranding);

/** A made-up crest, uploaded for a moment to check that a new logo reaches every screen. */
async function sampleLogo(page: Page): Promise<Buffer> {
  await page.setContent(`
    <body style="margin:0;background:transparent">
      <svg id="l" width="512" height="512" viewBox="0 0 512 512" xmlns="http://www.w3.org/2000/svg">
        <circle cx="256" cy="256" r="250" fill="#1d2a6b"/>
        <circle cx="256" cy="256" r="170" fill="#ffffff"/>
        <path d="M256 120 L316 236 L256 392 L196 236 Z" fill="#c8102e"/>
        <path d="M256 120 L276 236 L256 392 L236 236 Z" fill="#e8475c"/>
        <text x="256" y="72" text-anchor="middle" font-family="Georgia, serif" font-size="40" fill="#ffffff" letter-spacing="6">SAMPLE</text>
        <text x="256" y="470" text-anchor="middle" font-family="Georgia, serif" font-size="34" fill="#ffffff" letter-spacing="6">EST. 2000</text>
      </svg>
    </body>`);
  return page.locator('#l').screenshot({ omitBackground: true });
}

test('settings: the school name, logo and color on every screen', async ({ browser }) => {
  const page = await adminPage(browser);
  await page.getByRole('link', { name: 'Settings' }).click();
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();

  // Change everything to a temporary branding and check it reaches the menu, the tab and the login page.
  await page.getByLabel('System name').fill('Sample College Tabulation');
  await page.getByLabel('Organization').fill('Sample College of the Philippines');
  await page.getByLabel('Brand color hex').fill('#1d2a6b');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible();
  const scratch = await page.context().newPage();
  const logo = await sampleLogo(scratch);
  await scratch.close();
  await page.locator('input[type=file]').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: logo });
  await expect(page.getByText('This is the logo now.')).toBeVisible();
  await expect(page.locator('.sidebar .brand img.brand-logo')).toBeVisible();
  await expect(page.locator('.sidebar .brand')).toContainText('Sample College Tabulation');
  await expect(page).toHaveTitle('Sample College Tabulation | Settings');
  expect(await page.evaluate(() => document.querySelector<HTMLLinkElement>('link[rel=icon]')!.href)).toContain('/uploads/branding/');
  const peek = await newPage(browser);
  await peek.goto('/login');
  await expect(peek.getByText('Sample College of the Philippines')).toBeVisible();
  await peek.context().close();

  // A colour that is not a hex code is stopped by the form and refused by the API.
  await page.getByLabel('Brand color hex').fill('navy');
  expect(await page.getByLabel('Brand color hex').evaluate((el: HTMLInputElement) => el.validity.valid)).toBe(false);
  expect((await admin.call('/settings', 'PATCH', { brandColor: 'navy' })).status).toBe(400);

  // Put the school's own branding back; from here every screenshot shows it.
  await restoreBranding();
  await page.reload();
  await expect(page.getByLabel('System name')).toHaveValue(savedBranding.appName);
  await shot(page, '33-settings-branding');

  // Event details keep each event's own name, date and venue.
  await page.goto(`/admin/events/${eventId}/details`);
  await expect(page.getByLabel('Event name')).toHaveValue(/\(demo\)/);
  await page.getByLabel('Venue').fill('ACLC College of Ormoc gymnasium');
  await page.getByRole('button', { name: 'Save details' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible();
  await shot(page, '35-event-details');

  const judge = await newPage(browser);
  await judge.goto('/login');
  await expect(judge.locator('.login-brand')).toContainText(savedBranding.appName);
  await expect(judge.locator('.live-event')).toContainText('(demo)');
  await shot(judge, '34-login-branded');
  await loginUi(judge, 'judge', 'Marites Uy', JUDGE_PASSWORD);
  await expect(judge.locator('.judge-bar')).toContainText('(demo)');
  await judge.context().close();
  await page.context().close();
});

test('login: judge and admin, wrong password', async ({ browser }) => {
  const page = await newPage(browser);
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Log in to score' })).toBeVisible();
  await shot(page, '01-login-judge');

  await page.getByRole('button', { name: 'Admin', exact: true }).click();
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill('not-the-password');
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.locator('.error')).toBeVisible();
  await shot(page, '02-login-error');

  await page.getByLabel('Password').fill(adminPassword());
  await page.getByRole('button', { name: 'Log in' }).click();
  await page.waitForURL(/\/admin/);
  await page.context().close();
});

test('events: list, filter tabs, search, create an event', async ({ browser }) => {
  const page = await adminPage(browser);
  await page.goto('/admin/events');
  await expect(page.getByRole('link', { name: /\(demo\)/ })).toBeVisible();
  await shot(page, '03-events');

  await page.getByRole('button', { name: 'New event' }).click();
  await page.getByLabel('Event name').fill('Sample Pageant (e2e)');
  await page.getByLabel('Venue').fill('Town plaza');
  await shot(page, '04-events-new');
  await page.getByRole('button', { name: /^(Create|Save|Add)/ }).first().click();
  // Creating an event opens it.
  await page.waitForURL(/\/admin\/events\/\d+$/);
  await expect(page.getByText('Sample Pageant (e2e)').first()).toBeVisible();
  await page.getByRole('link', { name: 'All events' }).click();

  await page.getByLabel('Search events').fill('sample');
  await expect(page.getByRole('link', { name: /\(demo\)/ })).toHaveCount(0);
  await page.getByLabel('Search events').fill('');
  await page.getByRole('tab', { name: /Setting up/ }).click();
  await expect(page.getByText('Sample Pageant (e2e)').first()).toBeVisible();
  await page.context().close();
});

test('import: candidates from a CSV into the new event', async ({ browser }) => {
  const page = await adminPage(browser);
  const events = (await admin.call('/events')).data;
  const sample = events.find((e: any) => e.name === 'Sample Pageant (e2e)');
  await page.goto(`/admin/events/${sample.id}/candidates`);
  await page.getByRole('button', { name: 'Import' }).click();
  await expect(page.getByRole('heading', { name: 'Import candidates' })).toBeVisible();
  const csv = ['Number,Name', '1,Maria Santos', '2,Joy Villanueva', '3,Rica Ramos', '4,Lea Mendoza', '5,Kim Uy', '6,Ana Lim'].join('\n');
  await page.locator('input[type=file][accept*=csv]').setInputFiles({ name: 'candidates.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await expect(page.getByText('Joy Villanueva')).toBeVisible();
  await shot(page, '08-import-preview');
  await page.getByRole('button', { name: /^Import \d+/ }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Imported 6 new candidates' })).toBeVisible();
  await shot(page, '08b-import-done');
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('cell', { name: 'Rica Ramos' }).first()).toBeVisible();
  const list = (await admin.call(`/events/${sample.id}/candidates`)).data;
  expect(list.total).toBe(6);
  await page.context().close();
});

test('candidates: photos, search, group filter, pagination, add form', async ({ browser }) => {
  const page = await adminPage(browser);
  const first = (await admin.call(`/events/${eventId}/candidates?page=1&pageSize=20`)).data.items;

  // Photos: one through the page's own upload button, the rest through the API.
  const scratch = await page.context().newPage();
  const photos: Buffer[] = [];
  for (let i = 0; i < 20; i++) photos.push(await portrait(scratch, (i * 37) % 360));
  await scratch.close();
  for (let i = 1; i < first.length; i++) {
    const form = new FormData();
    form.append('picture', new Blob([photos[i]], { type: 'image/png' }), `p${i}.png`);
    expect((await admin.call(`/candidates/${first[i].id}/picture`, 'POST', undefined, form)).status).toBe(200);
  }
  await page.goto(`/admin/events/${eventId}/candidates`);
  await page.locator('input[type=file][accept*=image]').first().setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: photos[0] });
  await expect(page.locator('tbody tr').first().locator('img')).toBeVisible();
  await shot(page, '05-candidates');

  await page.getByLabel('Search candidates').fill('gonzaga');
  await expect(page.locator('tbody tr')).not.toHaveCount(20);
  await shot(page, '06-candidates-search');
  await page.getByLabel('Search candidates').fill('');

  const filter = page.getByLabel('Filter by group');
  await filter.selectOption({ label: (await filter.locator('option').nth(1).textContent())! });
  await expect(page.locator('tbody tr').first()).toBeVisible();
  await filter.selectOption({ index: 0 });

  await page.getByRole('button', { name: 'Next page' }).click();
  await expect(page.getByRole('cell', { name: '21', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Previous page' }).click();

  await page.getByRole('button', { name: 'Add candidate' }).click();
  await expect(page.getByRole('heading', { name: 'Add candidate' })).toBeVisible();
  await page.getByLabel('Full name').fill('New Candidate');
  await shot(page, '07-candidates-add');
  await page.getByRole('button', { name: 'Done' }).click();
  await page.context().close();
});

test('groups, categories and criteria, judges', async ({ browser }) => {
  const page = await adminPage(browser);
  await page.goto(`/admin/events/${eventId}/groups`);
  await expect(page.getByRole('heading', { name: 'House' })).toBeVisible();
  await shot(page, '09-groups');

  await page.goto(`/admin/events/${eventId}/categories`);
  await expect(page.getByRole('heading', { name: 'Production Number' })).toBeVisible();
  await shot(page, '10-rounds');

  await page.goto(`/admin/events/${eventId}/judges`);
  await expect(page.getByRole('checkbox', { name: 'Marites Uy scores Production Number' })).toBeChecked();
  await shot(page, '11-judges');
  await page.getByRole('button', { name: 'Add judge' }).click();
  await page.getByLabel('Name (also the username)').fill('Guest Judge');
  await shot(page, '12-judges-add');
  await page.getByRole('button', { name: 'Done' }).click();
  await page.context().close();
});

test('judging: score sheet, live standings and category finalization', async ({ browser }) => {
  const overview = await adminPage(browser);
  await overview.goto(`/admin/events/${eventId}`);
  const production = overview.getByRole('article').filter({ has: overview.getByRole('heading', { name: 'Production Number', exact: true }) });
  await expect(production.getByRole('heading', { name: 'Standings' })).toBeVisible();
  await overview.evaluate(() => ((window as any).__sameDocument = true));
  await shot(overview, '13-overview-open-round');

  const judge = await newPage(browser);
  await loginUi(judge, 'judge', 'Marites Uy', JUDGE_PASSWORD);
  await expect(judge.getByRole('heading', { name: 'Production Number' })).toBeVisible();
  await shot(judge, '14-judge-sheet-empty');

  // Type a few scores by hand, then fill the rest with the testing-mode shortcut.
  await judge.getByRole('spinbutton', { name: 'Stage presence for Andrea Abellana', exact: true }).fill('9');
  await judge.getByRole('spinbutton', { name: 'National costume for Andrea Abellana', exact: true }).fill('8');
  await judge.getByRole('spinbutton', { name: 'Poise and projection for Andrea Abellana', exact: true }).fill('10');
  await judge.getByRole('spinbutton', { name: 'Poise and projection for Andrea Abellana', exact: true }).blur();
  await expect(judge.getByRole('spinbutton', { name: 'Poise and projection for Andrea Abellana', exact: true })).toHaveValue('10');
  await shot(judge, '15-judge-sheet-typing');

  // The admin overview updates by itself, without reloading the page.
  await expect(overview.getByRole('heading', { name: 'Judge progress' })).toBeVisible();
  // The shortcut fills the page on screen, so page through the sheet.
  const next = judge.getByRole('button', { name: 'Next page' });
  for (;;) {
    await judge.keyboard.press('Shift+J');
    await expect(judge.locator('tbody input:placeholder-shown, tbody input[value=""]')).toHaveCount(0);
    if (!(await next.isEnabled())) break;
    await next.click();
    await expect(judge.locator('tbody[class=loading]')).toHaveCount(0);
  }
  await expect(judge.getByRole('button', { name: 'Submit Production Number' })).toBeEnabled();
  await shot(judge, '16-judge-sheet-filled');
  await judge.getByRole('button', { name: 'Submit Production Number' }).click();
  await expect(judge.getByText(/submitted/i).first()).toBeVisible();
  await shot(judge, '17-judge-submitted');

  for (const name of JUDGES.filter((n) => n !== 'Marites Uy')) await judgeScoresOpenRound(await Api.login('judge', name, JUDGE_PASSWORD));
  const close = overview.getByRole('button', { name: 'Finalize Production Number' });
  await expect(overview.locator('aside').getByText('Submitted', { exact: true })).toHaveCount(JUDGES.length);
  await expect(close).toBeEnabled();
  expect(await overview.evaluate(() => (window as any).__sameDocument)).toBe(true);
  await shot(overview, '18-overview-all-submitted');

  await close.click();
  await expect(overview.getByRole('button', { name: 'Reopen Production Number' })).toBeVisible();
  await overview.locator('.overview-program').getByRole('button', { name: /^One Minute Speech/ }).click();
  await expect(overview.getByRole('button', { name: 'Open One Minute Speech' })).toBeDisabled();
  await judge.context().close();
  await overview.context().close();
});

async function scoreCategory(name: string) {
  expect((await admin.call(`/categories/${roundId(name)}/open`, 'POST')).status).toBe(200);
  for (const judge of JUDGES) await judgeScoresOpenRound(await Api.login('judge', judge, JUDGE_PASSWORD));
  await closeRound(admin, roundId(name));
}

async function applyCut(source: string, destinations: string[], count: number, pairWinners = false) {
  const root = `/events/${eventId}/cuts`;
  const body = { name: `From ${source}`, sourceIds: [roundId(source)], targetIds: destinations.map(roundId),
    ...(pairWinners ? { method: 'PAIR_WINNERS' } : { method: 'RANKED', count, includeTies: true }),
  };
  const preview = await admin.call(root + '/preview', 'POST', body);
  expect(preview.status, JSON.stringify(preview.data)).toBe(200);
  expect((await admin.call(root, 'POST', { ...body, fingerprint: preview.data.fingerprint })).status).toBe(201);
}

test('advancement feeds separate categories, including pair voting', async ({ browser }) => {
  const production = await admin.call(`/categories/${roundId('Production Number')}/tabulation`);
  const firstCut = { name: 'Panel shortlist', method: 'MANUAL', sourceIds: [roundId('Production Number')],
    targetIds: [roundId('One Minute Speech')], candidateIds: production.data.standings.slice(0, 20).map((row: any) => row.candidateId) };
  const firstPreview = await admin.call(`/events/${eventId}/cuts/preview`, 'POST', firstCut);
  expect(firstPreview.status, JSON.stringify(firstPreview.data)).toBe(200);
  expect((await admin.call(`/events/${eventId}/cuts`, 'POST', { ...firstCut, fingerprint: firstPreview.data.fingerprint })).status).toBe(201);
  await scoreCategory('One Minute Speech');
  await applyCut('One Minute Speech', ['Gown Competition'], 10);
  await scoreCategory('Gown Competition');
  const finalists = await admin.call(`/categories/${roundId('Gown Competition')}/tabulation`);
  const roster = finalists.data.standings.slice(0, 10).map((row: any) => row.candidateId);
  const root = `/events/${eventId}/cuts`;
  const selection = { name: 'Debate field', method: 'MANUAL', sourceIds: [roundId('Gown Competition')], targetIds: [roundId('Deba Teh')], candidateIds: roster };
  const preview = await admin.call(root + '/preview', 'POST', selection);
  expect(preview.status, JSON.stringify(preview.data)).toBe(200);
  expect((await admin.call(root, 'POST', { ...selection, fingerprint: preview.data.fingerprint })).status).toBe(201);
  expect((await admin.call(`/categories/${roundId('Deba Teh')}/open`, 'POST')).status).toBe(200);
  const overview = await adminPage(browser);
  await overview.goto(`/admin/events/${eventId}`);
  const debate = overview.getByRole('article').filter({ has: overview.getByRole('heading', { name: 'Deba Teh', exact: true }) });
  await debate.getByLabel('Pair draw').selectOption({ label: 'Seed by Gown Competition' });
  await debate.getByRole('button', { name: 'Draw pairs' }).click();
  await expect(debate.getByRole('button', { name: 'Redraw pairs' })).toBeVisible();
  const judge = await newPage(browser);
  await loginUi(judge, 'judge', 'Marites Uy', JUDGE_PASSWORD);
  await expect(judge.getByRole('heading', { name: 'Deba Teh' })).toBeVisible();
  await shot(judge, '21-judge-pair-vote');
  for (const name of JUDGES) await judgeVotesOpenRound(await Api.login('judge', name, JUDGE_PASSWORD));
  await closeRound(admin, roundId('Deba Teh'));
  await applyCut('Deba Teh', ['Witty Questions'], 5, true);
  await scoreCategory('Witty Questions');
  await applyCut('Witty Questions', ['Final Question'], 3);
  await scoreCategory('Final Question');
  await overview.locator('.overview-program').getByRole('button', { name: /^Final Question/ }).click();
  await expect(overview.getByRole('button', { name: 'Reopen Final Question' })).toBeVisible();
  await judge.context().close();
  await overview.context().close();
});

test('reports: categories, ballots, candidates, judges, group filter and Excel', async ({ browser }) => {
  const page = await adminPage(browser);
  await page.goto(`/admin/events/${eventId}/reports`);
  await expect(page.getByRole('heading', { name: 'Production Number ranking', level: 2 })).toBeVisible();
  await expect(page.locator('table tbody tr').first()).toBeVisible();
  // Phone-only lines stay hidden on a desktop.
  await shot(page, '25-report-overall');

  // On paper: the letterhead with the logo, organization, event, date and venue.
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('.print-brand')).toBeVisible();
  await expect(page.locator('.print-brand')).toContainText(savedBranding.organization ?? savedBranding.appName);
  await shot(page, '25b-report-printed');
  await page.emulateMedia({ media: 'screen' });

  const views: [string, string, string | null][] = [
    ['Ballot breakdown', '26-report-round', null],
    ['By candidate', '27-report-candidate', 'Candidate'],
    ['By judge', '28-report-judge', 'Judge'],
  ];
  for (const [tab, file, pick] of views) {
    await page.getByRole('tab', { name: tab }).click();
    await expect(page.getByRole('tab', { name: tab })).toHaveAttribute('aria-selected', 'true');
    if (pick) await page.getByRole('combobox', { name: pick, exact: true }).selectOption({ index: 1 });
    await expect(page.locator('table tbody tr').first()).toBeVisible();
    await shot(page, file);
  }

  await page.getByRole('tab', { name: 'By category' }).click();
  const rows = page.locator('table tbody tr');
  await expect(rows).toHaveCount(60);
  const allRows = await rows.count();
  await page.getByLabel('Split by group').selectOption({ label: 'Red House only' });
  await expect.poll(() => rows.count()).toBeLessThan(allRows);
  await shot(page, '29-report-split-by-group');

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download Excel' }).click();
  expect((await download).suggestedFilename()).toMatch(/\.xlsx$/);
  await page.context().close();
});

test('phone and tablet layouts', async ({ browser }) => {
  const phone = await adminPage(browser, { width: 390, height: 844, mobile: true });
  await phone.goto(`/admin/events/${eventId}/reports`);
  await expect(phone.locator('table tbody tr').first()).toBeVisible();
  await shot(phone, '30-phone-report');
  // Ranking tables fit the phone; no column pushes the page sideways.
  expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  const phoneViews: [string, string, string | null][] = [
    ['Ballot breakdown', '30b-phone-report-round', null],
    ['By candidate', '30c-phone-report-candidate', 'Candidate'],
    ['By judge', '30d-phone-report-judge', 'Judge'],
  ];
  for (const [tab, file, pick] of phoneViews) {
    await phone.getByRole('tab', { name: tab }).click();
    if (pick) await phone.getByRole('combobox', { name: pick, exact: true }).selectOption({ index: 1 });
    await expect(phone.locator('table tbody tr').first()).toBeVisible();
    await shot(phone, file);
    // Wide score grids scroll inside their box, never the page.
    expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  }

  // Printing keeps every column, even though A4 is narrower than the phone breakpoint.
  await phone.getByRole('tab', { name: 'By category' }).click();
  await phone.emulateMedia({ media: 'print' });
  await expect(phone.getByRole('columnheader', { name: 'Candidate', exact: true })).toBeVisible();
  await phone.emulateMedia({ media: 'screen' });

  await phone.getByRole('button', { name: 'Open menu' }).click();
  await shot(phone, '31-phone-menu');
  await phone.context().close();

  // A judge on a tablet: reopen the first round as a fresh test so there is a sheet to show.
  const tablet = await newPage(browser, { width: 820, height: 1180, mobile: true });
  await loginUi(tablet, 'judge', 'Jun Tiu', JUDGE_PASSWORD);
  await shot(tablet, '32-tablet-judge-no-round');
  await tablet.context().close();
});

test.afterEach(() => {
  const errors = pageErrors.splice(0);
  expect(errors, 'script errors in the app').toEqual([]);
});
