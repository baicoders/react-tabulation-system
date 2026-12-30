import { useState, type FormEvent } from 'react';
import { api } from '../../api/client';

export function AddCriterionForm({ categoryId, onChange }: { categoryId: number; onChange: () => void }) {
  const [name, setName] = useState('');
  const [min, setMin] = useState('1');
  const [max, setMax] = useState('10');
  const [weight, setWeight] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      await api(`/categories/${categoryId}/criteria`, {
        method: 'POST',
        body: JSON.stringify({ name, minPoints: Number(min), maxPoints: Number(max), weight: weight ? Number(weight) : null }),
      });
      setName('');
      setWeight('');
      setError(null);
      onChange();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add');
    }
  }

  return (
    <form className="toolbar" style={{ marginTop: 8 }} onSubmit={submit}>
      <input className="input" style={{ width: 220 }} placeholder="New criterion" value={name} onChange={(e) => setName(e.target.value)} required aria-label="Criterion name" />
      <input className="input num" style={{ width: 72 }} type="number" min={0} value={min} onChange={(e) => setMin(e.target.value)} aria-label="Min points" />
      <span className="muted">to</span>
      <input className="input num" style={{ width: 72 }} type="number" min={1} value={max} onChange={(e) => setMax(e.target.value)} aria-label="Max points" />
      <input className="input num" style={{ width: 96 }} type="number" min={0} max={100} placeholder="Weight %" value={weight} onChange={(e) => setWeight(e.target.value)} aria-label="Weight percent" />
      <button className="btn" type="submit">
        Add criterion
      </button>
      {error && <span className="error">{error}</span>}
    </form>
  );
}
