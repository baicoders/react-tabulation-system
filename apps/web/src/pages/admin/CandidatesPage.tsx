import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api/client';
import type { EventCategory, Group } from '../../api/types';
import { CandidatePhoto } from '../../components/CandidatePhoto';
import { ImportCandidates } from './ImportCandidates';
import { Pagination } from '../../components/Pagination';
import { useDebounced } from '../../hooks/useDebounced';
import { useLiveUpdates } from '../../hooks/useLiveUpdates';
import { useResource } from '../../hooks/useResource';
import { usePaginated } from '../../hooks/usePaginated';
import { plural } from '../../lib/format';
import { useAdmin } from './AdminLayout';

interface Candidate {
  id: number;
  number: number;
  name: string;
  isWithdrawn: boolean;
  thumbUrl: string | null;
  photoUrl: string | null;
  groups: { id: number; name: string; groupId: number }[];
}

export function CandidatesPage() {
  const { event, reloadEvent } = useAdmin();
  const [search, setSearch] = useState('');
  const [groupValueId, setGroupValueId] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [withdrawal, setWithdrawal] = useState<Candidate | null>(null);
  const [withdrawalNotice, setWithdrawalNotice] = useState('');
  const q = useDebounced(search);

  // Back to page 1 whenever the filter changes.
  useEffect(() => setPage(1), [q, groupValueId, pageSize, event?.id]);

  const { data, loading, error, reload } = usePaginated<Candidate>(event ? `/events/${event.id}/candidates` : null, {
    page,
    pageSize,
    q,
    groupValueId: groupValueId || undefined,
  });

  if (!event) return <p className="muted">Loading event…</p>;

  async function onUpload(candidateId: number, file: File | undefined) {
    if (!file) return;
    const form = new FormData();
    form.append('picture', file);
    try {
      await api(`/candidates/${candidateId}/picture`, { method: 'POST', body: form });
      setMessage(null);
      reload();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Upload failed');
    }
  }

  const withPhoto = data?.items.filter((c) => c.thumbUrl).length ?? 0;

  return (
    <section>
      {withdrawal && <WithdrawalDialog
        key={`${event.id}:${withdrawal.id}`}
        eventId={event.id}
        candidate={withdrawal}
        onCancel={() => setWithdrawal(null)}
        onSaved={() => {
          setWithdrawalNotice(`${withdrawal.name} ${withdrawal.isWithdrawn ? 'reinstated' : 'withdrawn'}.`);
          setWithdrawal(null);
          reload();
          reloadEvent();
        }}
      />}
      <div className="title-row">
        <div>
          <h1>Candidates</h1>
          <p className="sub">
            {plural(event._count.candidates, 'candidate')}
            {event.groups.length > 0 && ` in ${event.groups.map((g) => plural(g.values.length, g.name.toLowerCase())).join(' and ')}`}
          </p>
        </div>
        <div className="actions">
          <button className="btn" onClick={() => setImporting(true)} disabled={importing}>
            Import
          </button>
          <button className="btn primary" onClick={() => setAdding(true)} disabled={adding}>
            Add candidate
          </button>
        </div>
      </div>

      {importing && (
        <ImportCandidates
          event={event}
          onClose={() => setImporting(false)}
          onImported={() => {
            reload();
            reloadEvent();
          }}
        />
      )}

      {adding && (
        <AddCandidateForm
          eventId={event.id}
          groups={event.groups}
          nextNumber={event._count.candidates + 1}
          onClose={() => setAdding(false)}
          onAdded={() => {
            reload();
            reloadEvent();
          }}
        />
      )}

      <div className="toolbar">
        <input className="input" type="search" placeholder="Search by name or number" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search candidates" />
        {event.groups.length > 0 && (
          <select className="input" value={groupValueId} onChange={(e) => setGroupValueId(e.target.value)} aria-label="Filter by group">
            <option value="">Every group</option>
            {event.groups.map((g) => (
              <optgroup key={g.id} label={g.name}>
                {g.values.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        )}
        <span className="spacer" />
        {data && (
          <span className="muted">
            {plural(data.total, 'candidate')}
            {data.items.length > 0 && `, ${withPhoto} of ${data.items.length} on this page with a photo`}
          </span>
        )}
      </div>
      <div role="status">{withdrawalNotice && <p className="candidate-status">{withdrawalNotice}</p>}</div>
      {(error || message) && <p className="error">{error ?? message}</p>}

      <div className="table-wrap">
        <table aria-busy={loading}>
          <thead>
            <tr>
              <th className="n" style={{ width: 56 }}>No.</th>
              <th>Candidate</th>
              {event.groups.map((g) => (
                <th key={g.id} className="hide-phone">
                  {g.name}
                </th>
              ))}
              <th className="n" scope="col">Photo</th>
              {event.status !== 'CLOSED' && <th className="n" scope="col">Actions</th>}
            </tr>
          </thead>
          <tbody className={loading ? 'loading' : undefined}>
            {data?.items.map((c) => (
              <tr key={c.id}>
                <td className="n">{c.number}</td>
                <td>
                  <div className="identity">
                    <CandidatePhoto src={c.thumbUrl} photoUrl={c.photoUrl} name={c.name} size={40} />
                    <span>
                      <span className="name">{c.name}</span>
                      {c.isWithdrawn && <span className="sub">Withdrawn</span>}
                      {c.groups.length > 0 && <span className="sub phone-only">{c.groups.map((g) => g.name).join(' · ')}</span>}
                    </span>
                  </div>
                </td>
                {event.groups.map((g) => (
                  <td key={g.id} className="hide-phone">
                    {c.groups.find((v) => v.groupId === g.id)?.name ?? <span className="muted">-</span>}
                  </td>
                ))}
                <td className="n">
                  <label className="link-btn" style={{ cursor: 'pointer' }}>
                    {c.thumbUrl ? 'Replace' : 'Upload'}
                    <input type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => onUpload(c.id, e.target.files?.[0])} />
                  </label>
                </td>
                {event.status !== 'CLOSED' && <td className="n">
                  <button className="btn" type="button" onClick={() => {
                    setWithdrawalNotice('');
                    setWithdrawal(c);
                  }}>{c.isWithdrawn ? 'Reinstate' : 'Withdraw'}</button>
                </td>}
              </tr>
            ))}
            {!data &&
              Array.from({ length: 6 }, (_, i) => (
                <tr key={i}>
                  <td className="n"><span className="skeleton" style={{ width: 16, height: 14 }} /></td>
                  <td><div className="identity"><span className="skeleton" style={{ width: 40, height: 40, borderRadius: '50%' }} /><span className="skeleton" style={{ width: 140, height: 14 }} /></div></td>
                  {event.groups.map((g) => (
                    <td key={g.id} className="hide-phone"><span className="skeleton" style={{ width: 80, height: 14 }} /></td>
                  ))}
                  <td className="n"><span className="skeleton" style={{ width: 48, height: 14 }} /></td>
                  {event.status !== 'CLOSED' && <td className="n"><span className="skeleton" style={{ width: 72, height: 14 }} /></td>}
                </tr>
              ))}
          </tbody>
        </table>
        {data && data.items.length === 0 && (
          <div className="empty" style={{ marginTop: 8 }}>
            {data.total === 0 && !q && !groupValueId ? (
              <span>
                No candidates yet. Add them one by one, or set up <Link className="link-btn" to="../groups">groups</Link> first so each candidate gets a house and level.
              </span>
            ) : (
              'No candidates match this search.'
            )}
          </div>
        )}
      </div>
      {data && data.total > 0 && (
        <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPageChange={setPage} onPageSizeChange={setPageSize} />
      )}
    </section>
  );
}

function WithdrawalDialog({ eventId, candidate, onCancel, onSaved }: {
  eventId: number;
  candidate: Candidate;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const reinstate = candidate.isWithdrawn;
  const dialog = useRef<HTMLDialogElement>(null);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const categories = useResource<EventCategory[]>(reinstate ? `/events/${eventId}/categories` : null);
  const blockers = categories.data?.filter(category => category.status === 'OPEN' && category.candidateIds.includes(candidate.id)) ?? [];
  const checking = reinstate && (categories.loading || (!categories.data && !categories.error));
  const blocked = reinstate && (checking || Boolean(categories.error) || blockers.length > 0);
  const title = reinstate ? 'Reinstate candidate' : 'Withdraw candidate';
  const busyLabel = reinstate ? 'Reinstating…' : 'Withdrawing…';

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  useLiveUpdates(reinstate ? eventId : null, notice => {
    if (notice.type === 'round' || notice.type === 'event') categories.reload();
  });

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (saving || blocked || (!reinstate && !reason.trim())) return;
    setSaving(true);
    setError('');
    try {
      await api(`/candidates/${candidate.id}/withdrawal`, { method: 'POST',
        body: JSON.stringify(reinstate ? { isWithdrawn: false } : { isWithdrawn: true, reason }) });
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not change eligibility.');
      if (reinstate) categories.reload();
      setSaving(false);
    }
  }

  return <dialog className="withdrawal-dialog" ref={dialog} onCancel={e => {
    e.preventDefault();
    if (!saving) onCancel();
  }} aria-labelledby="withdrawal-title" aria-describedby="withdrawal-description">
    <form onSubmit={submit}>
      <header>
        <h2 id="withdrawal-title">{title}</h2>
        <p className="withdrawal-candidate">#{candidate.number} · {candidate.name}</p>
      </header>
      {reinstate ? <p id="withdrawal-description">This restores eligibility for future selection and for pending categories where the candidate already has a roster spot. Finalized results and applied cuts stay as recorded.</p> : <>
        <p id="withdrawal-description">This candidate will become ineligible for ongoing and future categories. Finalized results and existing ballots will be preserved.</p>
        <label className="field">Reason for withdrawal<textarea className="input" required maxLength={500} value={reason} disabled={saving} onChange={e => setReason(e.target.value)} /></label>
      </>}
      {checking && <p role="status" className="meta">Checking open categories…</p>}
      {reinstate && categories.error && !checking && <div role="alert" className="notice">
        Could not check open categories. <button type="button" className="link-btn" onClick={categories.reload}>Try again</button>
      </div>}
      {!checking && !categories.error && blockers.length > 0 && <div role="status" className="notice">
        <p>Finalize these categories before reinstating {candidate.name}.</p>
        <ul>{blockers.map(category => <li key={category.id}>{category.name}</li>)}</ul>
      </div>}
      {error && <p role="alert" className="error">{error}</p>}
      <div className="form-actions">
        <button type="button" className="btn" disabled={saving} onClick={onCancel}>Cancel</button>
        <button className="btn primary" disabled={saving || blocked || (!reinstate && !reason.trim())}>{saving ? busyLabel : title}</button>
      </div>
      <span className="visually-hidden" role="status">{saving ? busyLabel : ''}</span>
    </form>
  </dialog>;
}

function AddCandidateForm({
  eventId,
  groups,
  nextNumber,
  onClose,
  onAdded,
}: {
  eventId: number;
  groups: Group[];
  nextNumber: number;
  onClose: () => void;
  onAdded: () => void;
}) {
  const [number, setNumber] = useState(String(nextNumber));
  const [name, setName] = useState('');
  const [picks, setPicks] = useState<Record<number, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    try {
      await api(`/events/${eventId}/candidates`, {
        method: 'POST',
        body: JSON.stringify({ number, name, groupValueIds: Object.values(picks).filter(Boolean).map(Number) }),
      });
      setSaved(`Added No. ${number} ${name}.`);
      setError(null);
      setName('');
      setNumber(String(Number(number) + 1));
      onAdded();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add the candidate');
    }
  }

  return (
    <form className="form-panel" onSubmit={onSubmit}>
      <h2 className="section-title">Add candidate</h2>
      <div className="form-row">
        <label className="field">
          <span>Number</span>
          <input className="input num" type="number" min={1} value={number} onChange={(e) => setNumber(e.target.value)} required />
        </label>
        <label className="field">
          <span>Full name</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} required autoFocus />
        </label>
        {groups.map((g) => (
          <label className="field" key={g.id}>
            <span>{g.name}</span>
            <select className="input" value={picks[g.id] ?? ''} onChange={(e) => setPicks((p) => ({ ...p, [g.id]: e.target.value }))}>
              <option value="">None</option>
              {g.values.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
      {error && <p className="error" style={{ marginTop: 12 }}>{error}</p>}
      {saved && !error && <p className="muted" style={{ marginTop: 12 }}>{saved} The number moved on so you can add the next one.</p>}
      <div className="form-actions">
        <button className="btn primary" type="submit">
          Add candidate
        </button>
        <button className="btn" type="button" onClick={onClose}>
          Done
        </button>
      </div>
    </form>
  );
}
