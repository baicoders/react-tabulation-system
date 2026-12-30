import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api/client';
import { STATUS_LABEL, type EventCategory, type EventDetail, type Tabulation } from '../../api/types';
import { Initial } from '../../components/Initial';
import { CandidatePhoto } from '../../components/CandidatePhoto';
import { useDebouncedCallback, useLiveUpdates } from '../../hooks/useLiveUpdates';
import { useResource } from '../../hooks/useResource';
import { formatDateTime } from '../../lib/format';
import { useAdmin } from './AdminLayout';
import { useAction } from './EventCategoriesPage';

const blockers = {
  CUT: { text: 'Waiting for a cut', label: 'Prepare cut', route: 'cuts' },
  JUDGES: { text: 'Assign at least one judge', label: 'Review judges', route: 'judges' },
  CRITERIA: { text: 'Add at least one criterion', label: 'Review criteria', route: 'categories' },
  WEIGHTS: { text: 'Set criterion weights to total 100%, or leave all blank', label: 'Review criteria', route: 'categories' },
  EMPTY: { text: 'The roster is empty', label: 'Review roster', route: 'categories' },
  ODD: { text: 'Pair voting requires an even roster', label: 'Review roster', route: 'categories' },
};

const programStates = [
  { state: 'current', label: 'Open for judging' },
  { state: 'ready', label: 'Pending, roster known' },
  { state: 'planned', label: 'Waiting for a cut' },
  { state: 'done', label: 'Finalized' },
] as const;

type Snapshot = { status: EventCategory['status']; data: Tabulation | null; error: string | null };

function ReadTabulation({ category, version, onResult }: {
  category: EventCategory; version: string; onResult: (id: number, snapshot: Snapshot) => void;
}) {
  const { data, error } = useResource<Tabulation>(`/categories/${category.id}/tabulation?v=${version}`);
  useEffect(() => {
    if (data || error) onResult(category.id, { status: category.status, data, error });
  }, [category.id, category.status, data, error, onResult]);
  return null;
}

function openBlocker(category: EventCategory) {
  return category.status === 'PENDING'
    ? category.openBlocker ?? (category.rosterMode === 'CUT' && !category.fieldCut ? 'CUT' : null)
    : null;
}

function finalizeBlocker(t: Tabulation | null, kind: EventCategory['kind']) {
  if (!t) return 'Waiting for ballot progress';
  if (t.pairTies.length) return 'Resolve tied pairs before finalizing';
  if (kind === 'PAIR_VOTE' && !t.drawn) return 'Draw pairs before finalizing';
  if (!t.complete || (kind === 'SCORED' && t.standings.length !== t.entries)) return 'Waiting for assigned judges to submit';
  return null;
}

export function EventOverviewPage({ event }: { event: EventDetail }) {
  const { reloadEvent, reloadEvents } = useAdmin();
  const cats = useResource<EventCategory[]>(`/events/${event.id}/categories`);
  const [correcting, setCorrecting] = useState<number | null>(null);
  const [selection, setSelection] = useState<number | null>(null);
  const [snapshots, setSnapshots] = useState<Record<number, Snapshot>>({});
  const [versions, setVersions] = useState<Record<number, number>>({});
  const [allVersion, setAllVersion] = useState(0);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const dirtyCategories = useRef(new Set<number>());
  const refreshCategory = (id: number) => setVersions(old => ({ ...old, [id]: (old[id] ?? 0) + 1 }));
  const refreshAll = useDebouncedCallback(() => {
    cats.reload();
    reloadEvent();
    reloadEvents();
    setAllVersion(n => n + 1);
  });
  const refreshDirty = useDebouncedCallback(() => {
    const ids = [...dirtyCategories.current];
    dirtyCategories.current.clear();
    setVersions(old => {
      const next = { ...old };
      for (const id of ids) next[id] = (next[id] ?? 0) + 1;
      return next;
    });
  });
  const connected = useLiveUpdates(event.id, notice => {
    if ((notice.type === 'scores' || notice.type === 'votes') && notice.roundId) {
      dirtyCategories.current.add(notice.roundId);
      refreshDirty();
    } else refreshAll();
  });
  useEffect(() => {
    if (connected) { refreshAll(); return; }
    const timer = window.setInterval(refreshAll, 15_000);
    return () => window.clearInterval(timer);
  }, [connected, refreshAll]);
  useEffect(() => {
    if (cats.data && !cats.error) setUpdatedAt(new Date());
  }, [cats.data, cats.error]);
  const onResult = useCallback((id: number, snapshot: Snapshot) => {
    setSnapshots(old => ({ ...old, [id]: snapshot }));
    if (snapshot.data && !snapshot.error) setUpdatedAt(new Date());
  }, []);
  const { run, busy, error } = useAction(refreshAll);
  const categories = cats.data ?? [];
  const open = categories.filter(c => c.status === 'OPEN');
  const finalized = categories.filter(c => c.status === 'CLOSED');
  const pending = categories.filter(c => c.status === 'PENDING');
  const selected = categories.find(c => c.id === selection) ?? open[0]
    ?? pending.find(c => !openBlocker(c)) ?? pending[0] ?? finalized.at(-1);
  const snapshotFor = (c: EventCategory) => snapshots[c.id]?.status === c.status ? snapshots[c.id] : undefined;
  const selectedSnapshot = selected && snapshotFor(selected);
  const assigned = open.reduce((sum, c) => sum + c.judgeIds.length, 0);
  const submitted = open.reduce((sum, c) => sum + (snapshotFor(c)?.data?.judges.filter(j => j.done).length ?? 0), 0);
  const progressReady = open.every(c => snapshotFor(c)?.data && !snapshotFor(c)?.error);
  const selectedBlocker = selected && openBlocker(selected);
  const maxField = Math.max(1, event._count.candidates, ...categories.map(c => c.entries));
  const changeStatus = () => {
    if (confirm(event.status === 'ACTIVE' ? 'Finish this event?' : 'Make this event live for judges?'))
      void run(() => api(`/events/${event.id}`, { method: 'PATCH', body: JSON.stringify({ status: event.status === 'ACTIVE' ? 'CLOSED' : 'ACTIVE' }) }));
  };

  return <section>
    {categories.filter(c => c.status === 'OPEN' || (c.status === 'CLOSED' && c.id === selected?.id)).map(c =>
      <ReadTabulation key={`${c.id}:${c.status}`} category={c} version={`${allVersion}-${versions[c.id] ?? 0}`} onResult={onResult} />)}
    <div className="title-row">
      <div><h1>{event.name}</h1>
        <p className="sub">{[event.date && formatDateTime(event.date), event.venue, STATUS_LABEL[event.status], event.testingMode && 'Testing mode'].filter(Boolean).join(' · ')}</p>
      </div>
      <div className="actions">
        <button className="btn" disabled={busy || !cats.data || categories.some(c => c.status !== 'PENDING')} onClick={() =>
          void run(() => api(`/events/${event.id}`, { method: 'PATCH', body: JSON.stringify({ testingMode: !event.testingMode }) }))}>
          {event.testingMode ? 'Turn off testing mode' : 'Turn on testing mode'}
        </button>
        <button className="btn primary" disabled={busy || (event.status === 'ACTIVE' && (!cats.data || open.length > 0))} onClick={changeStatus}>
          {event.status === 'ACTIVE' ? 'Finish event' : event.status === 'CLOSED' ? 'Make live again' : 'Go live'}
        </button>
        {event.status === 'ACTIVE' && open.length > 0 && <p className="meta">Finalize open categories before finishing the event.</p>}
      </div>
    </div>
    {error && <p className="error" role="alert">{error}</p>}
    <div className="with-rail">
    <div className="stack">
      <div className="kpis">
        <div className="kpi"><div className="kpi-label">Candidates</div><div className="kpi-value">{event._count.candidates}</div><div className="kpi-note">{event.groups.map(group => group.name).join(" · ") || "No groups yet"}</div></div>
        <div className="kpi"><div className="kpi-label">Categories finalized</div><div className="kpi-value">{cats.data ? `${finalized.length}/${categories.length}` : '—'}</div></div>
        <div className="kpi"><div className="kpi-label">Ballots submitted</div><div className="kpi-value">{open.length && progressReady ? `${submitted}/${assigned}` : '—'}</div>
          <div className="kpi-note">{open.length ? `Across ${open.length} open ${open.length === 1 ? 'category' : 'categories'}` : 'No category open'}</div></div>
      </div>
      <section className="panel">
        <header><div><h2>Program</h2><p className="muted">{open.length ? open.map(c => c.name).join(", ") + (open.length === 1 ? " is open." : " are open.") : pending.length ? "Select a category to see its next action." : "No category open."}</p></div><span className="meta" role="status">
          {connected ? 'Live connection' : 'Reconnecting · checking every 15 seconds'}
          {updatedAt && ` · Updated ${updatedAt.toLocaleTimeString()}`}
        </span></header>
        {cats.error && <p className="error" role="alert">{cats.error} <button className="link-btn" onClick={refreshAll}>Retry</button></p>}
        {!cats.data && !cats.error && <p>Loading program…</p>}
        {cats.data && !categories.length && <Link to="categories">Add the first category</Link>}
        {categories.length > 0 && <ol className="ladder overview-program">{categories.map(c => {
          const blocker = openBlocker(c);
          const t = snapshotFor(c)?.data;
          const status = c.status === 'OPEN' ? (t && !finalizeBlocker(t, c.kind) ? 'Ready to finalize' : 'Open')
            : c.status === 'CLOSED' ? 'Finalized' : blocker ? blockers[blocker].text : 'Ready to open';
          const size = c.status === 'PENDING' && c.rosterMode === 'ALL' ? event._count.candidates : c.entries;
          return <li key={c.id}>
            <button type="button" className="rung overview-program-row" data-state={c.status === 'OPEN' ? 'current' : blocker === 'CUT' ? 'planned' : c.status === 'CLOSED' ? 'done' : 'ready'} aria-pressed={selected?.id === c.id} onClick={() => setSelection(c.id)}>
              <span className="rung-name">{c.name}<span className="sub">{status}</span></span>
              <span className="rung-track" aria-hidden="true">{blocker === 'CUT' ? <span className="rung-bar roster-unknown" /> : size > 0 && <span className="rung-bar" style={{ display: 'block', width: `${size / maxField * 100}%` }} />}</span>
              <span className="rung-count">{blocker === 'CUT' ? 'Roster pending' : `${size} candidates`}
                {c.fieldCut && <span className="sub">{c.fieldCut.name}{c.destinationCorrected && ' · Roster corrected'}</span>}
                {c.status === 'OPEN' && <span className="sub">{t ? `${t.judges.filter(j => j.done).length}/${c.judgeIds.length} submitted` : 'Loading ballots…'}</span>}
              </span>
            </button>
          </li>;
        })}</ol>}
        {categories.length > 0 && <div className="program-key">
          <p className="meta">Bar length shows roster size when known. The outline around a row marks the selected category.</p>
          <ul className="legend program-legend" aria-label="Program legend">
            {programStates.map(({ state, label }) => <li key={state} data-state={state}>
              <span className="rung-bar" aria-hidden="true" />{label}
            </li>)}
          </ul>
        </div>}
        {selected && <>
          <div className="form-actions">
            {selected.destinationCorrectionAvailable ? <button className="btn" onClick={() => setCorrecting(selected.id)}>Correct destination roster</button> : selectedBlocker && <Link className="btn" to={selectedBlocker === 'CUT' ? `cuts?target=${selected.id}` : blockers[selectedBlocker].route}>{blockers[selectedBlocker].label}</Link>}
            <button className="btn primary" disabled={busy || event.status !== 'ACTIVE' || !!selectedBlocker ||
              (selected.status === 'OPEN' && (!!selectedSnapshot?.error || !!finalizeBlocker(selectedSnapshot?.data ?? null, selected.kind)))} onClick={() => {
              const action = selected.status === 'PENDING' ? 'open' : selected.status === 'OPEN' ? 'close' : 'reopen';
              if (action === 'open' || confirm(`${action === 'close' ? 'Finalize' : 'Reopen'} ${selected.name}?`)) {
                setSelection(selected.id);
                void run(() => api(`/categories/${selected.id}/${action}`, { method: 'POST' }));
              }
            }}>{selected.status === 'PENDING' ? 'Open' : selected.status === 'OPEN' ? 'Finalize' : 'Reopen'} {selected.name}</button>
          </div>
        {event.status !== 'ACTIVE' && <p className="meta">Make the event live before opening categories.</p>}
        {selectedBlocker && <p className="meta">{blockers[selectedBlocker].text}</p>}
        {correcting === selected.id && <DestinationCorrection key={selected.id} category={selected} onClose={() => setCorrecting(null)} onSaved={refreshAll} />}
        {selected.status === 'OPEN' && <p className="meta">{selectedSnapshot?.error ? 'Refresh ballot progress before finalizing' : finalizeBlocker(selectedSnapshot?.data ?? null, selected.kind) ?? 'Ready to finalize'}</p>}
        </>}
      </section>
      {selected && <article className="panel" key={selected.id}>
        <header><div><h2>{selected.name}</h2><p className="sub">{selected.kind === 'PAIR_VOTE' ? 'Pair vote' : 'Scored criteria'} · {selected.judgeIds.length} assigned judges</p></div>
        </header>
        {selected.status !== 'PENDING' && <LiveCategory category={selected}
          tab={selectedSnapshot ?? { data: null, error: null }} refresh={() => refreshCategory(selected.id)}
          eligibleSources={finalized.filter(c => c.kind === 'SCORED')} />}
        {event.testingMode && selected.status === 'OPEN' && <button className="link-btn" disabled={busy} onClick={() => {
          if (confirm(`Clear rehearsal ballots for ${selected.name}?`)) void run(() => api(`/categories/${selected.id}/clear-rehearsal`, { method: 'POST' }));
        }}>Clear rehearsal ballots</button>}
      </article>}
    </div>
    <aside className="stack">
      <div className="rail-block">
        <div className="section-title overview-rail-heading">
          <span>{selected?.status === 'OPEN' ? `Judges in ${selected.name}` : 'Judges'}</span>
          <Link className="link-btn" to="judges">Manage</Link>
        </div>
        <div className="panel">
          {selected?.status === 'OPEN' ? <JudgeProgress key={selected.id} category={selected} tab={selectedSnapshot} refresh={() => refreshCategory(selected.id)} />
            : <p className="muted">{event._count.judges} assigned to the event. Select an open category to see ballot progress.</p>}
        </div>
      </div>
          {event.groups.map((g) => {
            const total = g.values.reduce((sum, v) => sum + (v._count?.candidates ?? 0), 0);
            // Bars show each value's share of the whole field, so equal houses read as equal thirds.
            const top = Math.max(1, event._count.candidates);
            return (
              <div className="rail-block" key={g.id}>
                <div className="section-title">Candidates by {g.name.toLowerCase()}</div>
                <div className="panel" style={{ padding: '4px 16px' }}>
                  <div className="rows">
                    {g.values.map((v) => (
                      <div className="row" key={v.id} style={{ display: 'block' }}>
                        <div style={{ display: 'flex' }}>
                          <span>{v.name}</span>
                          <span className="end num">{v._count?.candidates ?? 0}</span>
                        </div>
                        <div className="share">
                          <span style={{ width: `${((v._count?.candidates ?? 0) / top) * 100}%` }} />
                        </div>
                      </div>
                    ))}
                  </div>
                  <p className="meta" style={{ padding: '4px 0 12px' }}>
                    {total} of {event._count.candidates} candidates have a {g.name.toLowerCase()}
                  </p>
                </div>
              </div>
            );
          })}

    </aside>
    </div>
  </section>;
}

function LiveCategory({ category, tab, refresh, eligibleSources }: { category: EventCategory; tab: { data: Tabulation | null; error: string | null }; refresh: () => void; eligibleSources: EventCategory[] }) {
  const { run, busy, error } = useAction(refresh);
  const [seedSource, setSeedSource] = useState('');
  const t = tab.data;
  const open = category.status === 'OPEN';
  return <div>
    {(error || tab.error) && <p className="error" role="alert">{error || tab.error} <button className="link-btn" onClick={refresh}>Retry</button></p>}
    {!t && !tab.error && <p className="muted">Loading standings and judge progress…</p>}
    {t && <div>
        <h3 className="section-title">{category.kind === 'PAIR_VOTE' ? 'Pair outcomes' : 'Standings'}</h3>
        <p className="muted">{open ? 'Provisional results' : 'Finalized results'}</p>
        {category.kind === 'PAIR_VOTE' ? <>
          {open && t.pairs.every(p => !p.voided && p.castA + p.castB === 0) && <div className="toolbar">
            <label>Pair draw <select className="input" value={seedSource} onChange={e => setSeedSource(e.target.value)}>
              <option value="">Random</option>{eligibleSources.map(source => <option key={source.id} value={source.id}>Seed by {source.name}</option>)}
            </select></label>
            <button className="btn" disabled={busy} onClick={() => void run(() => api(`/categories/${category.id}/draw-pairs`, {
              method: 'POST', body: JSON.stringify(seedSource ? { method: 'RANKED', sourceCategoryId: Number(seedSource) } : { method: 'RANDOM' }),
            }))}>{t.drawn ? 'Redraw pairs' : 'Draw pairs'}</button>
          </div>}
          {t.pairs.map(p => <p key={p.id}>{p.a.name} ({p.votesA}) vs {p.b.name} ({p.votesB}) {p.voided ? '· Voided after withdrawal' : p.tied ? '· Tied' : p.winnerId ? `· ${p.winnerId === p.a.id ? p.a.name : p.b.name} wins` : ''}</p>)}
          {t.unmatched?.map(candidate => <p key={candidate.id}>{candidate.name} · Unmatched</p>)}
          {t.drawn && !t.pairs.length && !t.unmatched?.length && <p>No active candidates to pair.</p>}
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
    </div>}
  </div>;
}

function JudgeProgress({ category, tab, refresh }: { category: EventCategory; tab?: Snapshot; refresh: () => void }) {
  const { run, busy, error } = useAction(refresh);
  return <>
    {(error || tab?.error) && <p className="error" role="alert">{error || tab?.error} <button className="link-btn" onClick={refresh}>Retry</button></p>}
    {!tab?.data && !tab?.error && <p className="muted">Loading judge progress…</p>}
    {tab?.data && <>
        <h3 className="section-title">Judge progress</h3>
        <ul className="rows">{tab.data.judges.filter(j => category.judgeIds.includes(j.id)).map((j, i) => <li className="row" key={j.id}>
          <Initial name={j.name} index={i} /><span className="grow">{j.name}</span><span>{j.done ? 'Submitted' : `${j.scored}/${j.required}`}</span>
          {j.done && <button className="link-btn" disabled={busy} onClick={() => {
            if (confirm(`Unlock ${j.name}'s ballot for ${category.name}?`)) void run(() => api(`/categories/${category.id}/unlock`, { method: 'POST', body: JSON.stringify({ judgeId: j.id }) }));
          }}>Unlock</button>}
        </li>)}</ul>

    </>}
  </>;
}

interface Correction {
  fingerprint: string;
  roster: { candidateId: number; isWithdrawn: boolean }[];
  candidates: { id: number; number: number; name: string; isWithdrawn: boolean }[];
}

function DestinationCorrection({ category, onClose, onSaved }: { category: EventCategory; onClose: () => void; onSaved: () => void }) {
  const path = `/categories/${category.id}/destination-correction`;
  const { data, error, reload } = useResource<Correction>(path);
  return <div className="panel">
    <h3>Correct destination roster</h3>
    <p className="sub">Changes apply to {category.name} only. The original cut and its other destinations remain in history.</p>
    {error && <p role="alert" className="error">{error} <button className="btn" onClick={reload}>Reload roster</button></p>}
    {!data && !error && <p role="status">Loading eligible candidates…</p>}
    {data && !error && <CorrectionForm key={data.fingerprint} path={path} data={data} onClose={onClose} onSaved={onSaved} reload={reload} />}
    {(!data || error) && <button className="btn" onClick={onClose}>Cancel</button>}
  </div>;
}

function CorrectionForm({ path, data, onClose, onSaved, reload }: {
  path: string; data: Correction; onClose: () => void; onSaved: () => void; reload: () => void;
}) {
  const [ids, setIds] = useState(() => data.roster.filter(entry => !entry.isWithdrawn).map(entry => entry.candidateId));
  const [reason, setReason] = useState('');
  const { run, busy, error } = useAction(() => { onSaved(); onClose(); });
  return <form onSubmit={e => {
    e.preventDefault();
    void run(() => api(path, { method: 'PUT', body: JSON.stringify({ candidateIds: ids, fingerprint: data.fingerprint, reason }) }));
  }}>
    <fieldset><legend>Destination candidates</legend>
      {data.candidates.map(candidate => <div key={candidate.id}><label>
        <input type="checkbox" disabled={candidate.isWithdrawn} checked={ids.includes(candidate.id)}
          onChange={e => setIds(e.target.checked ? [...ids, candidate.id] : ids.filter(id => id !== candidate.id))} />
        {' '}#{candidate.number} {candidate.name}{candidate.isWithdrawn && ' · Withdrawn'}
      </label></div>)}
    </fieldset>
    <label className="field">Correction reason<textarea className="input" value={reason} onChange={e => setReason(e.target.value)} maxLength={200} required /></label>
    {error && <p className="error" role="alert">{error} <button type="button" className="btn" onClick={reload}>Reload roster</button></p>}
    <div className="form-actions"><button className="btn" type="button" onClick={onClose}>Cancel</button>
      <button className="btn primary" disabled={busy || !ids.length || !reason.trim()}>Save correction</button></div>
  </form>;
}
