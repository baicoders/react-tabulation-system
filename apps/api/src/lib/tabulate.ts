import type { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { pictureUrls } from './images';
import { tabulatePairRound, type PairTally } from './tabulate-pairs';
import { categoryResults } from '../scoring/category';

export interface JudgeProgress {
  id: number;
  name: string;
  categoryIds: number[];
  /** Scores this judge must give in the round: entries x criteria of their categories. */
  required: number;
  /** Scores given so far, draft or submitted. */
  scored: number;
  /** Categories this judge has submitted (every score in them locked). */
  submittedCategoryIds: number[];
  done: boolean;
}

export interface StandingRow {
  candidateId: number;
  number: number;
  name: string;
  thumbUrl: string | null;
  score: number;
  rank: number | null;
}

/** Share of a criterion inside its category, in percent: its weight, or an equal split when no weights are set. */
export function shares<T extends { weight: unknown }>(items: T[]): number[] {
  const weights = items.map((i) => (i.weight === null ? null : Number(i.weight)));
  if (weights.every((w) => w === null)) return items.map(() => 100 / Math.max(1, items.length));
  return weights.map((w) => w ?? 0);
}

/** Tabulate the single ballot attached to this category's execution record. */
export async function tabulateRound(roundId: number, db: Prisma.TransactionClient = prisma) {
  const round = await db.round.findUniqueOrThrow({
    where: { id: roundId },
    include: {
      event: { select: { testingMode: true } },
      categories: {
        include: { criteria: { orderBy: { order: 'asc' } },
          judges: { include: { judge: { select: { id: true, name: true } } }, orderBy: { judge: { name: 'asc' } } } },
      },
      entries: { include: { candidate: { select: { id: true, number: true, name: true, picturePath: true } } } },
    },
  });
  if (round.kind === 'PAIR_VOTE') return tabulatePairRound(roundId, db);
  const [category] = round.categories;
  const criteria = category.criteria;
  const candidateIds = round.entries.filter(entry => !entry.isWithdrawn).map(entry => entry.candidateId);
  const judgeIds = category.judges.map(assignment => assignment.judgeId);
  const scores = await db.score.findMany({
    where: { criterionId: { in: criteria.map(c => c.id) }, candidateId: { in: candidateIds },
      judgeId: { in: judgeIds }, ...(round.event.testingMode ? {} : { isTest: false }) },
    select: { judgeId: true, candidateId: true, criterionId: true, points: true, status: true },
  });
  const result = categoryResults({
    candidateIds,
    activeCandidateIds: candidateIds,
    judgeIds,
    criteria: criteria.map(c => ({ id: c.id, maxPoints: Number(c.maxPoints), weight: c.weight === null ? null : Number(c.weight) })),
    scores: scores.map(score => ({ ...score, points: Number(score.points) })),
    dropExtremes: round.dropExtremes,
  });
  const judges: JudgeProgress[] = category.judges.map(({ judge }) => {
    const done = result.submittedJudgeIds.includes(judge.id);
    return { ...judge, categoryIds: [category.id], required: candidateIds.length * criteria.length,
      scored: scores.filter(score => score.judgeId === judge.id).length,
      submittedCategoryIds: done ? [category.id] : [], done };
  });
  const byId = new Map(round.entries.map(entry => [entry.candidateId, entry.candidate]));
  const ranking = round.status === 'CLOSED'
    ? round.entries.filter(entry => entry.score !== null && entry.rank !== null)
      .map(entry => ({ candidateId: entry.candidateId, score: Number(entry.score), rank: entry.rank! }))
    : result.ranking;
  const standings: StandingRow[] = ranking.map(row => {
    const candidate = byId.get(row.candidateId)!;
    return { ...row, name: candidate.name, number: candidate.number, thumbUrl: pictureUrls(candidate.picturePath).thumbUrl };
  }).sort((a, b) => a.rank! - b.rank! || a.number - b.number);
  return {
    entries: candidateIds.length,
    judges,
    complete: result.complete,
    standings,
    direction: 'desc' as const,
    pairs: [] as PairTally[],
    pairTies: [] as number[],
    unpaired: 0,
    unmatched: [],
    drawn: false,
  };
}
