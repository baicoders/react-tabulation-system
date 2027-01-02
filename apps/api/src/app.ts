import 'express-async-errors';
import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import multer from 'multer';
import { ZodError } from 'zod';
import { UPLOADS_DIR } from './lib/images';
import { MAX_PHOTO_MB } from './lib/upload';
import { authRouter } from './routes/auth';
import { candidatesRouter } from './routes/candidates';
import { eventCategories } from './routes/event-categories';
import { CategoryActionError } from './lib/category-lifecycle';
import { eventsRouter } from './routes/events';
import { importRouter } from './routes/import';
import { judgeRouter } from './routes/judge';
import { liveRouter } from './routes/live';
import { reportsRouter } from './routes/reports';
import { settingsRouter } from './routes/settings';
import { setupRouter } from './routes/setup';
import { IncompatibleMeasurementsError } from './scoring/measurement';

export function createApp() {
  const app = express();

  // nginx is the only hop in front of the API. Trust it so req.ip is the judge's PC,
  // not the web container: otherwise the login rate limit would cover the whole school.
  app.set('trust proxy', 1);
  app.use(cors());
  app.use(express.json({ limit: '10mb' }));
  // Picture file names change on every upload, so they can be cached for a long time.
  app.use('/uploads', express.static(UPLOADS_DIR, { maxAge: '30d', immutable: true }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });
  // Branding first: GET /api/branding is public, for the login page.
  app.use('/api', settingsRouter);
  app.use('/api/auth', authRouter);
  // Candidates first: eventsRouter is admin only and would block judges from /api/events/:id/candidates.
  app.use('/api', candidatesRouter);
  // Live updates before eventsRouter, which is admin only: judges listen too.
  app.use('/api', liveRouter);
  app.use('/api', judgeRouter);
  app.use('/api', eventCategories);
  app.use('/api', reportsRouter);
  app.use('/api', importRouter);
  app.use('/api/events', eventsRouter);
  // Admin-only setup routes. Mounted last because its admin check covers every /api path it sees.
  app.use('/api', setupRouter);

  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  // express-async-errors forwards rejected promises from async handlers to here.
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof CategoryActionError) return res.status(err.status).json({ error: err.message });
    if (err instanceof IncompatibleMeasurementsError) return res.status(400).json({ error: err.message });
    // Upload problems (a photo over the size limit) are the user's to fix, so they get a plain message, not a 500.
    if (err instanceof multer.MulterError) {
      const message = err.code === 'LIMIT_FILE_SIZE' ? `That photo is over ${MAX_PHOTO_MB} MB. Use a smaller copy.` : `Upload failed: ${err.message}`;
      return res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: message });
    }
    if (err instanceof ZodError) {
      return res.status(400).json({ error: 'Invalid input', issues: err.issues });
    }
    console.error(err);
    res.status(500).json({ error: 'Something went wrong' });
  });

  return app;
}
