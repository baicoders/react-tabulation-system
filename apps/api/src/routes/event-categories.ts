import { createHash, randomInt } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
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

export class CategoryActionError extends Error {
  constructor(message: string, readonly status = 409) { super(message); }
}

async function lockEvent(tx: Tx, eventId: number) {
  const [event] = await tx.$queryRaw<{ explicitCuts: boolean }[]>`SELECT "explicitCuts" FROM "Event" WHERE id = ${eventId} FOR UPDATE`;
  if (!event?.explicitCuts) throw new CategoryActionError('Select a category-first event.', 400);
}

const includeRubric = {
  categories: { include: { criteria: { orderBy: { order: 'asc' as const } }, judges: true } },
  fieldCut: { select: { id: true, name: true } }, _count: { select: { entries: true } },
};
type CategoryRow = Prisma.RoundGetPayload<{ include: typeof includeRubric }>;
function categoryDto(row: CategoryRow) {
  const [rubric] = row.categories;
  return { id: row.id, eventId: row.eventId, name: row.name, order: row.order, kind: row.kind, status: row.status,
    rubricId: rubric.id, criteria: rubric.criteria, judgeIds: rubric.judges.map(j => j.judgeId),
    fieldCut: row.fieldCut, entries: row._count.entries, dropExtremes: row.dropExtremes };
}

eventCategories.get('/events/:eventId/categories', admin, async (req, res) => {
  const rows = await prisma.round.findMany({ where: { eventId: id.parse(req.params.eventId), event: { explicitCuts: true } }, orderBy: { order: 'asc' }, include: includeRubric });
  res.json(rows.map(categoryDto));
});

eventCategories.post('/events/:eventId/categories', admin, async (req, res) => {
  const eventId = id.parse(req.params.eventId);
  const data = z.object({ name, kind: z.enum(['SCORED', 'PAIR_VOTE']).default('SCORED'), dropExtremes: z.boolean().default(false) }).parse(req.body);
  const row = await prisma.$transaction(async tx => {
    await lockEvent(tx, eventId);
    const last = await tx.round.aggregate({ where: { eventId }, _max: { order: true } });
    return tx.round.create({ data: { ...data, eventId, order: (last._max.order ?? 0) + 1, categories: { create: { name: data.name } } }, include: includeRubric });
  });
  publish(eventId, { type: 'round', roundId: row.id });
  res.status(201).json(categoryDto(row));
});

eventCategories.delete('/event-categories/:id', admin, async (req, res) => {
  const categoryId = id.parse(req.params.id);
  const { eventId } = await prisma.round.findUniqueOrThrow({ where: { id: categoryId } });
  await prisma.$transaction(async tx => {
    await lockEvent(tx, eventId);
    const result = await tx.round.deleteMany({ where: { id: categoryId, status: 'PENDING', fieldCutId: null, entries: { none: {} }, categories: { none: { criteria: { some: { scores: { some: {} } } } } } } });
    if (!result.count) throw new CategoryActionError('Only an unstarted category without a cut or ballots can be removed.');
  });
  publish(eventId, { type: 'round' });
  res.status(204).end();
});

eventCategories.post('/event-categories/:id/:action(open|close|reopen|unlock|clear-rehearsal|draw-pairs)', admin, async (req, res) => {
  const categoryId = id.parse(req.params.id);
  const action = req.params.action;
  const { eventId } = await prisma.round.findUniqueOrThrow({ where: { id: categoryId } });
  await prisma.$transaction(async tx => {
    await lockEvent(tx, eventId);
    const row = await tx.round.findUniqueOrThrow({ where: { id: categoryId }, include: includeRubric });
    if (['unlock', 'clear-rehearsal', 'draw-pairs'].includes(action)) {
      if (row.status !== 'OPEN') throw new CategoryActionError('Open this category before changing its ballots.');
      const [rubric] = row.categories;
      if (action === 'draw-pairs') {
        if (row.kind !== 'PAIR_VOTE' || await tx.pair.count({ where: { roundId: row.id } })) throw new CategoryActionError('This category must be a pair vote awaiting its first draw.');
        const entries = await tx.roundEntry.findMany({ where: { roundId: row.id } });
        for (let i = entries.length - 1; i > 0; i--) {
          const j = randomInt(i + 1);
          [entries[i], entries[j]] = [entries[j], entries[i]];
        }
        await tx.pair.createMany({ data: Array.from({ length: entries.length / 2 }, (_, i) => ({
          roundId: row.id, order: i, candidateAId: entries[i * 2].candidateId, candidateBId: entries[i * 2 + 1].candidateId,
        })) });
      } else if (action === 'unlock') {
        const judgeId = id.parse(req.body?.judgeId);
        if (!rubric.judges.some(j => j.judgeId === judgeId)) throw new CategoryActionError('Choose an assigned judge.', 400);
        await tx.score.updateMany({ where: { judgeId, criterion: { categoryId: rubric.id } }, data: { status: 'DRAFT' } });
        await tx.pairVote.updateMany({ where: { judgeId, pair: { roundId: row.id } }, data: { status: 'DRAFT' } });
        await tx.auditLog.create({ data: { eventId, actor: req.user!.name, action: 'category.unlock', details: { categoryId, judgeId } } });
        return;
      } else {
        const event = await tx.event.findUniqueOrThrow({ where: { id: eventId } });
        if (!event.testingMode) throw new CategoryActionError('Enable testing mode before clearing rehearsal ballots.');
        await tx.score.deleteMany({ where: { isTest: true, criterion: { categoryId: rubric.id } } });
        await tx.pairVote.deleteMany({ where: { isTest: true, pair: { roundId: row.id } } });
      }
      await tx.auditLog.create({ data: { eventId, actor: req.user!.name, action: 'category.' + action, details: { categoryId } } });
      return;
    }
    if (action === 'open') {
      if (row.status !== 'PENDING') throw new CategoryActionError('Only pending categories can open.');
      const [rubric] = row.categories;
      if (!rubric.judges.length) throw new CategoryActionError('Assign at least one judge first.');
      if (row.kind === 'SCORED') {
        if (!rubric.criteria.length) throw new CategoryActionError('Add a criterion first.');
        const weights = rubric.criteria.map(c => c.weight);
        if (weights.some(w => w !== null) && (weights.some(w => w === null) || !weights.reduce<Prisma.Decimal>((s, w) => s.plus(w ?? 0), new Prisma.Decimal(0)).equals(100)))
          throw new CategoryActionError('Set all criterion weights to total 100%, or leave every weight blank.');
      }
      if (!row.fieldCutId) {
        const candidates = await tx.candidate.findMany({ where: { eventId }, select: { id: true } });
        await tx.roundEntry.createMany({ data: candidates.map(c => ({ roundId: categoryId, candidateId: c.id })) });
      }
      const size = await tx.roundEntry.count({ where: { roundId: categoryId } });
      if (!size || (row.kind === 'PAIR_VOTE' && size % 2)) throw new CategoryActionError('Choose a nonempty field. Pair voting requires an even number of candidates.');
    } else if (action === 'reopen') {
      if (row.status !== 'CLOSED') throw new CategoryActionError('Only a finalized category can reopen.');
      if (await tx.advancementCut.count({ where: { eventId, sourceIds: { has: categoryId } } }))
        throw new CategoryActionError('An applied cut uses these finalized results.');
      await tx.roundEntry.updateMany({ where: { roundId: categoryId }, data: { score: null, rank: null, advanced: null } });
    } else {
      if (row.status !== 'OPEN') throw new CategoryActionError('Open the category before finalizing.');
      const tab = await tabulateRound(categoryId, tx);
      if (!tab.complete || tab.unpaired || tab.pairTies.length || tab.standings.length !== row._count.entries)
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
  z.object({ method: z.literal('MANUAL'), name, targetIds: ids, candidateIds: ids }),
]);
type Candidate = { id: number; name: string; number: number };
type Selection = Candidate & { score: string | null; rank: number | null };

eventCategories.get('/events/:eventId/cuts', admin, async (req, res) => {
  res.json(await prisma.advancementCut.findMany({ where: { eventId: id.parse(req.params.eventId) }, orderBy: { id: 'desc' } }));
});

eventCategories.get('/events/:eventId/cut-candidates', admin, async (req, res) => {
  res.json(await prisma.candidate.findMany({ where: { eventId: id.parse(req.params.eventId) }, select: { id: true, name: true, number: true }, orderBy: { number: 'asc' } }));
});

eventCategories.post(['/events/:eventId/cuts', '/events/:eventId/cuts/preview'], admin, async (req, res) => {
  const eventId = id.parse(req.params.eventId);
  const body = cutInput.parse(req.body);
  const cut = await prisma.$transaction(async tx => {
    await lockEvent(tx, eventId);
    const targets = await tx.round.findMany({ where: { eventId, id: { in: body.targetIds } } });
    if (targets.length !== body.targetIds.length || targets.some(t => t.status !== 'PENDING' || t.fieldCutId !== null))
      throw new CategoryActionError('Every destination must be a pending category in this event without an applied cut.');
    const candidates = await tx.candidate.findMany({ where: { eventId }, orderBy: { number: 'asc' }, select: { id: true, number: true, name: true } });
    let roster: Selection[];
    let weights: number[] = [];
    if (body.method === 'MANUAL') {
      const chosen = new Set(body.candidateIds);
      roster = candidates.filter(c => chosen.has(c.id)).map(c => ({ ...c, score: null, rank: null }));
      if (roster.length !== chosen.size) throw new CategoryActionError('Choose candidates from this event.', 400);
    } else {
      const sources = await tx.round.findMany({ where: { eventId, id: { in: body.sourceIds } }, include: { entries: true } });
      const firstTarget = Math.min(...targets.map(t => t.order));
      if (sources.length !== body.sourceIds.length || sources.some(s => s.status !== 'CLOSED' || s.kind !== 'SCORED' || s.order >= firstTarget))
        throw new CategoryActionError('Use finalized scored categories scheduled before every destination.');
      weights = body.weights ?? body.sourceIds.map(() => 1);
      if (weights.length !== sources.length) throw new CategoryActionError('Supply one positive weight per source.', 400);
      const components = body.sourceIds.map(sourceId => {
        const source = sources.find(s => s.id === sourceId)!;
        if (!source.entries.length || source.entries.some(e => e.score === null || e.rank === null))
          throw new CategoryActionError('A selected source has incomplete final results.');
        return new Map(source.entries.map(e => [e.candidateId, e.score!]));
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
    if (roster.length % 2 && targets.some(t => t.kind === 'PAIR_VOTE'))
      throw new CategoryActionError('A pair-vote destination needs an even-sized field. Adjust the cut or choose a scored destination.');
    const destinations = targets.sort((a, b) => a.order - b.order).map(({ id, name }) => ({ id, name }));
    const fingerprint = createHash('sha256').update(JSON.stringify({ body, roster, destinations })).digest('hex');
    if (req.path.endsWith('/preview')) return { roster, destinations, fingerprint };
    if (req.body.fingerprint !== undefined && req.body.fingerprint !== fingerprint)
      throw new CategoryActionError('The preview changed. Preview the current roster before applying.');
    const saved = await tx.advancementCut.create({ data: { eventId, name: body.name, method: body.method, sourceIds: body.method === 'RANKED' ? body.sourceIds : [],
      weights, count: body.method === 'RANKED' ? body.count : null, includeTies: body.method === 'RANKED' && body.includeTies, roster, destinations } });
    await tx.round.updateMany({ where: { id: { in: body.targetIds } }, data: { fieldCutId: saved.id } });
    await tx.roundEntry.createMany({ data: targets.flatMap(t => roster.map(c => ({ roundId: t.id, candidateId: c.id }))) });
    await tx.auditLog.create({ data: { eventId, actor: req.user!.name, action: 'cut.apply', details: { cutId: saved.id } } });
    return saved;
  });
  if (req.path.endsWith('/preview')) return res.json(cut);
  publish(eventId, { type: 'round' });
  res.status(201).json(cut);
});
