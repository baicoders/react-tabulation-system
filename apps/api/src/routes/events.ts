import { CategoryActionError, lockEvent } from '../lib/category-lifecycle';
import { Router } from 'express';
import { z } from 'zod';
import { deleteCandidatePicture } from '../lib/images';
import { publish } from '../lib/live';
import { prisma } from '../lib/prisma';
import { requireRole } from '../middleware/auth';

// Events CRUD. The other admin resources (candidates, rounds, criteria, judges) follow this same pattern.
export const eventsRouter = Router();

eventsRouter.use(requireRole('admin'));

const eventSchema = z.object({
  name: z.string().min(1),
  date: z.coerce.date().optional(),
  venue: z.string().optional(),
  status: z.enum(['DRAFT', 'ACTIVE', 'CLOSED']).optional(),
  testingMode: z.boolean().optional(),
});

const idParam = z.coerce.number().int().positive();

const counts = { _count: { select: { candidates: true, judges: true, rounds: true } } };

eventsRouter.get('/', async (_req, res) => {
  res.json(await prisma.event.findMany({ orderBy: [{ date: 'desc' }, { createdAt: 'desc' }], include: counts }));
});

eventsRouter.get('/:id', async (req, res) => {
  const event = await prisma.event.findUnique({
    where: { id: idParam.parse(req.params.id) },
    include: {
      ...counts,
      rounds: { orderBy: { order: 'asc' }, include: { _count: { select: { entries: true, categories: true } } } },
      groups: { orderBy: { id: 'asc' }, include: { values: { orderBy: { id: 'asc' }, include: { _count: { select: { candidates: true } } } } } },
    },
  });
  if (!event) return res.status(404).json({ error: 'Event not found' });
  res.json(event);
});

eventsRouter.post('/', async (req, res) => {
  const data = eventSchema.omit({ status: true }).parse(req.body);
  res.status(201).json(await prisma.event.create({ data: data }));
});

eventsRouter.patch('/:id', async (req, res) => {
  const data = eventSchema.partial().parse(req.body);
  const eventId = idParam.parse(req.params.id);
  const updated = await prisma.$transaction(async tx => {
    if (data.status === 'ACTIVE') await tx.$queryRaw`SELECT pg_advisory_xact_lock(832691, 1)::text`;
    const event = await lockEvent(tx, eventId);
    if (data.status === 'ACTIVE') {
      const live = await tx.event.findFirst({ where: { status: 'ACTIVE', id: { not: eventId } } });
      if (live) throw new CategoryActionError(`${live.name} is live. Finish it before making another event live.`);
    }
    if (data.testingMode !== undefined && data.testingMode !== event.testingMode) {
      if (await tx.round.count({ where: { eventId, status: { not: 'PENDING' } } }))
        throw new CategoryActionError('Set testing mode before opening categories. Use a separate event for official scoring.');
    }
    if (data.status && data.status !== 'ACTIVE' && await tx.round.count({ where: { eventId, status: 'OPEN' } }))
      throw new CategoryActionError('Finalize the open categories before taking this event offline.');
    return tx.event.update({ where: { id: eventId }, data });
  });
  publish(eventId, { type: 'event' });
  res.json(updated);
});

eventsRouter.delete('/:id', async (req, res) => {
  const eventId = idParam.parse(req.params.id);
  const pictures = await prisma.candidate.findMany({ where: { eventId, picturePath: { not: null } }, select: { picturePath: true } });
  await prisma.event.delete({ where: { id: eventId } });
  // The database cascade removes the candidates; their photo files go too.
  await Promise.all(pictures.map((p) => deleteCandidatePicture(p.picturePath)));
  res.status(204).end();
});
