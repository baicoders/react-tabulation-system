import type { Prisma } from '@prisma/client';
import { Router, type Response } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { pictureUrls } from '../lib/images';
import { publish } from '../lib/live';
import { requireRole } from '../middleware/auth';

// Everything a judge does: see the open rounds, score candidates, submit a category.
export const judgeRouter = Router();
judgeRouter.use('/judge', requireRole('judge'));

const id = z.coerce.number().int().positive();

class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    readonly withdrawnCandidateIds?: number[],
  ) {
    super(message);
  }
}

function send(res: Response, err: unknown) {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, withdrawnCandidateIds: err.withdrawnCandidateIds });
  throw err;
}

type BallotDb = Prisma.TransactionClient;

// A judge's concurrent browser sessions serialize save/submit. Different judges can write
// together. Event finalization and cut operations take the corresponding exclusive event lock.
async function writeBallot<T>(eventId: number, judgeId: number, work: (db: BallotDb) => Promise<T>) {
  return prisma.$transaction(async db => {
    const native = await db.$queryRaw<{ id: number }[]>`SELECT id FROM "Event" WHERE id = ${eventId} FOR SHARE`;
    if (native.length) await db.$queryRaw`SELECT id FROM "Judge" WHERE id = ${judgeId} FOR UPDATE`;
    return work(db);
  }, { timeout: 30000 });
}

/** The category, checked: assigned to this judge, in an open round of the judge's event. */
async function categoryForJudge(judgeId: number, eventId: number, categoryId: number, db: BallotDb = prisma) {
  const category = await db.category.findUnique({
    where: { id: categoryId },
    include: {
      criteria: { orderBy: { order: 'asc' } },
      round: { include: { event: { select: { id: true, testingMode: true } }, _count: { select: { entries: { where: { isWithdrawn: false } } } } } },
      judges: { where: { judgeId } },
    },
  });
  if (!category || category.round.eventId !== eventId || category.judges.length === 0) throw new HttpError(404, 'This category is not yours to score');
  if (category.round.status !== 'OPEN') throw new HttpError(409, `${category.round.name} is not open for scoring`);
  return category;
}

async function submittedCount(judgeId: number, criterionIds: number[], roundId: number, db: BallotDb = prisma) {
  return db.score.count({ where: { judgeId, criterionId: { in: criterionIds }, status: 'SUBMITTED', candidate: { roundEntries: { some: { roundId, isWithdrawn: false } } } } });
}

judgeRouter.get('/judge/sheet', async (req, res) => {
  const judgeId = req.user!.id;
  const event = await prisma.event.findUniqueOrThrow({ where: { id: req.user!.eventId! }, select: { id: true, name: true, testingMode: true } });
  const rounds = await prisma.round.findMany({
    where: { eventId: event.id, status: 'OPEN', kind: 'SCORED' },
    orderBy: { order: 'asc' },
    include: {
      _count: { select: { entries: { where: { isWithdrawn: false } } } },
      categories: {
        where: { judges: { some: { judgeId } } },
        orderBy: { order: 'asc' },
        include: { criteria: { orderBy: { order: 'asc' } } },
      },
    },
  });

  const result = [];
  const notScoring: string[] = [];
  for (const r of rounds) {
    const categories = [];
    for (const c of r.categories) {
      const criterionIds = c.criteria.map((cr) => cr.id);
      const scored = await prisma.score.count({ where: { judgeId, criterionId: { in: criterionIds }, candidate: { roundEntries: { some: { roundId: r.id, isWithdrawn: false } } } } });
      const required = criterionIds.length * r._count.entries;
      const submitted = required > 0 && (await submittedCount(judgeId, criterionIds, r.id)) >= required;
      categories.push({
        id: c.id,
        name: c.name,
        criteria: c.criteria.map((cr) => ({ id: cr.id, name: cr.name, min: Number(cr.minPoints), max: Number(cr.maxPoints), weight: cr.weight === null ? null : Number(cr.weight) })),
        scored,
        required,
        submitted,
      });
    }
    // A round where this judge scores nothing is left off their sheet, and named so the screen can say so.
    if (categories.length === 0) notScoring.push(r.name);
    else result.push({ id: r.id, name: r.name, kind: 'SCORED' as const, entries: r._count.entries, categories });
  }

  // Pair-vote rounds: every judge in the event picks one winner per pair.
  const pairRounds = await prisma.round.findMany({
    where: { eventId: event.id, status: 'OPEN', kind: 'PAIR_VOTE', categories: { some: { judges: { some: { judgeId } } } } },
    orderBy: { order: 'asc' },
    include: {
      _count: { select: { entries: { where: { isWithdrawn: false } } } },
      pairs: {
        orderBy: { order: 'asc' },
        include: {
          candidateA: { select: { id: true, number: true, name: true, picturePath: true } },
          candidateB: { select: { id: true, number: true, name: true, picturePath: true } },
          votes: { where: { judgeId }, select: { winnerId: true, status: true } },
        },
      },
    },
  });
  const pairRoundsOut = pairRounds.map((r) => {
    const toCandidate = (c: { id: number; number: number; name: string; picturePath: string | null }) => ({
      id: c.id,
      number: c.number,
      name: c.name,
      thumbUrl: pictureUrls(c.picturePath).thumbUrl,
    });
    const pairs = r.pairs.map((p) => ({ id: p.id, a: toCandidate(p.candidateA), b: toCandidate(p.candidateB), voided: p.voidedAt !== null, myVote: p.votes[0]?.winnerId ?? null }));
    const voted = pairs.filter((p) => !p.voided && p.myVote !== null).length;
    const submitted = r.pairsDrawnAt !== null && r.pairs.every((p) => p.voidedAt || p.votes[0]?.status === 'SUBMITTED');
    return { id: r.id, name: r.name, kind: 'PAIR_VOTE' as const, entries: r._count.entries, pairs, voted, submitted, drawn: r.pairsDrawnAt !== null };
  });

  res.json({ event, judge: { id: judgeId, name: req.user!.name }, rounds: result, categories: result.flatMap(r => r.categories), pairRounds: pairRoundsOut, notScoring });
});

/** The pair-vote round, checked: open, in the judge's event. */
async function pairRoundForJudge(judgeId: number, eventId: number, roundId: number, db: BallotDb) {
  const round = await db.round.findUnique({ where: { id: roundId }, include: { event: { select: { testingMode: true } }, categories: { where: { judges: { some: { judgeId } } } }, pairs: { where: { voidedAt: null } } } });
  if (!round || round.eventId !== eventId || round.kind !== 'PAIR_VOTE' || !round.categories.length) throw new HttpError(404, 'This round is not a pair vote in your event');
  if (round.status !== 'OPEN') throw new HttpError(409, `${round.name} is not open for voting`);
  return round;
}

judgeRouter.put('/judge/votes', async (req, res) => {
  try {
    const judgeId = req.user!.id;
    const body = z.object({ pairId: z.number().int().positive(), winnerId: z.number().int().positive() }).parse(req.body);
    const round = await writeBallot(req.user!.eventId!, judgeId, async db => {
      const pair = await db.pair.findUnique({ where: { id: body.pairId } });
      if (!pair) throw new HttpError(404, 'Pair not found');
      const round = await pairRoundForJudge(judgeId, req.user!.eventId!, pair.roundId, db);
      if (pair.voidedAt) throw new HttpError(409, 'This pair was voided after a withdrawal.');
      if (body.winnerId !== pair.candidateAId && body.winnerId !== pair.candidateBId) throw new HttpError(400, 'Pick one of the two candidates in this pair');
      const locked = await db.pairVote.count({ where: { judgeId, status: 'SUBMITTED', pair: { roundId: round.id, voidedAt: null } } });
      if (locked > 0) throw new HttpError(409, 'You already submitted your votes. Ask the tabulator to let you change them.');
      await db.pairVote.upsert({
        where: { pairId_judgeId: { pairId: pair.id, judgeId } },
        create: { pairId: pair.id, judgeId, winnerId: body.winnerId, isTest: round.event.testingMode },
        update: { winnerId: body.winnerId, isTest: round.event.testingMode },
      });
      return round;
    });
    publish(req.user!.eventId!, { type: 'votes', roundId: round.id });
    res.json({ saved: true, savedAt: new Date().toISOString() });
  } catch (err) {
    send(res, err);
  }
});

judgeRouter.post('/judge/categories/:roundId/submit-votes', async (req, res) => {
  try {
    const judgeId = req.user!.id;
    const { round, voted } = await writeBallot(req.user!.eventId!, judgeId, async db => {
      const round = await pairRoundForJudge(judgeId, req.user!.eventId!, id.parse(req.params.roundId), db);
      const voted = await db.pairVote.count({ where: { judgeId, pair: { roundId: round.id, voidedAt: null } } });
      if (!round.pairsDrawnAt) throw new HttpError(409, 'The pairs are not set yet');
      if (voted < round.pairs.length) throw new HttpError(409, `${round.pairs.length - voted} pairs still need your vote`);
      await db.pairVote.updateMany({ where: { judgeId, pair: { roundId: round.id, voidedAt: null } }, data: { status: 'SUBMITTED' } });
      return { round, voted };
    });
    publish(req.user!.eventId!, { type: 'votes', roundId: round.id });
    res.json({ submitted: voted });
  } catch (err) {
    send(res, err);
  }
});

const listQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().optional(),
});

judgeRouter.get('/judge/categories/:categoryId/candidates', async (req, res) => {
  try {
    const category = await categoryForJudge(req.user!.id, req.user!.eventId!, id.parse(req.params.categoryId));
    const { page, pageSize, q } = listQuery.parse(req.query);
    const asNumber = q && /^\d+$/.test(q) ? Number(q) : undefined;
    const where = {
      roundEntries: { some: { roundId: category.roundId } },
      ...(q ? { OR: [{ name: { contains: q, mode: 'insensitive' as const } }, ...(asNumber ? [{ number: asNumber }] : [])] } : {}),
    };
    const criterionIds = category.criteria.map((c) => c.id);
    const [total, candidates, locked] = await prisma.$transaction([
      prisma.candidate.count({ where }),
      prisma.candidate.findMany({
        where,
        orderBy: { number: 'asc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          id: true,
          number: true,
          name: true,
          picturePath: true,
          roundEntries: { where: { roundId: category.roundId }, select: { isWithdrawn: true } },
          scores: { where: { judgeId: req.user!.id, criterionId: { in: criterionIds } }, select: { criterionId: true, points: true } },
        },
      }),
      prisma.score.count({ where: { judgeId: req.user!.id, criterionId: { in: criterionIds }, status: 'SUBMITTED', candidate: { roundEntries: { some: { roundId: category.roundId, isWithdrawn: false } } } } }),
    ]);
    res.json({
      items: candidates.map((c) => ({
        id: c.id,
        number: c.number,
        name: c.name,
        ...pictureUrls(c.picturePath),
        isWithdrawn: c.roundEntries[0]?.isWithdrawn ?? false,
        scores: Object.fromEntries(c.scores.map((s) => [s.criterionId, Number(s.points)])),
      })),
      total,
      page,
      pageSize,
      locked: locked > 0,
    });
  } catch (err) {
    send(res, err);
  }
});

const saveBody = z.object({
  categoryId: z.number().int().positive(),
  scores: z
    .array(z.object({ candidateId: z.number().int().positive(), criterionId: z.number().int().positive(), points: z.number().nullable() }))
    .max(1000),
});

// Saves drafts. A null clears that score. Every value is checked against its criterion's range.
judgeRouter.put('/judge/scores', async (req, res) => {
  try {
    const judgeId = req.user!.id;
    const body = saveBody.parse(req.body);
    const category = await writeBallot(req.user!.eventId!, judgeId, async db => {
      const category = await categoryForJudge(judgeId, req.user!.eventId!, body.categoryId, db);
      const criteria = new Map(category.criteria.map((c) => [c.id, c]));
      if ((await submittedCount(judgeId, [...criteria.keys()], category.roundId, db)) > 0) throw new HttpError(409, 'You already submitted this category. Ask the tabulator to unlock it.');

      const candidateIds = [...new Set(body.scores.map((s) => s.candidateId))];
      const entries = await db.roundEntry.findMany({ where: { roundId: category.roundId, candidateId: { in: candidateIds } }, select: { candidateId: true, isWithdrawn: true } });
      const withdrawnCandidateIds = entries.filter(entry => entry.isWithdrawn).map(entry => entry.candidateId);
      if (withdrawnCandidateIds.length) throw new HttpError(409, 'A candidate withdrew. Active scores can still be saved.', withdrawnCandidateIds);
      if (entries.length !== candidateIds.length) throw new HttpError(400, 'Some candidates are not in this round');

      for (const s of body.scores) {
        const cr = criteria.get(s.criterionId);
        if (!cr) throw new HttpError(400, 'Unknown criterion for this category');
        if (s.points !== null && (s.points < Number(cr.minPoints) || s.points > Number(cr.maxPoints))) {
          throw new HttpError(400, `${cr.name} must be between ${Number(cr.minPoints)} and ${Number(cr.maxPoints)}`);
        }
      }

      const isTest = category.round.event.testingMode;
      for (const s of body.scores) {
        const key = { judgeId, candidateId: s.candidateId, criterionId: s.criterionId };
        if (s.points === null) await db.score.deleteMany({ where: key });
        else await db.score.upsert({ where: { judgeId_candidateId_criterionId: key }, create: { ...key, points: s.points, isTest }, update: { points: s.points, isTest } });
      }
      return category;
    });
    publish(req.user!.eventId!, { type: 'scores', roundId: category.roundId });
    res.json({ saved: body.scores.length, savedAt: new Date().toISOString() });
  } catch (err) {
    send(res, err);
  }
});

// Locks the category: every candidate in the round must have a score on every criterion.
judgeRouter.post('/judge/categories/:categoryId/submit', async (req, res) => {
  try {
    const judgeId = req.user!.id;
    const { category, scored } = await writeBallot(req.user!.eventId!, judgeId, async db => {
      const category = await categoryForJudge(judgeId, req.user!.eventId!, id.parse(req.params.categoryId), db);
      const criterionIds = category.criteria.map((c) => c.id);
      const where = { judgeId, criterionId: { in: criterionIds }, candidate: { roundEntries: { some: { roundId: category.roundId, isWithdrawn: false } } } };
      const scored = await db.score.count({ where });
      const required = criterionIds.length * category.round._count.entries;
      if (scored < required) throw new HttpError(409, `${required - scored} scores are still missing`);
      await db.score.updateMany({ where, data: { status: 'SUBMITTED' } });
      return { category, scored };
    });
    publish(req.user!.eventId!, { type: 'scores', roundId: category.roundId });
    res.json({ submitted: scored });
  } catch (err) {
    send(res, err);
  }
});
