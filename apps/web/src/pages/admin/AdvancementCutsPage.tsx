import { useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../../api/client';
import type { EventCategory } from '../../api/types';
import { useResource } from '../../hooks/useResource';
import { useAction } from './EventCategoriesPage';
import { useAdmin } from './AdminLayout';

interface Candidate { id: number; number: number; name: string }
interface Preview { roster: (Candidate & { score: string | null; rank: number | null })[]; destinations: { id: number; name: string }[] }
interface Cut extends Preview { id: number; name: string; method: string; sourceIds: number[]; weights: string[]; count: number | null; includeTies: boolean; voidedAt: string | null; replacesId: number | null; correctionReason: string | null; actor: string }
function toggle(list: number[], id: number) { return list.includes(id) ? list.filter(i => i !== id) : [...list, id]; }

export function AdvancementCutsPage({ eventId }: { eventId: number }) {
  const root = `/events/${eventId}`;
  const { reloadEvent } = useAdmin();
  const categories = useResource<EventCategory[]>(root + '/categories');
  const candidates = useResource<Candidate[]>(root + '/cut-candidates');
  const cuts = useResource<Cut[]>(root + '/cuts');
  const [name, setName] = useState('');
  const [method, setMethod] = useState('RANKED');
  const [sources, setSources] = useState<number[]>([]);
  const [weights, setWeights] = useState<Record<number, string>>({});
  const [params] = useSearchParams();
  const [targets, setTargets] = useState<number[]>(() => {
    const target = Number(params.get('target'));
    return Number.isSafeInteger(target) && target > 0 ? [target] : [];
  });
  const [selected, setSelected] = useState<number[]>([]);
  const [count, setCount] = useState('5');
  const [replacing, setReplacing] = useState<number | null>(null);
  const [voiding, setVoiding] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const [voidReason, setVoidReason] = useState('');
  const [ties, setTies] = useState(false);
  const [reviewed, setPreview] = useState<(Preview & { fingerprint: string; request: string }) | null>(null);
  const { run, error, busy } = useAction(() => {});
  const all = categories.data ?? [];
  const ranked = method === 'RANKED';
  const manual = method === 'MANUAL';
  const possibleSources = all.filter(c => c.status === 'CLOSED' && (manual || c.kind === (ranked ? 'SCORED' : 'PAIR_VOTE')));
  const sourceIds = possibleSources.filter(c => sources.includes(c.id)).map(c => c.id);
  const eligible = new Set(possibleSources.filter(c => sourceIds.includes(c.id)).flatMap(c => c.candidateIds));
  const candidateIds = selected.filter(id => eligible.has(id));
  const possibleTargets = all.filter(c => c.status === 'PENDING' && c.rosterMode === 'CUT' && (!c.fieldCut || c.fieldCut.id === replacing));
  const targetIds = possibleTargets.filter(c => targets.includes(c.id)).map(c => c.id);
  const body = { name, method, targetIds, sourceIds, ...(ranked ? { weights: sourceIds.map(id => Number(weights[id] ?? '1')), count: Number(count), includeTies: ties } : manual ? { candidateIds } : {}), ...(replacing ? { replacesId: replacing, reason } : {}) };
  const request = JSON.stringify(body);
  const preview = reviewed?.request === request ? reviewed : null;
  function submit(e: FormEvent) {
    e.preventDefault();
    void run(async () => {
      if (!preview) {
        const snapshot = await api<Preview & { fingerprint: string }>(root + '/cuts/preview', { method: 'POST', body: request });
        setPreview({ ...snapshot, request });
        return;
      }
      setPreview(null);
      await api(root + '/cuts', { method: 'POST', body: JSON.stringify({ ...body, fingerprint: preview.fingerprint }) });
      setPreview(null); setName(''); setSources([]); setSelected([]); setTargets([]); setTies(false); setReplacing(null); setReason('');
      cuts.reload(); categories.reload(); reloadEvent();
    });
  }
  function prepareReplacement(cut: Cut) {
    setReplacing(cut.id);
    setName(cut.name); setMethod(cut.method); setSources(cut.sourceIds);
    setWeights(Object.fromEntries(cut.sourceIds.map((id, i) => [id, cut.weights[i] ?? '1'])));
    setTargets(cut.destinations.map(d => d.id)); setSelected(cut.roster.map(c => c.id));
    setCount(String(cut.count ?? 5)); setTies(cut.includeTies); setReason(''); setPreview(null);
    document.getElementById('cut-form')?.scrollIntoView();
  }
  return <section><div className="title-row"><div><h1>Advancement cuts</h1><p className="sub">Choose one field and apply it to one or more later categories.</p></div></div>
    <form className="form-panel" id="cut-form" onSubmit={submit} onChange={() => setPreview(null)}>
      <div className="form-row"><label className="field">Cut name<input className="input" required value={name} placeholder="Top 10 finalists" onChange={e => setName(e.target.value)} /></label>
        <label className="field">Selection method<select className="input" value={method} onChange={e => { setMethod(e.target.value); setSources([]); setSelected([]); }}><option value="RANKED">Finalized category scores</option><option value="MANUAL">Manual selection</option><option value="PAIR_WINNERS">Pair winners</option></select></label></div>
      {replacing && <label className="field">Reason for replacement<input className="input" required maxLength={200} value={reason} onChange={e => setReason(e.target.value)} /></label>}
      <h2 className="section-title">Source categories</h2>
      {ranked && <p className="muted">The ranking uses the weighted average of finalized scores out of 100. Candidates need a result in every source.</p>}
      {!possibleSources.length && <p>No eligible finalized categories yet.</p>}
      {possibleSources.map(c => <div className="toolbar" key={c.id}><label><input type={ranked || manual ? 'checkbox' : 'radio'} name={ranked || manual ? undefined : 'pair-source'} checked={sourceIds.includes(c.id)} onChange={() => setSources(ranked || manual ? toggle(sources, c.id) : [c.id])} /> {c.name}</label>
        {ranked && sourceIds.includes(c.id) && <label>Weight <input className="input num" style={{ width: 90 }} type="number" required min="0.0001" max="10000" step="0.0001" value={weights[c.id] ?? '1'} onChange={e => setWeights({ ...weights, [c.id]: e.target.value })} /></label>}</div>)}
      {ranked && <div className="toolbar"><label>Advance top <input className="input num" style={{ width: 80 }} type="number" required min="1" value={count} onChange={e => setCount(e.target.value)} /></label>
        <label><input type="checkbox" checked={ties} onChange={e => setTies(e.target.checked)} /> Include all ties at the cutoff</label></div>}
      {manual && <><h2 className="section-title">Candidates</h2><div className="cut-picker">{candidates.data?.filter(c => eligible.has(c.id)).map(c => <label key={c.id}>
        <input type="checkbox" checked={candidateIds.includes(c.id)} onChange={() => setSelected(toggle(selected, c.id))} /> #{c.number} {c.name}
      </label>)}</div></>}
      <h2 className="section-title">Destination categories</h2>
      {possibleTargets.length ? <div className="cut-picker">{possibleTargets.map(c => <label key={c.id}><input type="checkbox" checked={targetIds.includes(c.id)} onChange={() => setTargets(toggle(targets, c.id))} /> {c.name}</label>)}</div> : <p>No eligible pending destinations.</p>}
      {preview && <Roster result={preview} />}
      {(error || categories.error || candidates.error || cuts.error) && <p className="error" role="alert">{error || categories.error || candidates.error || cuts.error}</p>}
      <div className="form-actions"><button className="btn primary" disabled={busy || !targetIds.length || !sourceIds.length || (manual && !candidateIds.length)}>{preview ? replacing ? 'Replace cut' : 'Apply cut' : 'Preview roster'}</button>
        {replacing && <button className="btn" type="button" onClick={() => { setReplacing(null); setReason(''); setPreview(null); }}>Cancel replacement</button>}</div>
    </form>
    <h2>Cut history</h2><div className="stack">{cuts.data?.length === 0 && <p className="muted">No cuts applied yet.</p>}
    {cuts.data?.map(c => {
      const editable = !c.voidedAt && c.destinations.every(d => all.find(item => item.id === d.id)?.status === 'PENDING');
      return <article className="panel" key={c.id}><h3>{c.name}</h3>
        <p className="sub">Applied by {c.actor}{c.voidedAt ? ' · Voided' : ''}{c.replacesId ? ` · Replaces cut #${c.replacesId}` : ''}</p>
        <p>{c.method === 'MANUAL' ? 'Manual selection' : c.method === 'PAIR_WINNERS' ? 'Pair winners' : `Top ${c.count}`} · {c.sourceIds.map((id, i) => (all.find(item => item.id === id)?.name ?? id) + (c.weights[i] ? ` × ${c.weights[i]}` : '')).join(' + ')}</p>
        {c.correctionReason && <p>{c.correctionReason}</p>}
        <details><summary>{c.roster.length} candidates for {c.destinations.map(d => d.name).join(', ')}</summary><Roster result={c} /></details>
        {editable && <div className="toolbar"><button className="btn" onClick={() => prepareReplacement(c)}>Prepare replacement</button>
          <button className="btn" onClick={() => { setVoiding(c.id); setVoidReason(''); }}>Void cut</button></div>}
        {editable && voiding === c.id && <form className="toolbar" onSubmit={e => {
          e.preventDefault();
          void run(async () => {
            await api(root + `/cuts/${c.id}/void`, { method: 'POST', body: JSON.stringify({ reason: voidReason }) });
            setVoiding(null); cuts.reload(); categories.reload(); reloadEvent();
          });
        }}><label>Reason <input className="input" required maxLength={200} value={voidReason} onChange={e => setVoidReason(e.target.value)} /></label>
          <button className="btn" disabled={busy}>Confirm void</button><button type="button" className="btn" onClick={() => setVoiding(null)}>Cancel</button></form>}
      </article>;
    })}</div>
  </section>;
}

function Roster({ result }: { result: Preview }) {
  return <div className="panel"><h3>Selected roster</h3><p className="sub">{result.roster.length} candidates for {result.destinations.map(d => d.name).join(', ')}</p>
    <table><thead><tr><th>No.</th><th>Candidate</th><th>Cut rank</th><th>Cut score</th></tr></thead>
      <tbody>{result.roster.map(c => <tr key={c.id}><td>{c.number}</td><td>{c.name}</td><td>{c.rank ?? '—'}</td><td>{c.score === null ? '—' : Number(c.score).toFixed(2)}</td></tr>)}</tbody></table></div>;
}
