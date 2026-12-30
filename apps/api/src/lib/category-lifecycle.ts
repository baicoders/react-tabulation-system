import type { Prisma } from '@prisma/client';

export class CategoryActionError extends Error {
  constructor(message: string, readonly status = 409) { super(message); }
}

export async function lockEvent(tx: Prisma.TransactionClient, eventId: number) {
  const [event] = await tx.$queryRaw<{ status: string; testingMode: boolean }[]>`SELECT status, "testingMode" FROM "Event" WHERE id = ${eventId} FOR UPDATE`;
  if (!event) throw new CategoryActionError('Event not found.', 404);
  return event;
}
