import { Router } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { CategoryActionError, lockEvent } from '../lib/category-lifecycle';
import { publish } from '../lib/live';
import { prisma } from '../lib/prisma';
import { deleteCandidatePicture, pictureUrls, saveCandidatePicture } from '../lib/images';
import { MAX_PHOTO_MB, imageUpload as upload } from '../lib/upload';
import { requireRole } from '../middleware/auth';

export const candidatesRouter = Router();


const id = z.coerce.number().int().positive();

// Lists stay fast with hundreds of candidates: the server pages and filters, the client never loads everything.
const listQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().optional(),
  groupValueId: z.coerce.number().int().positive().optional(),
  roundId: z.coerce.number().int().positive().optional(),
});

const candidateSelect = {
  id: true,
  number: true,
  name: true,
  picturePath: true,
  isWithdrawn: true,
  groupValues: { select: { groupValue: { select: { id: true, name: true, groupId: true } } } },
} satisfies Prisma.CandidateSelect;

type CandidateRow = Prisma.CandidateGetPayload<{ select: typeof candidateSelect }>;

function toDto({ picturePath, groupValues, ...rest }: CandidateRow) {
  return { ...rest, ...pictureUrls(picturePath), groups: groupValues.map((g) => g.groupValue) };
}

candidatesRouter.get('/events/:eventId/candidates', requireRole('admin', 'judge'), async (req, res) => {
  const eventId = id.parse(req.params.eventId);
  if (req.user?.role === 'judge' && req.user.eventId !== eventId) return res.status(403).json({ error: 'Not allowed' });

  const { page, pageSize, q, groupValueId, roundId } = listQuery.parse(req.query);
  const asNumber = q && /^\d+$/.test(q) ? Number(q) : undefined;
  const where: Prisma.CandidateWhereInput = {
    eventId,
    ...(q ? { OR: [{ name: { contains: q, mode: 'insensitive' } }, ...(asNumber ? [{ number: asNumber }] : [])] } : {}),
    ...(groupValueId ? { groupValues: { some: { groupValueId } } } : {}),
    ...(roundId ? { roundEntries: { some: { roundId } } } : {}),
  };

  const [total, rows] = await prisma.$transaction([
    prisma.candidate.count({ where }),
    prisma.candidate.findMany({
      where,
      select: candidateSelect,
      orderBy: { number: 'asc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);
  res.json({ items: rows.map(toDto), total, page, pageSize });
});

const candidateBody = z.object({
  number: z.coerce.number().int().positive(),
  name: z.string().trim().min(1),
  groupValueIds: z.array(z.number().int().positive()).default([]),
});

candidatesRouter.post('/events/:eventId/candidates', requireRole('admin'), async (req, res) => {
  const eventId = id.parse(req.params.eventId);
  const { groupValueIds, ...data } = candidateBody.parse(req.body);
  const created = await prisma.candidate.create({
    data: { ...data, eventId, groupValues: { create: groupValueIds.map((groupValueId) => ({ groupValueId })) } },
    select: candidateSelect,
  });
  res.status(201).json(toDto(created));
});

candidatesRouter.patch('/candidates/:id', requireRole('admin'), async (req, res) => {
  const { groupValueIds, ...data } = candidateBody.partial().parse(req.body);
  const updated = await prisma.candidate.update({
    where: { id: id.parse(req.params.id) },
    data: {
      ...data,
      ...(groupValueIds
        ? { groupValues: { deleteMany: {}, create: groupValueIds.map((groupValueId) => ({ groupValueId })) } }
        : {}),
    },
    select: candidateSelect,
  });
  res.json(toDto(updated));
});

candidatesRouter.post('/candidates/:id/withdrawal', requireRole('admin'), async (req, res) => {
  const candidateId = id.parse(req.params.id);
  const change = z.discriminatedUnion('isWithdrawn', [
    z.object({ isWithdrawn: z.literal(true), reason: z.string().trim().min(1).max(500) }),
    z.object({ isWithdrawn: z.literal(false) }),
  ]).parse(req.body);
  const { eventId } = await prisma.candidate.findUniqueOrThrow({ where: { id: candidateId }, select: { eventId: true } });
  const result = await prisma.$transaction(async tx => {
    const event = await lockEvent(tx, eventId);
    const candidate = await tx.candidate.findUniqueOrThrow({ where: { id: candidateId }, select: candidateSelect });
    if (candidate.isWithdrawn === change.isWithdrawn) return { candidate, changed: false };
    if (event.status === 'CLOSED') throw new CategoryActionError('Reopen the event before changing a withdrawal.');
    const entries = await tx.roundEntry.findMany({
      where: { candidateId, round: { status: { in: ['PENDING', 'OPEN'] } } },
      select: { roundId: true, round: { select: { status: true } } },
    });
    if (!change.isWithdrawn && entries.some(entry => entry.round.status === 'OPEN'))
      throw new CategoryActionError('Finalize the candidate’s open categories before reinstating them.');
    const affectedCategoryIds = entries.map(entry => entry.roundId);
    const pairs = change.isWithdrawn ? await tx.pair.findMany({
      where: { roundId: { in: affectedCategoryIds }, round: { status: 'OPEN' }, voidedAt: null,
        OR: [{ candidateAId: candidateId }, { candidateBId: candidateId }] },
      select: { id: true },
    }) : [];
    const voidedPairIds = pairs.map(pair => pair.id);
    if (voidedPairIds.length)
      await tx.pair.updateMany({ where: { id: { in: voidedPairIds } }, data: { voidedAt: new Date() } });
    await tx.roundEntry.updateMany({
      where: { candidateId, roundId: { in: affectedCategoryIds } },
      data: { isWithdrawn: change.isWithdrawn },
    });
    const updated = await tx.candidate.update({ where: { id: candidateId }, data: { isWithdrawn: change.isWithdrawn }, select: candidateSelect });
    await tx.auditLog.create({ data: {
      eventId, actor: req.user!.name, action: change.isWithdrawn ? 'candidate.withdraw' : 'candidate.reinstate',
      details: { candidateId, affectedCategoryIds, voidedPairIds, ...(change.isWithdrawn ? { reason: change.reason } : {}) },
    } });
    return { candidate: updated, changed: true };
  });
  if (result.changed) publish(eventId, { type: 'round' });
  res.json(toDto(result.candidate));
});

candidatesRouter.delete('/candidates/:id', requireRole('admin'), async (req, res) => {
  const candidateId = id.parse(req.params.id);
  const candidate = await prisma.candidate.findUnique({ where: { id: candidateId }, select: { eventId: true } });
  if (!candidate) throw new CategoryActionError('Candidate not found.', 404);
  const deleted = await prisma.$transaction(async tx => {
    await lockEvent(tx, candidate.eventId);
    if (await tx.roundEntry.count({ where: { candidateId } }))
      throw new CategoryActionError('This candidate is on a recorded category roster.');
    return tx.candidate.delete({ where: { id: candidateId } });
  });
  await deleteCandidatePicture(deleted.picturePath);
  res.status(204).end();
});

candidatesRouter.post('/candidates/:id/picture', requireRole('admin'), upload.single('picture'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: `Upload a JPG, PNG or WebP image up to ${MAX_PHOTO_MB} MB` });
  const candidateId = id.parse(req.params.id);
  const existing = await prisma.candidate.findUnique({ where: { id: candidateId }, select: { picturePath: true } });
  if (!existing) return res.status(404).json({ error: 'Candidate not found' });

  const picturePath = await saveCandidatePicture(candidateId, req.file.buffer);
  const updated = await prisma.candidate.update({ where: { id: candidateId }, data: { picturePath }, select: candidateSelect });
  await deleteCandidatePicture(existing.picturePath);
  res.json(toDto(updated));
});
