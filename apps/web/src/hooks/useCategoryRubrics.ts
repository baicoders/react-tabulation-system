import type { EventCategory, EventDetail } from '../api/types';
import { useResource } from './useResource';

export function useCategoryRubrics(event: EventDetail | null, version = 0) {
  const categories = useResource<EventCategory[]>(event ? `/events/${event.id}/categories?v=${version}` : null);
  return { ...categories, data: categories.data?.map(c => ({ ...c, roundName: c.name })) ?? null };
}
