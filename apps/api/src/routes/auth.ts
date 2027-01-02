import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { requireRole, signToken } from '../middleware/auth';
import { loginRateLimit } from '../middleware/login-rate-limit';

export const authRouter = Router();

// Admins type their username, judges their name in the live event. One form serves both.
const loginSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});

authRouter.post('/login', loginRateLimit, async (req, res) => {
  const { username, password } = loginSchema.parse(req.body);

  // An admin's username and a judge's name can never collide, but check both so the
  // password decides, and prefer the admin if they ever do.
  const [admin, judge] = await Promise.all([
    prisma.adminUser.findUnique({ where: { username } }),
    // Judges log in to the active event. Username is the judge's name.
    prisma.judge.findFirst({ where: { name: username, event: { status: 'ACTIVE' } } }),
  ]);

  if (admin && (await bcrypt.compare(password, admin.passwordHash))) {
    const user = { id: admin.id, role: 'admin' as const, name: admin.username };
    return res.json({ token: signToken(user), user });
  }

  if (judge && (await bcrypt.compare(password, judge.passwordHash))) {
    const user = { id: judge.id, role: 'judge' as const, name: judge.name, eventId: judge.eventId };
    return res.json({ token: signToken(user), user });
  }

  // One message for both account types: never say which step failed.
  res.status(401).json({ error: 'Wrong username or password' });
});

authRouter.get('/me', requireRole('admin', 'judge'), (req, res) => {
  res.json({ user: req.user });
});
