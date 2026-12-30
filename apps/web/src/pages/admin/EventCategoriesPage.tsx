import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../../api/client';
import type { EventCategory, EventDetail, RoundKind } from '../../api/types';
import { useDebouncedCallback, useLiveUpdates } from '../../hooks/useLiveUpdates';
import { useResource } from '../../hooks/useResource';
import { useAdmin } from './AdminLayout';
import { AddCriterionForm } from './AddCriterionForm';

export function useAction(refresh: () => void) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function run(fn: () => Promise<unknown>) {
    setError(''); setBusy(true);
    try { await fn(); refresh(); } catch (err) { setError(err instanceof Error ? err.message : 'Could not save changes.'); }
    finally { setBusy(false); }
  }
  return { run, busy, error };
}

const statusLabel = { OPEN: 'Open', CLOSED: 'Finalized', PENDING: 'Pending' };
function fieldLabel(c: EventCategory) {
  if (c.fieldCut) return `${c.entries} candidates · ${c.fieldCut.name}`;
  if (c.status === 'PENDING' && c.rosterMode === 'CUT') return 'Waiting for a cut';
  if (c.status === 'PENDING' && c.rosterMode === 'ALL') return 'All event candidates at opening';
  return `${c.entries} candidates`;
}

export function EventCategoriesPage({ event }: { event: EventDetail }) {
  const { reloadEvent, reloadEvents } = useAdmin();
  const cats = useResource<EventCategory[]>(`/events/${event.id}/categories`);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<RoundKind>('SCORED');
  const [dropExtremes, setDrop] = useState(false);
  const [rosterMode, setRosterMode] = useState<'ALL' | 'CUT'>('ALL');
  const refresh = () => { cats.reload(); reloadEvent(); reloadEvents(); };
  const { error, busy, run } = useAction(refresh);
  const liveRefresh = useDebouncedCallback(refresh);
  const connected = useLiveUpdates(event.id, notice => { if (['round', 'event', 'judges'].includes(notice.type)) liveRefresh(); });
  useEffect(() => {
    if (connected) { liveRefresh(); return; }
    const interval = window.setInterval(liveRefresh, 15_000);
    return () => window.clearInterval(interval);
  }, [connected, liveRefresh]);
  const list = cats.data ?? [];
  function add(e: FormEvent) {
    e.preventDefault();
    void run(async () => {
      await api(`/events/${event.id}/categories`, { method: 'POST', body: JSON.stringify({ name, kind, rosterMode, dropExtremes: kind === 'SCORED' && dropExtremes }) });
      setName('');
    });
  }
  return <section>
    <div className="title-row"><div><h1>Categories and criteria</h1>
      <p className="sub">Set the ballot for each performance. Assign its judges on the Judges page.</p>
    </div></div>
      <form className="form-panel" onSubmit={add}><h2 className="section-title">New category</h2>
        <div className="form-row"><label className="field">Category name<input className="input" required value={name} onChange={e => setName(e.target.value)} /></label>
          <label className="field">Scoring type<select className="input" value={kind} onChange={e => setKind(e.target.value as RoundKind)}><option value="SCORED">Scored criteria</option><option value="PAIR_VOTE">Pair vote</option></select></label></div>
        <label className="field">Initial roster<select className="input" value={rosterMode} onChange={e => setRosterMode(e.target.value as 'ALL' | 'CUT')}><option value="ALL">All event candidates</option><option value="CUT">From an advancement cut</option></select></label>
        {kind === 'SCORED' && <label><input type="checkbox" checked={dropExtremes} onChange={e => setDrop(e.target.checked)} /> Drop highest and lowest judge totals when eligible</label>}
        <div className="form-actions"><button className="btn primary" disabled={busy}>Add category</button></div>
      </form>
    {(error || cats.error) && <p className="error" role="alert">{error || cats.error}</p>}
    {cats.data && !list.length && <p className="empty">No categories yet.</p>}
    <div className="stack">{list.map(c => <article className="panel" key={c.id}>
      <header><div><h2>{c.name}</h2><p className="sub">{statusLabel[c.status]} · {c.kind === 'PAIR_VOTE' ? 'Pair vote' : 'Scored criteria'} · {fieldLabel(c)} · {c.judgeIds.length} assigned judges</p></div>
      {c.status === 'PENDING' && !c.fieldCut && <button className="link-btn danger" disabled={busy} onClick={() => {
        if (confirm(`Remove ${c.name} and its criteria from setup?`)) void run(() => api(`/categories/${c.id}`, { method: 'DELETE' }));
      }} aria-label={`Remove category ${c.name}`}>Remove category</button>}</header>
      {c.status === 'PENDING' && !c.fieldCut && <RosterEditor key={`${c.id}:${c.rosterMode}:${c.candidateIds.join(',')}`} category={c} refresh={refresh} />}
      {c.kind === 'SCORED' && <><table><thead><tr><th>Criterion</th><th>Points</th><th>Weight</th><th /></tr></thead><tbody>{c.criteria.map(cr => <tr key={cr.id}>
        <td>{cr.name}</td><td>{cr.minPoints}–{cr.maxPoints}</td><td>{cr.weight === null ? 'Equal' : cr.weight + '%'}</td><td>{c.status === 'PENDING' && <button className="link-btn" disabled={busy} onClick={() => {
          if (confirm(`Remove ${cr.name}?`)) void run(() => api(`/criteria/${cr.id}`, { method: 'DELETE' }));
        }}>Remove</button>}</td></tr>)}</tbody></table>
        {c.status === 'PENDING' && <AddCriterionForm categoryId={c.id} onChange={refresh} />}</>}
    </article>)}</div>
  </section>;
}

function RosterEditor({ category, refresh }: { category: EventCategory; refresh: () => void }) {
  const [mode, setMode] = useState(category.rosterMode);
  const [selected, setSelected] = useState(category.candidateIds);
  const candidates = useResource<{ id: number; number: number; name: string; isWithdrawn?: boolean }[]>(mode === 'SELECTED' ? `/events/${category.eventId}/cut-candidates` : null);
  const { run, busy, error } = useAction(refresh);
  return <form onSubmit={event => {
    event.preventDefault();
    void run(() => api(`/categories/${category.id}/roster`, { method: 'PUT', body: JSON.stringify({ mode, candidateIds: selected }) }));
  }}>
    <div className="toolbar">
      <label>Roster <select className="input" value={mode} onChange={event => setMode(event.target.value as typeof mode)}>
        <option value="ALL">All event candidates</option><option value="SELECTED">Select candidates</option><option value="CUT">From an advancement cut</option>
      </select></label>
      <button className="btn" disabled={busy || (mode === 'SELECTED' && !selected.length)}>Save roster</button>
    </div>
    {mode === 'SELECTED' && <div className="cut-picker">{candidates.data?.map(candidate => <label key={candidate.id}>
      <input type="checkbox" disabled={candidate.isWithdrawn && !selected.includes(candidate.id)} checked={selected.includes(candidate.id)} onChange={event => setSelected(event.target.checked ? [...selected, candidate.id] : selected.filter(id => id !== candidate.id))} /> #{candidate.number} {candidate.name}{candidate.isWithdrawn && ' · Withdrawn'}
    </label>)}</div>}
    {(error || candidates.error) && <p className="error" role="alert">{error || candidates.error}</p>}
  </form>;
}
