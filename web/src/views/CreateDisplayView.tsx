import { useState } from 'react';
import { supabase } from '../lib/supabase';
import { navigate } from '../lib/router';
import type { DisplayKind } from '../types';

export default function CreateDisplayView({ kind, userId }: { kind: DisplayKind; userId: string }) {
  const [term, setTerm] = useState('');
  const [candidates, setCandidates] = useState<{ id: string; label: string; sub: string }[]>([]);
  const [selected, setSelected] = useState<{ id: string; label: string } | null>(null);
  const [title, setTitle] = useState('');
  const [error, setError] = useState('');

  const noun = kind === 'genealogy' ? 'language' : 'lexeme';

  async function search(value: string) {
    setTerm(value);
    if (!value) {
      setCandidates([]);
      return;
    }
    if (kind === 'genealogy') {
      const { data } = await supabase.from('languages').select('id,name').ilike('name', `%${value}%`).limit(10);
      setCandidates((data || []).map((l) => ({ id: l.id, label: l.name, sub: '' })));
    } else {
      const { data } = await supabase.from('lexemes').select('id,form,language_id').ilike('form', `%${value}%`).limit(10);
      const langIds = [...new Set((data || []).map((l) => l.language_id))];
      const { data: langs } = langIds.length
        ? await supabase.from('languages').select('id,name').in('id', langIds)
        : { data: [] as { id: string; name: string }[] };
      const nameById = Object.fromEntries((langs || []).map((l) => [l.id, l.name]));
      setCandidates((data || []).map((w) => ({ id: w.id, label: w.form, sub: nameById[w.language_id] || '' })));
    }
  }

  function pick(c: { id: string; label: string }) {
    setSelected(c);
    setTitle(kind === 'genealogy' ? `${c.label} language genealogy` : `${c.label} etymology`);
    setCandidates([]);
    setTerm('');
  }

  async function submit() {
    if (!selected) {
      setError(`Choose a ${noun} first.`);
      return;
    }
    if (!title.trim()) {
      setError('Title is required.');
      return;
    }
    const { data, error: err } = await supabase
      .from('displays')
      .insert({
        kind,
        title: title.trim(),
        owner_id: userId,
        root_language_id: kind === 'genealogy' ? selected.id : null,
        root_lexeme_id: kind === 'etymology' ? selected.id : null,
      })
      .select()
      .single();
    if (err || !data) {
      setError(err?.message || 'Could not create display.');
      return;
    }
    navigate(`/displays/${data.id}`);
  }

  return (
    <div>
      <h2 className="view-title">New {kind} display</h2>
      <div className="form-group">
        <label>{kind === 'genealogy' ? 'Language' : 'Lexeme'}</label>
        {selected ? (
          <span className="chip">
            {selected.label}
            <span className="x" onClick={() => setSelected(null)}>
              ✕
            </span>
          </span>
        ) : (
          <input className="text-input" value={term} onChange={(e) => search(e.target.value)} placeholder={`search ${noun}s...`} />
        )}
        {candidates.map((c) => (
          <span key={c.id} className="chip" onClick={() => pick(c)}>
            {c.label} {c.sub && <span className="row-sub">({c.sub})</span>}
          </span>
        ))}
      </div>
      {selected && (
        <div className="form-group">
          <label>Title</label>
          <input className="text-input" value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>
      )}
      <div className="err">{error}</div>
      <div className="form-row">
        <button className="btn" onClick={submit}>
          Create
        </button>
        <button className="btn secondary" onClick={() => navigate('/')}>
          Cancel
        </button>
      </div>
    </div>
  );
}
