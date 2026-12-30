import type { Prisma } from '@prisma/client';
import { CategoryActionError, lockEvent } from '../lib/category-lifecycle';
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { publish } from '../lib/live';
import { prisma } from '../lib/prisma';
import { requireRole } from '../middleware/auth';

// Event setup: groups, rounds, categories, criteria and judges. All admin only.
export const setupRouter = Router();
setupRouter.use(requireRole('admin'));

const id = z.coerce.number().int().positive();
const name = z.string().trim().min(1);
const percent = z.number().min(0).max(100).nullable();

// Groups ---------------------------------------------------------------

setupRouter.get('/events/:eventId/groups', async (req, res) => {
  const groups = await prisma.group.findMany({
    where: { eventId: id.parse(req.params.eventId) },
    orderBy: { id: 'asc' },
    include: { values: { orderBy: { id: 'asc' }, include: { _count: { select: { candidates: true } } } } },
  });
  res.json(groups);
});

setupRouter.post('/events/:eventId/groups', async (req, res) => {
  const body = z.object({ name, values: z.array(name).default([]) }).parse(req.body);
  const group = await prisma.group.create({
    data: { eventId: id.parse(req.params.eventId), name: body.name, values: { create: body.values.map((v) => ({ name: v })) } },
    include: { values: true },
  });
  res.status(201).json(group);
});

setupRouter.patch('/groups/:id', async (req, res) => {
  const body = z.object({ name }).parse(req.body);
  res.json(await prisma.group.update({ where: { id: id.parse(req.params.id) }, data: body }));
});

setupRouter.delete('/groups/:id', async (req, res) => {
  await prisma.group.delete({ where: { id: id.parse(req.params.id) } });
  res.status(204).end();
});

setupRouter.post('/groups/:id/values', async (req, res) => {
  const body = z.object({ name }).parse(req.body);
  res.status(201).json(await prisma.groupValue.create({ data: { groupId: id.parse(req.params.id), name: body.name } }));
});

setupRouter.delete('/group-values/:id', async (req, res) => {
  await prisma.groupValue.delete({ where: { id: id.parse(req.params.id) } });
  res.status(204).end();
});

async function pendingScoredCategory(tx: Prisma.TransactionClient, categoryId: number) {
  const category = await tx.category.findUnique({ where: { id: categoryId }, include: { round: true } });
  if (!category) throw new CategoryActionError('Category not found.', 404);
  await lockEvent(tx, category.round.eventId);
  const { status, kind } = await tx.round.findUniqueOrThrow({ where: { id: categoryId } });
  if (status !== 'PENDING' || kind !== 'SCORED') throw new CategoryActionError('Change criteria only while a scored category is pending.');
  return category.round.eventId;
}

const criterionFields = z.object({ name, minPoints: z.number().min(0), maxPoints: z.number().positive(), weight: percent.default(null) });
const criterionBody = criterionFields.refine(c => c.maxPoints > c.minPoints, 'Max points must be above min points');

setupRouter.post('/categories/:id/criteria', async (req, res) => {
  const categoryId = id.parse(req.params.id);
  const body = criterionBody.parse(req.body);
  const { eventId, criterion } = await prisma.$transaction(async tx => {
    const eventId = await pendingScoredCategory(tx, categoryId);
    const last = await tx.criterion.aggregate({ where: { categoryId }, _max: { order: true } });
    const criterion = await tx.criterion.create({ data: { ...body, categoryId, order: (last._max.order ?? -1) + 1 } });
    return { eventId, criterion };
  });
  publish(eventId, { type: 'round', roundId: categoryId });
  res.status(201).json(criterion);
});

setupRouter.patch('/criteria/:id', async (req, res) => {
  const criterionId = id.parse(req.params.id);
  const body = criterionFields.partial().parse(req.body);
  const { eventId, criterion } = await prisma.$transaction(async tx => {
    const existing = await tx.criterion.findUnique({ where: { id: criterionId } });
    if (!existing) throw new CategoryActionError('Criterion not found.', 404);
    const eventId = await pendingScoredCategory(tx, existing.categoryId);
    const current = await tx.criterion.findUnique({ where: { id: criterionId } });
    if (!current) throw new CategoryActionError('Criterion not found.', 404);
    if ((body.maxPoints ?? Number(current.maxPoints)) <= (body.minPoints ?? Number(current.minPoints)))
      throw new CategoryActionError('Max points must be above min points.', 400);
    return { eventId, criterion: await tx.criterion.update({ where: { id: criterionId }, data: body }) };
  });
  publish(eventId, { type: 'round', roundId: criterion.categoryId });
  res.json(criterion);
});

setupRouter.delete('/criteria/:id', async (req, res) => {
  const criterionId = id.parse(req.params.id);
  const { eventId, categoryId } = await prisma.$transaction(async tx => {
    const existing = await tx.criterion.findUnique({ where: { id: criterionId } });
    if (!existing) throw new CategoryActionError('Criterion not found.', 404);
    const eventId = await pendingScoredCategory(tx, existing.categoryId);
    if (!(await tx.criterion.deleteMany({ where: { id: criterionId } })).count)
      throw new CategoryActionError('Criterion not found.', 404);
    return { eventId, categoryId: existing.categoryId };
  });
  publish(eventId, { type: 'round', roundId: categoryId });
  res.status(204).end();
});

// Judges -----------------------------------------------------------------

const judgeSelect = {
  eventId: true,
  id: true,
  name: true,
  categories: { select: { categoryId: true } },
  _count: { select: { scores: { where: { status: 'SUBMITTED' as const } } } },
};

function judgeDto(j: { id: number; name: string; categories: { categoryId: number }[]; _count: { scores: number } }) {
  return { id: j.id, name: j.name, categoryIds: j.categories.map((c) => c.categoryId), submittedScores: j._count.scores };
}

setupRouter.get('/events/:eventId/judges', async (req, res) => {
  const judges = await prisma.judge.findMany({
    where: { eventId: id.parse(req.params.eventId) },
    orderBy: { name: 'asc' },
    select: judgeSelect,
  });
  res.json(judges.map(judgeDto));
});

setupRouter.post('/events/:eventId/judges', async (req, res) => {
  const body = z
    .object({ name, password: z.string().min(4, 'Password needs at least 4 characters'), categoryIds: z.array(z.number().int()).default([]) })
    .parse(req.body);
  const eventId = id.parse(req.params.eventId);
  const passwordHash = await bcrypt.hash(body.password, 10);
  const judge = await prisma.$transaction(async tx => {
    await lockEvent(tx, eventId);
    const allowed = await tx.category.count({ where: { id: { in: body.categoryIds }, round: { eventId, status: 'PENDING' } } });
    if (allowed !== body.categoryIds.length) throw new CategoryActionError('Choose eligible categories in this event.');
    return tx.judge.create({
      data: { eventId, name: body.name, passwordHash, categories: { create: body.categoryIds.map(categoryId => ({ categoryId })) } },
      select: judgeSelect,
    });
  });
  publish(eventId, { type: 'judges' });
  res.status(201).json(judgeDto(judge));
});

setupRouter.patch('/judges/:id', async (req, res) => {
  const body = z
    .object({ name, password: z.string().min(4), categoryIds: z.array(z.number().int()) })
    .partial()
    .parse(req.body);
  const judgeId = id.parse(req.params.id);

  const existing = await prisma.judge.findUnique({ where: { id: judgeId }, select: { eventId: true } });
  if (!existing) throw new CategoryActionError('Judge not found.', 404);
  const passwordHash = body.password ? await bcrypt.hash(body.password, 10) : undefined;
  const judge = await prisma.$transaction(async tx => {
    await lockEvent(tx, existing.eventId);
    if (body.categoryIds) {
      const current = await tx.judgeCategory.findMany({ where: { judgeId } });
      const before = new Set(current.map(c => c.categoryId));
      const after = new Set(body.categoryIds);
      if (after.size !== body.categoryIds.length) throw new CategoryActionError('Choose each category once.', 400);
      const changed = [...new Set([...before, ...after])].filter(categoryId => before.has(categoryId) !== after.has(categoryId));
      const eligible = await tx.category.count({ where: { id: { in: changed }, round: { eventId: existing.eventId, status: 'PENDING' } } });
      if (eligible !== changed.length) throw new CategoryActionError('Assignments are fixed after a category opens. Choose categories from this event.');
    }
    return tx.judge.update({
      where: { id: judgeId },
      data: { name: body.name, passwordHash,
        ...(body.categoryIds ? { categories: { deleteMany: {}, create: body.categoryIds.map(categoryId => ({ categoryId })) } } : {}),
      },
      select: judgeSelect,
    });
  });
  publish(judge.eventId, { type: 'judges' });
  res.json(judgeDto(judge));
});

setupRouter.delete('/judges/:id', async (req, res) => {
  const judgeId = id.parse(req.params.id);
  const judge = await prisma.judge.findUnique({ where: { id: judgeId }, select: { eventId: true } });
  if (!judge) throw new CategoryActionError('Judge not found.', 404);
  await prisma.$transaction(async tx => {
    await lockEvent(tx, judge.eventId);
    if (await tx.judgeCategory.count({ where: { judgeId, category: { round: { status: { not: 'PENDING' } } } } }))
      throw new CategoryActionError('This judge is assigned to a started category.');
    await tx.judge.delete({ where: { id: judgeId } });
  });
  publish(judge.eventId, { type: 'judges' });
  res.status(204).end();
});
