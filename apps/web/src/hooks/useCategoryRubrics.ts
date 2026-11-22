import type { EventCategory, EventDetail, Round } from '../api/types';
import { useResource } from './useResource';

export function useCategoryRubrics(event: EventDetail | null, version = 0) {
  const native = useResource<EventCategory[]>(event?.explicitCuts ? `/events/${event.id}/categories?v=${version}` : null);
  const legacy = useResource<Round[]>(event && !event.explicitCuts ? `/events/${event.id}/rounds?v=${version}` : null);
  if (event?.explicitCuts) return {
    ...native,
    data: native.data?.map(c => ({ id: c.rubricId, name: c.name, roundName: c.name, status: c.status, kind: c.kind, entries: c.entries })) ?? null,
  };
  return {
    ...legacy,
    data: legacy.data?.flatMap(r => r.categories.map(c => ({ id: c.id, name: c.name, roundName: r.name, status: r.status, kind: r.kind, entries: r._count.entries }))) ?? null,
  };
}
