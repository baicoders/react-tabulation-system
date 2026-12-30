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
      candidateId: ids[2], rank: 3, score: '80', isWithdrawn: false,
    });
    assert.equal(context[1].kind, 'PAIR_VOTE');
    assert.deepEqual(context[1].results.find((row: { candidateId: number }) => row.candidateId === pairs[0].b.id), {
      candidateId: pairs[0].b.id, won: false, votesFor: 0, votesAgainst: 2, isWithdrawn: false,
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

    const withdraw = (candidateId: number, isWithdrawn = true, status = 200) =>
      call(`/candidates/${candidateId}/withdrawal`, 'POST', { isWithdrawn, reason: 'Withdrew during rehearsal' }, admin, status);
    const extra = await call(root + '/categories', 'POST', { name: 'Live ballot' }, admin, 201);
    const extraPair = await call(root + '/categories', 'POST', { name: 'Live pairs', kind: 'PAIR_VOTE' }, admin, 201);
    const pendingPair = await call(root + '/categories', 'POST', { name: 'Pending pairs', kind: 'PAIR_VOTE', rosterMode: 'CUT' }, admin, 201);
    const sibling = await call(root + '/categories', 'POST', { name: 'Started destination', rosterMode: 'CUT' }, admin, 201);
    const oddDraws = [];
    for (const name of ['Random draw', 'Ranked draw'])
      oddDraws.push(await call(root + '/categories', 'POST', { name, kind: 'PAIR_VOTE' }, admin, 201));
    const pendingScored = await call(root + '/categories', 'POST', { name: 'Pending selected field' }, admin, 201);
    await call(`/categories/${pendingScored.id}/roster`, 'PUT', { mode: 'SELECTED', candidateIds: ids.slice(0, 2) });
    await prisma.judgeCategory.createMany({ data: [extra, extraPair, pendingPair, sibling, ...oddDraws].map(category => ({ categoryId: category.id, judgeId: judge.id })) });
    const criterion = await call(`/categories/${extra.id}/criteria`, 'POST', { name: 'Overall', minPoints: 0, maxPoints: 10 }, admin, 201);
    await call(`/categories/${sibling.id}/criteria`, 'POST', { name: 'Overall', minPoints: 0, maxPoints: 10 }, admin, 201);
    const shared = { name: 'Shared field', method: 'MANUAL', sourceIds: [opening.id], targetIds: [pendingPair.id, sibling.id], candidateIds: ids.slice(0, 2) };
    const sharedPreview = await call(root + '/cuts/preview', 'POST', shared);
    const applied = await call(root + '/cuts', 'POST', { ...shared, fingerprint: sharedPreview.fingerprint }, admin, 201);
    await call(`/categories/${sibling.id}/open`, 'POST');
    await call(`/categories/${extra.id}/open`, 'POST');
    await call(`/categories/${extraPair.id}/open`, 'POST');
    for (const category of oddDraws) await call(`/categories/${category.id}/open`, 'POST');
    await call(`/categories/${extraPair.id}/close`, 'POST', {}, admin, 409);
    await call(`/categories/${extraPair.id}/draw-pairs`, 'POST');
    const livePairs = (await call(`/categories/${extraPair.id}/tabulation`)).pairs;
    const existing = livePairs.find((pair: { a: { id: number }; b: { id: number } }) => [pair.a.id, pair.b.id].includes(ids[0]));
    const points = (candidateId: number, value: number) => ({ candidateId, criterionId: criterion.id, points: value });
    await call('/judge/scores', 'PUT', { categoryId: extra.id, scores: [points(ids[0], 5)] }, jt);
    await call('/judge/votes', 'PUT', { pairId: existing.id, winnerId: ids[0] }, jt);
    const historicalEntries = await prisma.roundEntry.findMany({ where: { roundId: opening.id }, orderBy: { candidateId: 'asc' } });
    const raceTarget = await call(root + '/categories', 'POST', { name: 'Preview race target', rosterMode: 'CUT' }, admin, 201);
    const raceCut = { name: 'Preview before withdrawal', method: 'RANKED', sourceIds: [opening.id], targetIds: [raceTarget.id], count: 1 };
    const racePreview = await call(root + '/cuts/preview', 'POST', raceCut);
    async function waitForQueuedLocks(mode: 'UPDATE' | 'SHARE', minimum: number) {
      for (let attempt = 0; attempt < 100; attempt++) {
        const [result] = await prisma.$queryRaw<{ waiting: number }[]>`
          SELECT count(*)::integer AS waiting FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
            AND query LIKE ${'%FROM "Event"%FOR ' + mode + '%'}
        `;
        if (result.waiting >= minimum) return;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      assert.fail(`Expected ${minimum} queued event ${mode} locks`);
    }
    // Hold the event row until PostgreSQL confirms that competing requests have queued.
    async function queuedWithdrawal(candidateId: number, enqueue: (requests: Promise<unknown>[]) => Promise<void>) {
      let unlock!: () => void;
      let locked!: () => void;
      const release = new Promise<void>(resolve => { unlock = resolve; });
      const acquired = new Promise<void>(resolve => { locked = resolve; });
      const gate = prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "Event" WHERE id = ${event.id} FOR UPDATE`;
        locked();
        await release;
      }, { timeout: 15000 });
      await acquired;
      const requests: Promise<unknown>[] = [withdraw(candidateId)];
      try {
        await waitForQueuedLocks('UPDATE', 1);
        await enqueue(requests);
      } finally {
        unlock();
        await gate;
        await Promise.all(requests);
      }
    }
    await queuedWithdrawal(ids[0], async requests => {
      requests.push(call('/judge/scores', 'PUT', { categoryId: extra.id, scores: [points(ids[0], 10)] }, jt, 409));
      requests.push(call('/judge/votes', 'PUT', { pairId: existing.id, winnerId: ids[0] }, jt, 409));
      requests.push(call('/judge/categories/' + extra.id + '/submit', 'POST', {}, jt, 409));
      requests.push(call('/judge/categories/' + extraPair.id + '/submit-votes', 'POST', {}, jt, 409));
      await waitForQueuedLocks('SHARE', 4);
      requests.push(call(`/categories/${extra.id}/close`, 'POST', {}, admin, 409));
      requests.push(call(root + '/cuts', 'POST', { ...raceCut, fingerprint: racePreview.fingerprint }, admin, 409));
      await waitForQueuedLocks('UPDATE', 3);
    });
    await withdraw(ids[0], false, 409);
    for (const [index, category] of oddDraws.entries()) {
      const path = `/categories/${category.id}`;
      await call(path + '/close', 'POST', {}, admin, 409);
      await call(path + '/draw-pairs', 'POST', index === 0 ? { method: 'RANDOM' } : { method: 'RANKED', sourceCategoryId: opening.id });
      const odd = await call(path + '/tabulation');
      assert.equal(odd.drawn, true);
      assert.equal(odd.pairs.length, 1);
      assert.equal(odd.unmatched.length, 1);
      assert.notEqual(odd.unmatched[0].id, ids[0]);
      if (index === 1) assert.equal(odd.unmatched[0].id, ids[2]);
    }
    const mixed = await call('/judge/scores', 'PUT', { categoryId: extra.id, scores: [points(ids[0], 10), points(ids[1], 10)] }, jt, 409);
    assert.deepEqual(mixed.withdrawnCandidateIds, [ids[0]]);
    const retained = await prisma.score.findMany({ where: { criterionId: criterion.id } });
    assert.deepEqual(retained.map(score => [score.candidateId, Number(score.points), score.status]), [[ids[0], 5, 'DRAFT']]);
    await call('/judge/categories/' + extra.id + '/submit', 'POST', {}, jt, 409);
    await call('/judge/votes', 'PUT', { pairId: existing.id, winnerId: ids[0] }, jt, 409);
    await call(`/categories/${extraPair.id}/draw-pairs`, 'POST', {}, admin, 409);
    await call(`/categories/${pendingPair.id}/open`, 'POST', {}, admin, 409);
    const correction = `/categories/${pendingPair.id}/destination-correction`;
    const snapshot = await call(correction);
    const patch = { candidateIds: [ids[1], ids[2]], fingerprint: snapshot.fingerprint, reason: 'Restore an even pair field' };
    await queuedWithdrawal(ids[3], async requests => {
      requests.push(call(correction, 'PUT', patch, admin, 409));
      await waitForQueuedLocks('UPDATE', 2);
    });
    const current = await call(correction);
    assert.deepEqual(current.roster, snapshot.roster);
    assert.notEqual(current.fingerprint, snapshot.fingerprint);
    const siblingBefore = await prisma.roundEntry.findMany({ where: { roundId: sibling.id } });
    await call(correction, 'PUT', { ...patch, fingerprint: current.fingerprint });
    assert.deepEqual(await prisma.roundEntry.findMany({ where: { roundId: sibling.id } }), siblingBefore);
    assert.deepEqual(await call(root + '/cuts').then(rows => rows.find((row: { id: number }) => row.id === applied.id)), applied);
    await call(`/categories/${pendingPair.id}/open`, 'POST');
    const winnerTarget = await call(root + '/categories', 'POST', { name: 'Later winners', rosterMode: 'CUT' }, admin, 201);
    const ranked = await call(root + '/cuts/preview', 'POST', { ...cut, count: 1, sourceIds: [opening.id], targetIds: [winnerTarget.id] });
    assert.equal(ranked.roster[0].id, ids[1]);
    for (const candidateId of ids.slice(1, 3)) await withdraw(candidateId);
    await call(`/categories/${extra.id}/close`, 'POST');
    await call(`/categories/${extraPair.id}/close`, 'POST');
    for (const category of oddDraws) await call(`/categories/${category.id}/close`, 'POST');
    await call(`/categories/${sibling.id}/close`, 'POST');
    await call(`/categories/${pendingPair.id}/close`, 'POST', {}, admin, 409);
    await call(`/categories/${pendingPair.id}/draw-pairs`, 'POST');
    await call(`/categories/${pendingPair.id}/close`, 'POST');
    await call(root + '/cuts/preview', 'POST', { ...pairCut, sourceIds: [extraPair.id], targetIds: [winnerTarget.id] }, admin, 409);
    const pendingEntry = () => prisma.roundEntry.findUniqueOrThrow({
      where: { roundId_candidateId: { roundId: pendingScored.id, candidateId: ids[0] } },
    });
    assert.equal((await pendingEntry()).isWithdrawn, true);
    await withdraw(ids[0], false);
    assert.equal((await pendingEntry()).isWithdrawn, false);
    await withdraw(ids[0]);
    assert.equal((await pendingEntry()).isWithdrawn, true);
    await call(`/categories/${extra.id}/reopen`, 'POST');
    assert.equal((await call('/judge/sheet', 'GET', undefined, jt)).categories.find((category: { id: number }) => category.id === extra.id).required, 0);
    await call(`/categories/${extra.id}/close`, 'POST');
    assert.equal(await prisma.pairVote.count({ where: { pairId: existing.id, winnerId: ids[0] } }), 1);
    assert.deepEqual(await prisma.score.findMany({ where: { criterionId: criterion.id } }), retained);
    assert.deepEqual(await prisma.roundEntry.findMany({ where: { roundId: opening.id }, orderBy: { candidateId: 'asc' } }), historicalEntries);
  } finally {
    if (eventId) await prisma.event.delete({ where: { id: eventId } });
    await new Promise<void>(resolve => server.close(() => resolve()));
    await prisma.$disconnect();
  }
});
