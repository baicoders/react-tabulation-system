import { config } from './config';
import { createApp } from './app';
import { prisma } from './lib/prisma';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

// Uses the running application's API contracts against the configured database.
// Refuses to take over a live event or replace an existing comparison fixture.
async function main() {
  const name = 'Category Workflow Comparison';
  if (!config.ADMIN_PASSWORD) throw new Error('Set ADMIN_PASSWORD for the existing admin account.');
  if (await prisma.event.count({ where: { OR: [{ name }, { status: 'ACTIVE' }] } })) throw new Error('A live event or this fixture already exists. Use a separate comparison database.');
  const server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const judgeName = 'Comparison Judge';
  const judgePassword = 'judge-demo-local';
  let token = '';
  async function post<T>(path: string, body: object = {}, method = 'POST'): Promise<T> {
    const res = await fetch(base + path, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json();
    if (!res.ok) throw new Error(`${method} ${path}: ${data.error}`);
    return data as T;
  }
  try {
    const admin = await post<{ token: string }>('/auth/login', { role: 'admin', username: config.ADMIN_USERNAME, password: config.ADMIN_PASSWORD });
    token = admin.token;
    const event = await post<{ id: number }>('/events', { name });
    const root = '/events/' + event.id;
    const candidates: { id: number }[] = [];
    for (const [i, candidateName] of ['Ada', 'Bea', 'Cleo'].entries()) candidates.push(await post(root + '/candidates', { number: i + 1, name: candidateName }));
    const categories: { id: number; criterionId: number }[] = [];
    for (const categoryName of ['Production', 'Costume', 'Production callback', 'Final Interview', 'Final Presentation']) {
      const category = await post<{ id: number }>(root + '/categories', { name: categoryName, rosterMode: categories.length < 2 ? 'ALL' : 'CUT' });
      const criterion = await post<{ id: number }>(`/categories/${category.id}/criteria`, { name: 'Performance', minPoints: 0, maxPoints: 10 });
      categories.push({ ...category, criterionId: criterion.id });
    }
    await post(root + '/judges', { name: judgeName, password: judgePassword, categoryIds: categories.map(c => c.id) });
    await post(root, { status: 'ACTIVE' }, 'PATCH');
    const judge = await post<{ token: string }>('/auth/login', { role: 'judge', username: judgeName, password: judgePassword });
    for (const [i, c] of categories.slice(0, 2).entries()) {
      await post(`/categories/${c.id}/open`);
      token = judge.token;
      await post('/judge/scores', { categoryId: c.id, scores: candidates.map((candidate, j) => ({ candidateId: candidate.id, criterionId: c.criterionId, points: [[10, 8, 6], [7, 10, 9]][i][j] })) }, 'PUT');
      await post(`/judge/categories/${c.id}/submit`);
      token = admin.token;
      await post(`/categories/${c.id}/close`);
    }
    const cut = { method: 'RANKED', name: 'Production shortlist', sourceIds: [categories[0].id], count: 2, targetIds: [categories[2].id] };
    const { fingerprint } = await post<{ fingerprint: string }>(root + '/cuts/preview', cut);
    await post(root + '/cuts', { ...cut, fingerprint });
    await post(`/categories/${categories[2].id}/open`);
    console.log(`Created ${name} at /admin/events/${event.id}. Scratch judge login: ${judgeName} / ${judgePassword}.`);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

main().catch(err => { console.error(err); process.exitCode = 1; }).finally(() => prisma.$disconnect());
