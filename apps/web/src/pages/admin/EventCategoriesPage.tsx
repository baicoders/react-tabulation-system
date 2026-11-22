import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api/client';
import type { EventCategory, EventDetail, RoundKind } from '../../api/types';
import { useDebouncedCallback, useLiveUpdates } from '../../hooks/useLiveUpdates';
import { useResource } from '../../hooks/useResource';
import { useAdmin } from './AdminLayout';
import { AddCriterionForm } from './RoundsPage';
import type { Tabulation } from './EventOverviewPage';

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
  return c.fieldCut ? `${c.entries} candidates · ${c.fieldCut.name}` : c.status === 'PENDING' ? 'All event candidates at opening' : `${c.entries} candidates`;
}

export function EventCategoriesPage({ event, overview = false }: { event: EventDetail; overview?: boolean }) {
  const { reloadEvent, reloadEvents } = useAdmin();
  const cats = useResource<EventCategory[]>(`/events/${event.id}/categories`);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<RoundKind>('SCORED');
  const [dropExtremes, setDrop] = useState(false);
  const refresh = () => { cats.reload(); reloadEvent(); reloadEvents(); };
  const { error, busy, run } = useAction(refresh);
  const [ballotVersion, setBallotVersion] = useState(0);
  const refreshBallots = useDebouncedCallback(() => setBallotVersion(v => v + 1));
  const liveRefresh = useDebouncedCallback(refresh);
  useLiveUpdates(event.id, notice => { if (['round', 'event', 'judges'].includes(notice.type)) liveRefresh(); if (overview) refreshBallots(); });
  const list = cats.data ?? [];
  const link = `/admin/events/${event.id}`;
  function add(e: FormEvent) {
    e.preventDefault();
    void run(async () => {
      await api(`/events/${event.id}/categories`, { method: 'POST', body: JSON.stringify({ name, kind, dropExtremes: kind === 'SCORED' && dropExtremes }) });
      setName('');
    });
  }
  function patchEvent(changes: object) {
    void run(() => api(`/events/${event.id}`, { method: 'PATCH', body: JSON.stringify(changes) }));
  }
  return <section>
    <div className="title-row"><div><h1>{overview ? event.name : 'Categories and criteria'}</h1>
      <p className="sub">{overview ? `${list.filter(c => c.status === 'OPEN').length} open categories · ${event.status === 'ACTIVE' ? 'Event is live' : event.status === 'DRAFT' ? 'Setting up' : 'Event finished'}` : 'Set the ballot for each performance. Assign its judges on the Judges page.'}</p></div>
      {overview && <div className="actions">
        <button className="btn" disabled={busy} onClick={() => patchEvent({ testingMode: !event.testingMode })}>{event.testingMode ? 'Turn off testing mode' : 'Turn on testing mode'}</button>
        <button className="btn primary" disabled={busy} onClick={() => { if (confirm(event.status === 'ACTIVE' ? 'Finish this event?' : 'Make this event live for judges?')) patchEvent({ status: event.status === 'ACTIVE' ? 'CLOSED' : 'ACTIVE' }); }}>{event.status === 'ACTIVE' ? 'Finish event' : 'Go live'}</button>
      </div>}
    </div>
    {overview ? <div className="toolbar"><Link to={link + '/categories'}>Set up categories</Link><Link to={link + '/cuts'}>Advancement cuts</Link><Link to={link + '/reports'}>Reports</Link></div> :
      <form className="form-panel" onSubmit={add}><h2 className="section-title">New category</h2>
        <div className="form-row"><label className="field">Category name<input className="input" required value={name} onChange={e => setName(e.target.value)} /></label>
          <label className="field">Scoring type<select className="input" value={kind} onChange={e => setKind(e.target.value as RoundKind)}><option value="SCORED">Scored criteria</option><option value="PAIR_VOTE">Pair vote</option></select></label></div>
        {kind === 'SCORED' && <label><input type="checkbox" checked={dropExtremes} onChange={e => setDrop(e.target.checked)} /> Drop highest and lowest judge totals when eligible</label>}
        <div className="form-actions"><button className="btn primary" disabled={busy}>Add category</button></div>
      </form>}
    {(error || cats.error) && <p className="error" role="alert">{error || cats.error}</p>}
    {cats.data && !list.length && <p className="empty">{overview ? <Link to={link + '/categories'}>Add the first category</Link> : 'No categories yet.'}</p>}
    <div className="stack">{list.map(c => <article className="panel" key={c.id}>
      <header><div><h2>{c.name}</h2><p className="sub">{statusLabel[c.status]} · {c.kind === 'PAIR_VOTE' ? 'Pair vote' : 'Scored criteria'} · {fieldLabel(c)} · {c.judgeIds.length} assigned judges</p></div>
      {overview ? <button className="btn" disabled={busy} onClick={() => {
        const action = c.status === 'PENDING' ? 'open' : c.status === 'OPEN' ? 'close' : 'reopen';
        if (action === 'open' || confirm(`${action === 'close' ? 'Finalize' : 'Reopen'} ${c.name}?`)) void run(() => api(`/event-categories/${c.id}/${action}`, { method: 'POST' }));
      }}>{c.status === 'PENDING' ? 'Open' : c.status === 'OPEN' ? 'Finalize' : 'Reopen'} {c.name}</button> :
      c.status === 'PENDING' && !c.fieldCut && <button className="link-btn danger" disabled={busy} onClick={() => {
        if (confirm(`Remove ${c.name} and its criteria from setup?`)) void run(() => api(`/event-categories/${c.id}`, { method: 'DELETE' }));
      }}>Remove category</button>}</header>
      {overview && c.status === 'OPEN' && <><LiveCategory category={c} version={ballotVersion} />
        {event.testingMode && <button className="link-btn" disabled={busy} onClick={() => {
          if (confirm(`Delete rehearsal scores and votes in ${c.name}?`)) void run(() => api(`/event-categories/${c.id}/clear-rehearsal`, { method: 'POST' }));
        }}>Clear rehearsal ballots</button>}</>}
      {!overview && c.kind === 'SCORED' && <><table><thead><tr><th>Criterion</th><th>Points</th><th>Weight</th><th /></tr></thead><tbody>{c.criteria.map(cr => <tr key={cr.id}>
        <td>{cr.name}</td><td>{cr.minPoints}–{cr.maxPoints}</td><td>{cr.weight === null ? 'Equal' : cr.weight + '%'}</td><td>{c.status === 'PENDING' && <button className="link-btn" disabled={busy} onClick={() => {
          if (confirm(`Remove ${cr.name}?`)) void run(() => api(`/criteria/${cr.id}`, { method: 'DELETE' }));
        }}>Remove</button>}</td></tr>)}</tbody></table>
        {c.status === 'PENDING' && <AddCriterionForm categoryId={c.rubricId} onChange={refresh} />}</>}
    </article>)}</div>
  </section>;
}

function LiveCategory({ category, version }: { category: EventCategory; version: number }) {
  const tab = useResource<Tabulation>(`/rounds/${category.id}/tabulation?v=${version}`);
  const { run, busy, error } = useAction(tab.reload);
  const t = tab.data;
  return <div>{(error || tab.error) && <p className="error" role="alert">{error || tab.error}</p>}
    {t && <>
      <div className="toolbar">{t.judges.filter(j => j.required || category.judgeIds.includes(j.id)).map(j => <span key={j.id}>{j.name} · {j.done ? 'Submitted' : `${j.scored}/${j.required}`} {j.done && <button className="link-btn" disabled={busy} onClick={() => {
        if (confirm(`Unlock ${j.name}'s ballot for ${category.name}?`)) void run(() => api(`/event-categories/${category.id}/unlock`, { method: 'POST', body: JSON.stringify({ judgeId: j.id }) }));
      }}>Unlock</button>}</span>)}</div>
      {category.kind === 'PAIR_VOTE' ? <>
        {!t.pairs.length && <button className="btn" disabled={busy} onClick={() => void run(() => api(`/event-categories/${category.id}/draw-pairs`, { method: 'POST' }))}>Draw pairs</button>}
        {t.pairs.map(p => <p key={p.id}>{p.a.name} ({p.votesA}) vs {p.b.name} ({p.votesB}) {p.tied && '· Tied'}</p>)}
      </> : t.standings.length > 0 && <details><summary>Submitted standings</summary><ol>{t.standings.map(s => <li key={s.candidateId} value={s.rank ?? undefined}>{s.name} · {s.score.toFixed(2)}</li>)}</ol></details>}
    </>}
  </div>;
}
