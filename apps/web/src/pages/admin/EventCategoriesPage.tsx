import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api/client';
import type { EventCategory, EventDetail, RoundKind } from '../../api/types';
import { useDebouncedCallback, useLiveUpdates } from '../../hooks/useLiveUpdates';
import { useResource } from '../../hooks/useResource';
import { useAdmin } from './AdminLayout';
import { AddCriterionForm } from './AddCriterionForm';
import { CandidatePhoto } from '../../components/CandidatePhoto';
import type { Tabulation } from '../../api/types';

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

export function EventCategoriesPage({ event, overview = false }: { event: EventDetail; overview?: boolean }) {
  const { reloadEvent, reloadEvents } = useAdmin();
  const cats = useResource<EventCategory[]>(`/events/${event.id}/categories`);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<RoundKind>('SCORED');
  const [dropExtremes, setDrop] = useState(false);
  const [rosterMode, setRosterMode] = useState<'ALL' | 'CUT'>('ALL');
  const refresh = () => { cats.reload(); reloadEvent(); reloadEvents(); };
  const { error, busy, run } = useAction(refresh);
  const [ballotVersion, setBallotVersion] = useState(0);
  const refreshBallots = useDebouncedCallback(() => setBallotVersion(v => v + 1));
  const liveRefresh = useDebouncedCallback(refresh);
  const connected = useLiveUpdates(event.id, notice => { if (['round', 'event', 'judges'].includes(notice.type)) liveRefresh(); if (overview) refreshBallots(); });
  useEffect(() => {
    if (connected) {
      liveRefresh();
      refreshBallots();
      return;
    }
    const interval = window.setInterval(() => { liveRefresh(); refreshBallots(); }, 15_000);
    return () => window.clearInterval(interval);
  }, [connected, liveRefresh, refreshBallots]);
  const list = cats.data ?? [];
  const link = `/admin/events/${event.id}`;
  function add(e: FormEvent) {
    e.preventDefault();
    void run(async () => {
      await api(`/events/${event.id}/categories`, { method: 'POST', body: JSON.stringify({ name, kind, rosterMode, dropExtremes: kind === 'SCORED' && dropExtremes }) });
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
        <button className="btn" disabled={busy || list.some(c => c.status !== 'PENDING')} onClick={() => patchEvent({ testingMode: !event.testingMode })}>{event.testingMode ? 'Turn off testing mode' : 'Turn on testing mode'}</button>
        <button className="btn primary" disabled={busy} onClick={() => { if (confirm(event.status === 'ACTIVE' ? 'Finish this event?' : 'Make this event live for judges?')) patchEvent({ status: event.status === 'ACTIVE' ? 'CLOSED' : 'ACTIVE' }); }}>{event.status === 'ACTIVE' ? 'Finish event' : 'Go live'}</button>
      </div>}
    </div>
    {overview ? <div className="toolbar"><Link to={link + '/categories'}>Set up categories</Link><Link to={link + '/cuts'}>Advancement cuts</Link><Link to={link + '/reports'}>Reports</Link></div> :
      <form className="form-panel" onSubmit={add}><h2 className="section-title">New category</h2>
        <div className="form-row"><label className="field">Category name<input className="input" required value={name} onChange={e => setName(e.target.value)} /></label>
          <label className="field">Scoring type<select className="input" value={kind} onChange={e => setKind(e.target.value as RoundKind)}><option value="SCORED">Scored criteria</option><option value="PAIR_VOTE">Pair vote</option></select></label></div>
        <label className="field">Initial roster<select className="input" value={rosterMode} onChange={e => setRosterMode(e.target.value as 'ALL' | 'CUT')}><option value="ALL">All event candidates</option><option value="CUT">From an advancement cut</option></select></label>
        {kind === 'SCORED' && <label><input type="checkbox" checked={dropExtremes} onChange={e => setDrop(e.target.checked)} /> Drop highest and lowest judge totals when eligible</label>}
        <div className="form-actions"><button className="btn primary" disabled={busy}>Add category</button></div>
      </form>}
    {(error || cats.error) && <p className="error" role="alert">{error || cats.error}</p>}
    {cats.data && !list.length && <p className="empty">{overview ? <Link to={link + '/categories'}>Add the first category</Link> : 'No categories yet.'}</p>}
    <div className="stack">{list.map(c => <article className="panel" key={c.id}>
      <header><div><h2>{c.name}</h2><p className="sub">{statusLabel[c.status]} · {c.kind === 'PAIR_VOTE' ? 'Pair vote' : 'Scored criteria'} · {fieldLabel(c)} · {c.judgeIds.length} assigned judges</p></div>
      {overview ? <button className="btn" disabled={busy || event.status !== 'ACTIVE' || (c.status === 'PENDING' && c.rosterMode === 'CUT' && !c.fieldCut)} onClick={() => {
        const action = c.status === 'PENDING' ? 'open' : c.status === 'OPEN' ? 'close' : 'reopen';
        if (action === 'open' || confirm(`${action === 'close' ? 'Finalize' : 'Reopen'} ${c.name}?`)) void run(() => api(`/categories/${c.id}/${action}`, { method: 'POST' }));
      }}>{c.status === 'PENDING' ? 'Open' : c.status === 'OPEN' ? 'Finalize' : 'Reopen'} {c.name}</button> :
      c.status === 'PENDING' && !c.fieldCut && <button className="link-btn danger" disabled={busy} onClick={() => {
        if (confirm(`Remove ${c.name} and its criteria from setup?`)) void run(() => api(`/categories/${c.id}`, { method: 'DELETE' }));
      }} aria-label={`Remove category ${c.name}`}>Remove category</button>}</header>
      {overview && c.status !== 'PENDING' && <><LiveCategory category={c} version={ballotVersion} eligibleSources={list.filter(source => source.status === 'CLOSED' && source.kind === 'SCORED')} />
        {event.testingMode && c.status === 'OPEN' && <button className="link-btn" disabled={busy} onClick={() => {
          if (confirm(`Delete rehearsal scores and votes in ${c.name}?`)) void run(() => api(`/categories/${c.id}/clear-rehearsal`, { method: 'POST' }));
        }}>Clear rehearsal ballots</button>}</>}
      {!overview && c.status === 'PENDING' && !c.fieldCut && <RosterEditor key={`${c.id}:${c.rosterMode}:${c.candidateIds.join(',')}`} category={c} refresh={refresh} />}
      {!overview && c.kind === 'SCORED' && <><table><thead><tr><th>Criterion</th><th>Points</th><th>Weight</th><th /></tr></thead><tbody>{c.criteria.map(cr => <tr key={cr.id}>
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
  const candidates = useResource<{ id: number; number: number; name: string }[]>(mode === 'SELECTED' ? `/events/${category.eventId}/cut-candidates` : null);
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
      <input type="checkbox" checked={selected.includes(candidate.id)} onChange={event => setSelected(event.target.checked ? [...selected, candidate.id] : selected.filter(id => id !== candidate.id))} /> #{candidate.number} {candidate.name}
    </label>)}</div>}
    {(error || candidates.error) && <p className="error" role="alert">{error || candidates.error}</p>}
  </form>;
}

function LiveCategory({ category, version, eligibleSources }: { category: EventCategory; version: number; eligibleSources: EventCategory[] }) {
  const tab = useResource<Tabulation>(`/categories/${category.id}/tabulation?v=${version}`);
  const { run, busy, error } = useAction(tab.reload);
  const [seedSource, setSeedSource] = useState('');
  const t = tab.data;
  const open = category.status === 'OPEN';
  return <div>
    {(error || tab.error) && <p className="error" role="alert">{error || tab.error} <button className="link-btn" onClick={tab.reload}>Retry</button></p>}
    {!t && !tab.error && <p className="muted">Loading standings and judge progress…</p>}
    {t && <div className="overview-category-details">
      <div>
        <h3 className="section-title">{category.kind === 'PAIR_VOTE' ? 'Pair outcomes' : 'Standings'}</h3>
        <p className="muted">{open ? 'Provisional results' : 'Finalized results'}</p>
        {category.kind === 'PAIR_VOTE' ? <>
          {open && t.pairs.every(p => p.castA + p.castB === 0) && <div className="toolbar">
            <label>Pair draw <select className="input" value={seedSource} onChange={e => setSeedSource(e.target.value)}>
              <option value="">Random</option>{eligibleSources.map(source => <option key={source.id} value={source.id}>Seed by {source.name}</option>)}
            </select></label>
            <button className="btn" disabled={busy} onClick={() => void run(() => api(`/categories/${category.id}/draw-pairs`, {
              method: 'POST', body: JSON.stringify(seedSource ? { method: 'RANKED', sourceCategoryId: Number(seedSource) } : { method: 'RANDOM' }),
            }))}>{t.pairs.length ? 'Redraw pairs' : 'Draw pairs'}</button>
          </div>}
          {t.pairs.map(p => <p key={p.id}>{p.a.name} ({p.votesA}) vs {p.b.name} ({p.votesB}) {p.tied ? '· Tied' : p.winnerId ? `· ${p.winnerId === p.a.id ? p.a.name : p.b.name} wins` : ''}</p>)}
        </> : t.standings.length ? <>
          <div className="table-wrap overview-category-standings" tabIndex={0} role="region" aria-label={`${category.name} standings`}>
            <table className="category-ranking-table"><thead><tr><th scope="col">Rank</th><th scope="col">No.</th><th scope="col">Candidate</th><th scope="col">Score / 100</th></tr></thead>
              <tbody>{t.standings.map(row => <tr key={row.candidateId}><td>{row.rank}</td><td>{row.number}</td><td><div className="identity">
                <CandidatePhoto name={row.name} src={row.thumbUrl} size={28} /><span>{row.name}</span>
              </div></td><td>{row.score.toFixed(2)}</td></tr>)}</tbody>
            </table>
          </div>
          <Link className="link-btn" to={`reports?view=category&category=${category.id}`}>Full category report</Link>
        </> : <p className="muted">Standings appear when an assigned judge submits.</p>}
      </div>
      <div>
        <h3 className="section-title">Judge progress</h3>
        <ul className="rows">{t.judges.filter(j => category.judgeIds.includes(j.id)).map(j => <li className="row" key={j.id}>
          <span className="grow">{j.name}</span><span>{j.done ? 'Submitted' : `${j.scored}/${j.required}`}</span>
          {open && j.done && <button className="link-btn" disabled={busy} onClick={() => {
            if (confirm(`Unlock ${j.name}'s ballot for ${category.name}?`)) void run(() => api(`/categories/${category.id}/unlock`, { method: 'POST', body: JSON.stringify({ judgeId: j.id }) }));
          }}>Unlock</button>}
        </li>)}</ul>
      </div>
    </div>}
  </div>;
}
