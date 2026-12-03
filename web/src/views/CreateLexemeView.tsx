import { useState } from 'react';
import { supabase } from '../lib/supabase';
import { navigate } from '../lib/router';

export default function CreateLexemeView({ userId }: { userId: string }) {
  const [term, setTerm] = useState('');
  const [candidates, setCandidates] = useState<{ id: string; name: string }[]>([]);
  const [language, setLanguage] = useState<{ id: string; name: string } | null>(null);
  const [form, setForm] = useState('');
  const [transcription, setTranscription] = useState('');
  const [gloss, setGloss] = useState('');
  const [error, setError] = useState('');

  async function search(value: string) {
    setTerm(value);
    if (!value) {
      setCandidates([]);
      return;
    }
    const { data } = await supabase.from('languages').select('id,name').ilike('name', `%${value}%`).limit(10);
    setCandidates(data || []);
  }

  async function submit() {
    if (!language) {
      setError('Choose a language first.');
      return;
    }
    if (!form.trim()) {
      setError('Word is required.');
      return;
    }
    const { data, error: err } = await supabase
      .from('lexemes')
      .insert({
        language_id: language.id,
        form: form.trim(),
        transcription: transcription.trim() || null,
        gloss: gloss.trim() || null,
        created_by: userId,
      })
      .select()
      .single();
    if (err || !data) {
      setError(err?.message || 'Could not create lexeme.');
      return;
    }
    navigate(`/lexemes/${data.id}`);
  }

  return (
    <div>
      <h2 className="view-title">New lexeme</h2>
      <div className="form-group">
        <label>Language</label>
        {language ? (
          <span className="chip">
            {language.name}
            <span className="x" onClick={() => setLanguage(null)}>
              ✕
            </span>
          </span>
        ) : (
          <input className="text-input" value={term} onChange={(e) => search(e.target.value)} placeholder="search languages..." />
        )}
        {candidates.map((c) => (
          <span
            key={c.id}
            className="chip"
            onClick={() => {
              setLanguage(c);
              setCandidates([]);
              setTerm('');
            }}
          >
            {c.name}
          </span>
        ))}
      </div>
      {language && (
        <>
          <div className="form-group">
            <label>Word</label>
            <input className="text-input" value={form} onChange={(e) => setForm(e.target.value)} placeholder="e.g. kalos" />
          </div>
          <div className="form-group">
            <label>Transcription</label>
            <input className="text-input" value={transcription} onChange={(e) => setTranscription(e.target.value)} placeholder="e.g. /ˈka.los/" />
          </div>
          <div className="form-group">
            <label>Gloss</label>
            <input className="text-input" value={gloss} onChange={(e) => setGloss(e.target.value)} placeholder="meaning" />
          </div>
        </>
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
