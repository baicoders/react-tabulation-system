import { createHash, randomInt } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import { CategoryActionError, lockEvent } from '../lib/category-lifecycle';
import { prisma } from '../lib/prisma';
import { publish } from '../lib/live';
import { tabulateRound } from '../lib/tabulate';
import { requireRole } from '../middleware/auth';

export const eventCategories = Router();
const admin = requireRole('admin');
const id = z.coerce.number().int().positive();
const name = z.string().trim().min(1).max(200);
const ids = z.array(z.number().int().positive()).nonempty().refine(v => new Set(v).size === v.length, 'Choose each item once.');
type Tx = Prisma.TransactionClient;

const includeRubric = {
  categories: { include: { criteria: { orderBy: { order: 'asc' as const } }, judges: true } },
  entries: { select: { candidateId: true, isWithdrawn: true } },
  fieldCut: { select: { id: true, name: true, targets: { select: { status: true } } } }, _count: { select: { entries: { where: { isWithdrawn: false } } } },
};
type CategoryRow = Prisma.RoundGetPayload<{ include: typeof includeRubric }>;
const openingMessages = {
  CUT: 'Apply a cut before opening this category.',
  JUDGES: 'Assign at least one judge first.',
  CRITERIA: 'Add a criterion first.',
  WEIGHTS: 'Set all criterion weights to total 100%, or leave every weight blank.',
  EMPTY: 'Choose a nonempty field.',
  ODD: 'Pair voting requires an even number of candidates.',
} as const;

function openingBlocker(row: CategoryRow, size: number): keyof typeof openingMessages | null {
  if (row.status !== 'PENDING') return null;
  if (row.rosterMode === 'CUT' && !row.fieldCutId) return 'CUT';
  const [rubric] = row.categories;
  if (!rubric.judges.length) return 'JUDGES';
  if (row.kind === 'SCORED') {
    if (!rubric.criteria.length) return 'CRITERIA';
    const weights = rubric.criteria.map(c => c.weight);
    if (weights.some(w => w !== null) && (weights.some(w => w === null) ||
      !weights.reduce<Prisma.Decimal>((sum, w) => sum.plus(w ?? 0), new Prisma.Decimal(0)).equals(100))) return 'WEIGHTS';
  }
  if (!size) return 'EMPTY';
  if (row.kind === 'PAIR_VOTE' && size % 2) return 'ODD';
  return null;
}

function categoryDto(row: CategoryRow, eventCandidates: number) {
  const [rubric] = row.categories;
  return { id: row.id, eventId: row.eventId, name: row.name, order: row.order, kind: row.kind, status: row.status,
    rosterMode: row.rosterMode, candidateIds: row.entries.map(e => e.candidateId), criteria: rubric.criteria, judgeIds: rubric.judges.map(j => j.judgeId),
    fieldCut: row.fieldCut && { id: row.fieldCut.id, name: row.fieldCut.name },
    destinationCorrectionAvailable: row.fieldCut?.targets.some(target => target.status !== 'PENDING') && row.entries.some(entry => entry.isWithdrawn) &&
      ['EMPTY', 'ODD'].includes(openingBlocker(row, row._count.entries) ?? ''),
    withdrawnCandidateIds: row.entries.filter(entry => entry.isWithdrawn).map(entry => entry.candidateId), openBlocker: openingBlocker(row, row.rosterMode === 'ALL' ? eventCandidates : row._count.entries), entries: row._count.entries, dropExtremes: row.dropExtremes };
}

eventCategories.get('/events/:eventId/categories', admin, async (req, res) => {
  const eventId = id.parse(req.params.eventId);
  const [rows, count, corrections] = await Promise.all([
    prisma.round.findMany({ where: { eventId }, orderBy: { order: 'asc' }, include: includeRubric }),
    prisma.candidate.count({ where: { eventId, isWithdrawn: false } }),
    prisma.auditLog.findMany({ where: { eventId, action: 'cut.destination.correct' }, select: { details: true } }),
  ]);
  const corrected = new Set(corrections.map(({ details }) => details as { categoryId: number; cutId: number } | null)
    .filter(details => details !== null).map(details => `${details.categoryId}:${details.cutId}`));
  res.json(rows.map(row => ({ ...categoryDto(row, count), destinationCorrected: corrected.has(`${row.id}:${row.fieldCutId}`) })));
});

eventCategories.post('/events/:eventId/categories', admin, async (req, res) => {
  const eventId = id.parse(req.params.eventId);
  const data = z.object({ name, kind: z.enum(['SCORED', 'PAIR_VOTE']).default('SCORED'), dropExtremes: z.boolean().default(false), rosterMode: z.enum(['ALL', 'CUT']).default('ALL') }).parse(req.body);
  const row = await prisma.$transaction(async tx => {
    await lockEvent(tx, eventId);
    const last = await tx.round.aggregate({ where: { eventId }, _max: { order: true } });
    const category = await tx.round.create({ data: { ...data, eventId, order: (last._max.order ?? 0) + 1 } });
    await tx.category.create({ data: { id: category.id, roundId: category.id, name: data.name } });
    return tx.round.findUniqueOrThrow({ where: { id: category.id }, include: includeRubric });
  });
  publish(eventId, { type: 'round', roundId: row.id });
  res.status(201).json(categoryDto(row, await prisma.candidate.count({ where: { eventId, isWithdrawn: false } })));
});

eventCategories.get('/categories/:id/tabulation', admin, async (req, res) => {
  res.json(await tabulateRound(id.parse(req.params.id)));
});

eventCategories.put('/categories/:id/roster', admin, async (req, res) => {
  const categoryId = id.parse(req.params.id);
  const roster = z.discriminatedUnion('mode', [
    z.object({ mode: z.literal('ALL') }),
    z.object({ mode: z.literal('SELECTED'), candidateIds: ids }),
    z.object({ mode: z.literal('CUT') }),
  ]).parse(req.body);
  const category = await prisma.round.findUnique({ where: { id: categoryId }, select: { eventId: true } });
  if (!category) throw new CategoryActionError('Category not found.', 404);
  const { eventId } = category;
  await prisma.$transaction(async tx => {
    await lockEvent(tx, eventId);
    const row = await tx.round.findUniqueOrThrow({ where: { id: categoryId } });
    if (row.status !== 'PENDING' || row.fieldCutId) throw new CategoryActionError('Edit the roster before opening or assigning a cut.');
    const candidateIds = roster.mode === 'SELECTED' ? roster.candidateIds : [];
    if (await tx.candidate.count({ where: { eventId, isWithdrawn: false, id: { in: candidateIds } } }) !== candidateIds.length)
      throw new CategoryActionError('Choose candidates from this event.', 400);
    if (row.kind === 'PAIR_VOTE' && candidateIds.length % 2)
      throw new CategoryActionError('A pair-vote category needs an even number of candidates.');
    await tx.roundEntry.deleteMany({ where: { roundId: categoryId } });
    if (candidateIds.length) await tx.roundEntry.createMany({ data: candidateIds.map(candidateId => ({ roundId: categoryId, candidateId })) });
    await tx.round.update({ where: { id: categoryId }, data: { rosterMode: roster.mode } });
    await tx.auditLog.create({ data: { eventId, actor: req.user!.name, action: 'category.roster', details: { categoryId, ...roster } } });
  });
  publish(eventId, { type: 'round', roundId: categoryId });
  res.json({ ok: true });
});

eventCategories.delete('/categories/:id', admin, async (req, res) => {
  const categoryId = id.parse(req.params.id);
  const category = await prisma.round.findUnique({ where: { id: categoryId }, select: { eventId: true } });
  if (!category) throw new CategoryActionError('Category not found.', 404);
  const { eventId } = category;
  await prisma.$transaction(async tx => {
    await lockEvent(tx, eventId);
    const result = await tx.round.deleteMany({ where: { id: categoryId, status: 'PENDING', fieldCutId: null, categories: { none: { criteria: { some: { scores: { some: {} } } } } } } });
    if (!result.count) throw new CategoryActionError('Only an unstarted category without a cut or ballots can be removed.');
  });
  publish(eventId, { type: 'round' });
  res.status(204).end();
});

eventCategories.post('/categories/:id/:action(open|close|reopen|unlock|clear-rehearsal|draw-pairs)', admin, async (req, res) => {
  const categoryId = id.parse(req.params.id);
  const action = req.params.action;
  const category = await prisma.round.findUnique({ where: { id: categoryId }, select: { eventId: true } });
  if (!category) throw new CategoryActionError('Category not found.', 404);
  const { eventId } = category;
  await prisma.$transaction(async tx => {
    const event = await lockEvent(tx, eventId);
    const row = await tx.round.findUniqueOrThrow({ where: { id: categoryId }, include: includeRubric });
    if (['unlock', 'clear-rehearsal', 'draw-pairs'].includes(action)) {
      if (row.status !== 'OPEN') throw new CategoryActionError('Open this category before changing its ballots.');
      const [rubric] = row.categories;
      if (action === 'draw-pairs') {
        if (row.kind !== 'PAIR_VOTE' || await tx.pair.count({ where: { roundId: row.id, OR: [{ voidedAt: { not: null } }, { votes: { some: {} } }] } }))
          throw new CategoryActionError('Pairs can be redrawn only before voting and before any pair is voided.');
        const draw = z.discriminatedUnion('method', [
          z.object({ method: z.literal('RANDOM') }),
          z.object({ method: z.literal('RANKED'), sourceCategoryId: id }),
        ]).parse(req.body?.method ? req.body : { method: 'RANDOM' });
        let entries = await tx.roundEntry.findMany({ where: { roundId: row.id, isWithdrawn: false }, orderBy: { candidateId: 'asc' } });
        if (draw.method === 'RANDOM') {
          for (let i = entries.length - 1; i > 0; i--) {
            const j = randomInt(i + 1);
            [entries[i], entries[j]] = [entries[j], entries[i]];
          }
        } else if (entries.length >= 2) {
          const source = await tx.round.findFirst({ where: { id: draw.sourceCategoryId, eventId, status: 'CLOSED', kind: 'SCORED' }, include: { entries: { include: { candidate: { select: { number: true } } } } } });
          const ranking = new Map(source?.entries.map(e => [e.candidateId, e]));
          if (!entries.every(e => ranking.get(e.candidateId)?.rank != null))
            throw new CategoryActionError('Choose a finalized category that ranked every candidate in this field.');
          entries.sort((a, b) => {
            const first = ranking.get(a.candidateId)!;
            const second = ranking.get(b.candidateId)!;
            return first.rank! - second.rank! || first.candidate.number - second.candidate.number;
          });
          const half = Math.floor(entries.length / 2);
          entries = entries.slice(0, half).flatMap((e, i) => [e, entries[entries.length - 1 - i]]);
        }
        await tx.pair.deleteMany({ where: { roundId: row.id } });
        await tx.pair.createMany({ data: Array.from({ length: Math.floor(entries.length / 2) }, (_, i) => ({
          roundId: row.id, order: i, candidateAId: entries[i * 2].candidateId, candidateBId: entries[i * 2 + 1].candidateId,
        })) });
        await tx.round.update({ where: { id: row.id }, data: { pairsDrawnAt: new Date() } });
      } else if (action === 'unlock') {
        const judgeId = id.parse(req.body?.judgeId);
        if (!rubric.judges.some(j => j.judgeId === judgeId)) throw new CategoryActionError('Choose an assigned judge.', 400);
        await tx.score.updateMany({ where: { judgeId, criterion: { categoryId: rubric.id }, candidate: { roundEntries: { some: { roundId: row.id, isWithdrawn: false } } } }, data: { status: 'DRAFT' } });
        await tx.pairVote.updateMany({ where: { judgeId, pair: { roundId: row.id, voidedAt: null } }, data: { status: 'DRAFT' } });
        await tx.auditLog.create({ data: { eventId, actor: req.user!.name, action: 'category.unlock', details: { categoryId, judgeId } } });
        return;
      } else {
        if (!event.testingMode) throw new CategoryActionError('Enable testing mode before clearing rehearsal ballots.');
        await tx.score.deleteMany({ where: { isTest: true, criterion: { categoryId: rubric.id }, candidate: { roundEntries: { some: { roundId: row.id, isWithdrawn: false } } } } });
        await tx.pairVote.deleteMany({ where: { isTest: true, pair: { roundId: row.id, voidedAt: null } } });
      }
      await tx.auditLog.create({ data: { eventId, actor: req.user!.name, action: 'category.' + action, details: { categoryId } } });
      return;
    }
    if (action === 'open' || action === 'reopen') {
      if (event.status !== 'ACTIVE') throw new CategoryActionError('Make the event live first.');
    }
    if (action === 'open') {
      if (row.status !== 'PENDING') throw new CategoryActionError('Only pending categories can open.');
      const candidates = row.rosterMode === 'ALL'
        ? await tx.candidate.findMany({ where: { eventId, isWithdrawn: false }, select: { id: true } })
        : null;
      const blocker = openingBlocker(row, candidates?.length ?? row._count.entries);
      if (blocker) throw new CategoryActionError(openingMessages[blocker]);
      if (candidates) await tx.roundEntry.createMany({ data: candidates.map(c => ({ roundId: categoryId, candidateId: c.id })) });
    } else if (action === 'reopen') {
      if (row.status !== 'CLOSED') throw new CategoryActionError('Only a finalized category can reopen.');
      if (await tx.advancementCut.count({ where: { eventId, sourceIds: { has: categoryId }, voidedAt: null } }))
        throw new CategoryActionError('An applied cut uses these finalized results.');
      await tx.roundEntry.updateMany({ where: { roundId: categoryId }, data: { score: null, rank: null, advanced: null } });
      await tx.roundEntry.updateMany({ where: { roundId: categoryId, candidate: { isWithdrawn: true } }, data: { isWithdrawn: true } });
      await tx.pair.updateMany({ where: { roundId: categoryId, voidedAt: null,
        OR: [{ candidateA: { isWithdrawn: true } }, { candidateB: { isWithdrawn: true } }] }, data: { voidedAt: new Date() } });
    } else {
      if (row.status !== 'OPEN') throw new CategoryActionError('Open the category before finalizing.');
      const tab = await tabulateRound(categoryId, tx);
      if (!tab.complete || tab.pairTies.length || (row.kind === 'SCORED' && tab.standings.length !== row._count.entries))
        throw new CategoryActionError(tab.pairTies.length ? 'Resolve tied pairs before finalizing.' : 'Every assigned judge must submit a complete ballot before finalizing.');
      for (const s of tab.standings) await tx.roundEntry.update({ where: { roundId_candidateId: { roundId: categoryId, candidateId: s.candidateId } }, data: { score: s.score, rank: s.rank } });
    }
    await tx.round.update({ where: { id: categoryId }, data: { status: action === 'close' ? 'CLOSED' : 'OPEN' } });
    await tx.auditLog.create({ data: { eventId, actor: req.user!.name, action: 'category.' + action, details: { categoryId } } });
  });
  publish(eventId, { type: 'round', roundId: categoryId });
  res.json({ ok: true });
});

const cutInput = z.discriminatedUnion('method', [
  z.object({ method: z.literal('RANKED'), name, targetIds: ids, sourceIds: ids, weights: z.array(z.number().positive().max(10000).multipleOf(0.0001)).optional(), count: z.number().int().positive(), includeTies: z.boolean().default(false) }),
  z.object({ method: z.literal('MANUAL'), name, targetIds: ids, sourceIds: ids, candidateIds: ids }),
  z.object({ method: z.literal('PAIR_WINNERS'), name, targetIds: ids, sourceIds: z.tuple([id]) }),
]);
type Candidate = { id: number; name: string; number: number };
type Selection = Candidate & { score: string | null; rank: number | null };

eventCategories.get('/events/:eventId/cuts', admin, async (req, res) => {
  res.json(await prisma.advancementCut.findMany({ where: { eventId: id.parse(req.params.eventId) }, orderBy: { id: 'desc' } }));
});

eventCategories.get('/events/:eventId/cut-candidates', admin, async (req, res) => {
  res.json(await prisma.candidate.findMany({ where: { eventId: id.parse(req.params.eventId) }, select: { id: true, name: true, number: true, isWithdrawn: true }, orderBy: { number: 'asc' } }));
});

eventCategories.get('/events/:eventId/cuts/source-standings', admin, async (req, res) => {
  const eventId = id.parse(req.params.eventId);
  const sourceIds = ids.parse(z.string().parse(req.query.sourceIds).split(',').map(value => id.parse(value)));
  const standings = await prisma.$transaction(async tx => {
    const sources = await tx.round.findMany({
      where: { eventId, id: { in: sourceIds }, status: 'CLOSED' },
      orderBy: { order: 'asc' },
      select: { id: true, name: true, kind: true, entries: { select: { candidateId: true, score: true, rank: true, isWithdrawn: true } } },
    });
    if (sources.length !== sourceIds.length)
      throw new CategoryActionError('Choose finalized source categories from this event.');

    return Promise.all(sources.map(async ({ entries, ...source }) => {
      if (source.kind === 'SCORED') {
        return { ...source, kind: 'SCORED' as const, results: entries.map(entry => ({
          ...entry, score: entry.score?.toString() ?? null,
        })) };
      }
      const { pairs } = await tabulateRound(source.id, tx);
      const outcomes = pairs.flatMap(pair => [
        { candidateId: pair.a.id, isWithdrawn: entries.some(entry => entry.candidateId === pair.a.id && entry.isWithdrawn), won: pair.winnerId === pair.a.id, votesFor: pair.voided ? null : pair.votesA, votesAgainst: pair.voided ? null : pair.votesB },
        { candidateId: pair.b.id, isWithdrawn: entries.some(entry => entry.candidateId === pair.b.id && entry.isWithdrawn), won: pair.winnerId === pair.b.id, votesFor: pair.voided ? null : pair.votesB, votesAgainst: pair.voided ? null : pair.votesA },
      ]);
      return { ...source, kind: 'PAIR_VOTE' as const, results: entries.map(entry => outcomes.find(outcome => outcome.candidateId === entry.candidateId) ?? { candidateId: entry.candidateId, isWithdrawn: entry.isWithdrawn, won: false, votesFor: null, votesAgainst: null }) };
    }));
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  res.json(standings);
});

async function editableCut(tx: Tx, eventId: number, cutId: number) {
  const cut = await tx.advancementCut.findFirst({
    where: { id: cutId, eventId, voidedAt: null },
    include: { targets: true },
  });
  if (!cut || !cut.targets.length || cut.targets.some(t => t.status !== 'PENDING'))
    throw new CategoryActionError('A cut can be corrected only while all its destinations are pending.');
  return cut;
}

async function voidCut(tx: Tx, eventId: number, cutId: number, reason: string, actor: string) {
  await tx.roundEntry.deleteMany({ where: { round: { fieldCutId: cutId } } });
  await tx.round.updateMany({ where: { fieldCutId: cutId }, data: { fieldCutId: null } });
  await tx.advancementCut.update({ where: { id: cutId }, data: { voidedAt: new Date(), correctionReason: reason } });
  await tx.auditLog.create({ data: { eventId, actor, action: 'cut.void', details: { cutId, reason } } });
}

async function destinationCorrection(tx: Tx, categoryId: number) {
  const row = await tx.round.findUniqueOrThrow({ where: { id: categoryId }, include: includeRubric });
  if (!row.fieldCutId || row.status !== 'PENDING' || !row.entries.some(entry => entry.isWithdrawn) ||
      !['EMPTY', 'ODD'].includes(openingBlocker(row, row._count.entries) ?? ''))
    throw new CategoryActionError('A withdrawal must block this pending destination before it can be corrected.');
  const cut = await tx.advancementCut.findUniqueOrThrow({ where: { id: row.fieldCutId }, include: { targets: { select: { id: true, status: true } } } });
  if (cut.voidedAt || !cut.targets.some(target => target.status !== 'PENDING'))
    throw new CategoryActionError('Use the standard cut correction while all destinations are pending.');

  const candidates = await tx.candidate.findMany({
    where: { eventId: row.eventId, roundEntries: { some: { roundId: { in: cut.sourceIds }, isWithdrawn: false } } },
    select: { id: true, name: true, number: true, isWithdrawn: true },
    orderBy: { id: 'asc' },
  });
  const roster = [...row.entries].sort((a, b) => a.candidateId - b.candidateId);
  const fingerprint = createHash('sha256').update(JSON.stringify({
    cutId: cut.id, categoryId, roster, candidates: candidates.map(({ id, isWithdrawn }) => ({ id, isWithdrawn })),
  })).digest('hex');
  return { row, cut, roster, candidates, fingerprint };
}

eventCategories.get('/categories/:id/destination-correction', admin, async (req, res) => {
  const categoryId = id.parse(req.params.id);
  const { candidates, roster, fingerprint } = await prisma.$transaction(tx => destinationCorrection(tx, categoryId),
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  res.json({ candidates, roster, fingerprint });
});

eventCategories.put('/categories/:id/destination-correction', admin, async (req, res) => {
  const categoryId = id.parse(req.params.id);
  const { candidateIds, fingerprint, reason } = z.object({ candidateIds: ids, fingerprint: z.string(), reason: name }).parse(req.body);
  const { eventId } = await prisma.round.findUniqueOrThrow({ where: { id: categoryId }, select: { eventId: true } });
  await prisma.$transaction(async tx => {
    await lockEvent(tx, eventId);
    const current = await destinationCorrection(tx, categoryId);
    if (current.fingerprint !== fingerprint) throw new CategoryActionError('The roster changed. Reload and review it before correcting.');
    const eligible = new Set(current.candidates.filter(candidate => !candidate.isWithdrawn).map(candidate => candidate.id));
    if (!candidateIds.every(candidateId => eligible.has(candidateId)))
      throw new CategoryActionError('Choose eligible candidates from the original source categories.');
    const blocker = openingBlocker(current.row, candidateIds.length);
    if (blocker) throw new CategoryActionError(openingMessages[blocker]);
    await tx.roundEntry.deleteMany({ where: { roundId: categoryId, candidateId: { notIn: candidateIds } } });
    await tx.roundEntry.createMany({ data: candidateIds.map(candidateId => ({ roundId: categoryId, candidateId })), skipDuplicates: true });
    await tx.auditLog.create({ data: {
      eventId, actor: req.user!.name, action: 'cut.destination.correct',
      details: { cutId: current.cut.id, categoryId, reason, before: current.roster, after: candidateIds },
    } });
  });
  publish(eventId, { type: 'round', roundId: categoryId });
  res.json({ ok: true });
});

const correction = z.object({ replacesId: id.optional(), reason: name.optional() }).refine(
  value => !value.replacesId || value.reason, 'Give a reason for replacing a cut.',
);
eventCategories.post('/events/:eventId/cuts/:cutId/void', admin, async (req, res) => {
  const eventId = id.parse(req.params.eventId);
  const cutId = id.parse(req.params.cutId);
  const { reason } = z.object({ reason: name }).parse(req.body);
  await prisma.$transaction(async tx => {
    await lockEvent(tx, eventId);
    await editableCut(tx, eventId, cutId);
    await voidCut(tx, eventId, cutId, reason, req.user!.name);
  });
  publish(eventId, { type: 'round' });
  res.json({ ok: true });
});

eventCategories.post(['/events/:eventId/cuts', '/events/:eventId/cuts/preview'], admin, async (req, res) => {
  const eventId = id.parse(req.params.eventId);
  const body = cutInput.parse(req.body);
  const { replacesId, reason } = correction.parse(req.body);
  const preview = req.path.endsWith('/preview');
  const cut = await prisma.$transaction(async tx => {
    await lockEvent(tx, eventId);
    if (replacesId) await editableCut(tx, eventId, replacesId);
    const targets = await tx.round.findMany({ where: { eventId, id: { in: body.targetIds } } });
    if (targets.length !== body.targetIds.length || targets.some(t => t.status !== 'PENDING' || t.rosterMode !== 'CUT' || (t.fieldCutId !== null && t.fieldCutId !== replacesId)))
      throw new CategoryActionError('Every destination must be pending and set to receive its roster from a cut.');
    const candidates = await tx.candidate.findMany({ where: { eventId, isWithdrawn: false }, orderBy: { number: 'asc' }, select: { id: true, number: true, name: true } });
    const sources = await tx.round.findMany({ where: { eventId, id: { in: body.sourceIds } }, include: { entries: true } });
    if (sources.length !== body.sourceIds.length || sources.some(source => source.status !== 'CLOSED'))
      throw new CategoryActionError('Choose finalized source categories from this event.');
    let roster: Selection[];
    let weights: number[] = [];
    if (body.method === 'MANUAL') {
      const chosen = new Set(body.candidateIds);
      const eligible = new Set(sources.flatMap(source => source.entries.filter(entry => !entry.isWithdrawn).map(entry => entry.candidateId)));
      roster = candidates.filter(c => chosen.has(c.id) && eligible.has(c.id)).map(c => ({ ...c, score: null, rank: null }));
      if (roster.length !== chosen.size) throw new CategoryActionError('Choose candidates who are still eligible in the source category rosters.', preview ? 400 : 409);
    } else if (body.method === 'PAIR_WINNERS') {
      const [source] = sources;
      if (source.kind !== 'PAIR_VOTE') throw new CategoryActionError('Choose a finalized pair-vote category.');
      const tab = await tabulateRound(source.id, tx);
      if (!tab.complete || tab.unpaired || tab.pairTies.length) throw new CategoryActionError('Every pair must have a winner.');
      const winners = new Set(tab.pairs.map(pair => pair.winnerId));
      if (tab.pairs.some(pair => pair.winnerId === null) || [...winners].some(winner => !candidates.some(candidate => candidate.id === winner)))
        throw new CategoryActionError('Use manual advancement for this pair result.');
      roster = candidates.filter(c => winners.has(c.id)).map(c => ({ ...c, score: null, rank: null }));
    } else {
      if (sources.some(source => source.kind !== 'SCORED'))
        throw new CategoryActionError('Votes and scores are different units. Choose scored categories for a weighted cut.');
      weights = body.weights ?? body.sourceIds.map(() => 1);
      if (weights.length !== sources.length) throw new CategoryActionError('Supply one positive weight per source.', 400);
      const components = body.sourceIds.map(sourceId => {
        const source = sources.find(s => s.id === sourceId)!;
        const eligible = source.entries.filter(entry => !entry.isWithdrawn);
        if (eligible.some(e => e.score === null || e.rank === null))
          throw new CategoryActionError('A selected source has incomplete final results.');
        return new Map(eligible.map(e => [e.candidateId, e.score!]));
      });
      const totalWeight = weights.reduce((sum, w) => sum.plus(w), new Prisma.Decimal(0));
      const ranked = candidates.flatMap(c => {
        if (!components.every(s => s.has(c.id))) return [];
        const sum = components.reduce((total, scores, i) => total.plus(scores.get(c.id)!.times(weights[i])), new Prisma.Decimal(0));
        return [{ ...c, sum }];
      }).sort((a, b) => b.sum.comparedTo(a.sum) || a.number - b.number);
      if (ranked.length < body.count) throw new CategoryActionError('Fewer candidates have a final result in every selected source than the requested count.');
      const line = ranked[body.count - 1].sum;
      if (ranked[body.count]?.sum.equals(line) && !body.includeTies) throw new CategoryActionError('Candidates tie at the cut line. Include all ties or make a manual selection.');
      let rank = 0;
      roster = ranked.filter(c => c.sum.greaterThanOrEqualTo(line)).map(({ sum, ...c }, i) => {
        if (!i || !sum.equals(ranked[i - 1].sum)) rank = i + 1;
        return { ...c, score: sum.div(totalWeight).toString(), rank };
      });
    }
    if (!roster.length) throw new CategoryActionError('At least one candidate must advance.');
    if (roster.length % 2 && targets.some(t => t.kind === 'PAIR_VOTE'))
      throw new CategoryActionError('A pair-vote destination needs an even-sized field. Adjust the cut or choose a scored destination.');
    const destinations = targets.sort((a, b) => a.order - b.order).map(({ id, name }) => ({ id, name }));
    const fingerprint = createHash('sha256').update(JSON.stringify({ body, roster, destinations, replacesId, reason })).digest('hex');
    if (preview) return { roster, destinations, fingerprint };
    if (req.body.fingerprint !== fingerprint)
      throw new CategoryActionError('The preview changed. Preview the current roster before applying.');
    if (replacesId) await voidCut(tx, eventId, replacesId, reason!, req.user!.name);
    const saved = await tx.advancementCut.create({ data: { eventId, name: body.name, method: body.method, sourceIds: body.sourceIds, actor: req.user!.name, replacesId,
      weights, count: body.method === 'RANKED' ? body.count : null, includeTies: body.method === 'RANKED' && body.includeTies, roster, destinations } });
    await tx.round.updateMany({ where: { id: { in: body.targetIds } }, data: { fieldCutId: saved.id } });
    await tx.roundEntry.createMany({ data: targets.flatMap(t => roster.map(c => ({ roundId: t.id, candidateId: c.id }))) });
    await tx.auditLog.create({ data: { eventId, actor: req.user!.name, action: 'cut.apply', details: { cutId: saved.id, ...(replacesId ? { replacesId, reason } : {}) } } });
    return saved;
  });
  if (preview) return res.json(cut);
  publish(eventId, { type: 'round' });
  res.status(201).json(cut);
});
