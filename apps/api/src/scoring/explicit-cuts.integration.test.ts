import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';

test('categories run independently and a named cut atomically feeds multiple later categories', { skip: !process.env.TEST_DATABASE_URL }, async () => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL!;
  process.env.JWT_SECRET = 'integration-test-secret-not-for-production';
  const [{ createApp }, { prisma }, { signToken }] = await Promise.all([import('../app'), import('../lib/prisma'), import('../middleware/auth')]);
  const server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected TCP address');
  const admin = signToken({ id: 1, role: 'admin', name: 'Tabulator' });
  async function call(path: string, method = 'GET', body?: object, token = admin, status = 200) {
    const res = await fetch(`http://127.0.0.1:${address!.port}/api${path}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json();
    assert.equal(res.status, status, JSON.stringify(data));
    return data;
  }
  let eventId: number | undefined;
  try {
    const event = await call('/events', 'POST', { name: 'Independent categories' }, admin, 201);
    eventId = event.id;
    await prisma.event.update({ where: { id: event.id }, data: { status: 'ACTIVE' } });
    const candidates = [];
    for (let number = 1; number <= 4; number++) candidates.push(await prisma.candidate.create({ data: { eventId: event.id, name: 'Candidate ' + number, number } }));
    const root = `/events/${event.id}`;
    const categories = [];
    for (const [name, kind] of [['Opening', 'SCORED'], ['Costume', 'SCORED'], ['Gown', 'SCORED'], ['Debate', 'PAIR_VOTE']]) {
      categories.push(await call(root + '/categories', 'POST', { name, kind, rosterMode: ['Gown', 'Debate'].includes(name) ? 'CUT' : 'ALL' }, admin, 201));
    }
    const [opening, costume, gown, debate] = categories;
    const blockers = async () => Object.fromEntries((await call(root + '/categories')).map((c: { id: number; openBlocker: string | null }) => [c.id, c.openBlocker]));
    assert.equal((await blockers())[opening.id], 'JUDGES');
    assert.equal((await blockers())[gown.id], 'CUT');

    const judge = await call(root + '/judges', 'POST', { name: 'Judge', password: 'testing', categoryIds: categories.map(c => c.id) }, admin, 201);
    assert.equal((await blockers())[opening.id], 'CRITERIA');
    const jt = signToken({ id: judge.id, role: 'judge', name: judge.name, eventId: event.id });
    const cut = { name: 'Top two', sourceIds: [opening.id, costume.id], targetIds: [gown.id, debate.id], count: 2, method: 'RANKED' };
    const sourceStandings = (sourceIds: number[]) => root + '/cuts/source-standings?sourceIds=' + sourceIds.join(',');
    for (const c of [opening, costume]) {
      c.criterion = await call(`/categories/${c.id}/criteria`, 'POST', { name: 'Overall', minPoints: 0, maxPoints: 10 }, admin, 201);
      await call(`/categories/${c.id}/open`, 'POST');
    }
    assert.equal((await call('/judge/sheet', 'GET', undefined, jt)).categories.length, 2);
    await call(sourceStandings([opening.id]), 'GET', undefined, jt, 403);
    await call(sourceStandings([opening.id]), 'GET', undefined, admin, 409);
    await call(sourceStandings([opening.id, opening.id]), 'GET', undefined, admin, 400);
    await call(`/rounds/${opening.id}/close`, 'POST', {}, admin, 404);
    await call(`/categories/${gown.id}/open`, 'POST', {}, admin, 409);
    await call(`/categories/${opening.id}/criteria`, 'POST', { name: 'Unexpected', minPoints: 0, maxPoints: 10 }, admin, 409);
    await call(root + '/cuts', 'POST', cut, admin, 409);
    await call(`/categories/${opening.id}/close`, 'POST', {}, admin, 409);
    for (const c of [opening, costume]) {
      const scores = candidates.map((candidate, i) => ({ candidateId: candidate.id, criterionId: c.criterion.id, points: (c === opening ? [10, 9, 8, 8] : [10, 8, 9, 9])[i] }));
      await call('/judge/scores', 'PUT', { categoryId: c.id, scores }, jt);
      await call(`/judge/categories/${c.id}/submit`, 'POST', {}, jt);
      await call(`/categories/${c.id}/close`, 'POST');
    }
    assert.equal(await prisma.roundEntry.count({ where: { roundId: gown.id } }), 0);
    await call(root + '/cuts', 'POST', cut, admin, 409);
    const preview = await call(root + '/cuts/preview', 'POST', { ...cut, includeTies: true });
    assert.equal(preview.roster.length, 4);
    assert.equal(await prisma.roundEntry.count({ where: { roundId: gown.id } }), 0);
    await call(root + '/cuts', 'POST', { ...cut, count: 1 }, admin, 409);
    await call(root + '/cuts', 'POST', { ...cut, includeTies: true, fingerprint: 'stale-preview' }, admin, 409);
    const result = await call(root + '/cuts', 'POST', { ...cut, includeTies: true, fingerprint: preview.fingerprint }, admin, 201);
    assert.equal(result.roster.length, 4);
    await call(root + '/cuts', 'POST', { ...cut, includeTies: true }, admin, 409);
    await call(`/categories/${opening.id}/reopen`, 'POST', {}, admin, 409);
    const ids = candidates.map(c => c.id);
    for (const c of [gown, debate]) assert.deepEqual((await prisma.roundEntry.findMany({ where: { roundId: c.id }, orderBy: { candidateId: 'asc' } })).map(e => e.candidateId), ids);
    const replacement = { ...cut, name: 'Corrected shortlist', includeTies: true, replacesId: result.id, reason: 'Organizer corrected the cut name' };
    const replacementPreview = await call(root + '/cuts/preview', 'POST', replacement);
    const saved = await call(root + '/cuts', 'POST', { ...replacement, fingerprint: replacementPreview.fingerprint }, admin, 201);
    assert.equal(saved.replacesId, result.id);
    assert.ok((await prisma.advancementCut.findUniqueOrThrow({ where: { id: result.id } })).voidedAt);
    const second = await call(root + '/judges', 'POST', { name: 'Pair judge', password: 'testing', categoryIds: [debate.id] }, admin, 201);
    const secondToken = signToken({ id: second.id, role: 'judge', name: second.name, eventId: event.id });
    await call(`/categories/${debate.id}/open`, 'POST');
    await call(root + `/cuts/${saved.id}/void`, 'POST', { reason: 'Too late' }, admin, 409);
    await call(`/categories/${debate.id}/draw-pairs`, 'POST');
    const pairs = (await call(`/categories/${debate.id}/tabulation`)).pairs;
    const other = await call(root + '/judges', 'POST', { name: 'Unassigned', password: 'testing' }, admin, 201);
    const outsider = signToken({ id: other.id, role: 'judge', name: other.name, eventId: event.id });
    assert.equal((await call('/judge/sheet', 'GET', undefined, outsider)).pairRounds.length, 0);
    await call('/judge/votes', 'PUT', { pairId: pairs[0].id, winnerId: pairs[0].a.id }, outsider, 404);
    for (const p of pairs) await call('/judge/votes', 'PUT', { pairId: p.id, winnerId: p.a.id }, jt);
    await call(`/judge/categories/${debate.id}/submit-votes`, 'POST', {}, jt);
    for (const [i, pair] of pairs.entries()) await call('/judge/votes', 'PUT', { pairId: pair.id, winnerId: i === 0 ? pair.b.id : pair.a.id }, secondToken);
    await call(`/judge/categories/${debate.id}/submit-votes`, 'POST', {}, secondToken);
    const tied = await call(`/categories/${debate.id}/close`, 'POST', {}, admin, 409);
    assert.match(tied.error, /tied pairs/);
    await call(`/categories/${debate.id}/unlock`, 'POST', { judgeId: second.id });
    await call('/judge/votes', 'PUT', { pairId: pairs[0].id, winnerId: pairs[0].a.id }, secondToken);
    await call(`/judge/categories/${debate.id}/submit-votes`, 'POST', {}, secondToken);
    await call(`/categories/${debate.id}/close`, 'POST');
    const later = await call(root + '/categories', 'POST', { name: 'Final', rosterMode: 'CUT' }, admin, 201);
    await call(root + '/cuts/preview', 'POST', { ...cut, sourceIds: [debate.id], targetIds: [later.id], count: 1 }, admin, 409);
    const pairCut = { name: 'Winners', method: 'PAIR_WINNERS', sourceIds: [debate.id], targetIds: [later.id] };
    const pairPreview = await call(root + '/cuts/preview', 'POST', pairCut);
    assert.deepEqual(pairPreview.roster.map((c: { id: number }) => c.id).sort(), pairs.map((p: { a: { id: number } }) => p.a.id).sort());
    const pairResult = await call(root + '/cuts', 'POST', { ...pairCut, fingerprint: pairPreview.fingerprint }, admin, 201);
    await call(root + `/cuts/${pairResult.id}/void`, 'POST', { reason: 'Rehearsal correction' });
    assert.equal(await prisma.roundEntry.count({ where: { roundId: later.id } }), 0);
    const manualCut = { name: 'Concurrent manual selection', method: 'MANUAL', sourceIds: [debate.id], candidateIds: [ids[0]], targetIds: [later.id] };
    const context = await call(sourceStandings([opening.id, debate.id]));
    assert.equal(context[0].kind, 'SCORED');
    assert.deepEqual(context[0].results.find((row: { candidateId: number }) => row.candidateId === ids[2]), {
      candidateId: ids[2], rank: 3, score: '80',
    });
    assert.equal(context[1].kind, 'PAIR_VOTE');
    assert.deepEqual(context[1].results.find((row: { candidateId: number }) => row.candidateId === pairs[0].b.id), {
      candidateId: pairs[0].b.id, won: false, votesFor: 0, votesAgainst: 2,
    });
    await call('/events/2147483647/cuts/source-standings?sourceIds=' + opening.id, 'GET', undefined, admin, 409);
    const manualPreview = await call(root + '/cuts/preview', 'POST', manualCut);
    const twoRequests = { ...manualCut, fingerprint: manualPreview.fingerprint };
    const submissions = await Promise.all([0, 1].map(() => fetch(`http://127.0.0.1:${address.port}/api${root}/cuts`, {
      method: 'POST', headers: { Authorization: `Bearer ${admin}`, 'Content-Type': 'application/json' }, body: JSON.stringify(twoRequests),
    })));
    assert.deepEqual(submissions.map(s => s.status).sort(), [201, 409]);
    const ballots = await call(`/categories/${opening.id}/report`);
    assert.deepEqual(ballots.rows.map((r: { score: number }) => r.score), [100, 90, 80, 80]);
  } finally {
    if (eventId) await prisma.event.delete({ where: { id: eventId } });
    await new Promise<void>(resolve => server.close(() => resolve()));
    await prisma.$disconnect();
  }
});
