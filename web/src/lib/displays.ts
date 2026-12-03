import { supabase } from './supabase';
import type { Display } from '../types';

export function genealogyDisplayTitle(languageName: string) {
  return `${languageName} language genealogy`;
}
export function etymologyDisplayTitle(languageName: string) {
  return `${languageName} etymology`;
}

// "Open etymology display" / "Open genealogy display" finds the current
// user's own display for that root if one exists, otherwise falls back to
// any visible one, otherwise creates a new one owned by the current user.
export async function findOrCreateEtymologyDisplay(userId: string, lexemeId: string, lexemeForm: string): Promise<Display> {
  const { data: mine } = await supabase
    .from('displays')
    .select('*')
    .eq('kind', 'etymology')
    .eq('root_lexeme_id', lexemeId)
    .eq('owner_id', userId)
    .maybeSingle();
  if (mine) return mine;

  const { data: anyVisible } = await supabase
    .from('displays')
    .select('*')
    .eq('kind', 'etymology')
    .eq('root_lexeme_id', lexemeId)
    .limit(1)
    .maybeSingle();
  if (anyVisible) return anyVisible;

  const { data: created, error } = await supabase
    .from('displays')
    .insert({ kind: 'etymology', title: `${lexemeForm} — etymology`, owner_id: userId, root_lexeme_id: lexemeId })
    .select()
    .single();
  if (error || !created) throw error || new Error('Could not create display.');
  return created;
}

// Every language has exactly one of each, created alongside it (or
// backfilled by migration 0007 for languages that predate this). Callers
// shouldn't normally need to create these themselves.
export async function fetchMainDisplays(languageId: string): Promise<{ genealogy: Display | null; etymology: Display | null }> {
  const { data } = await supabase.from('displays').select('*').eq('root_language_id', languageId).eq('is_main', true);
  return {
    genealogy: (data || []).find((d) => d.kind === 'genealogy') || null,
    etymology: (data || []).find((d) => d.kind === 'etymology') || null,
  };
}

export async function createMainDisplaysForLanguage(languageId: string, languageName: string, ownerId: string, visibility: 'public' | 'private') {
  await supabase.from('displays').insert([
    { kind: 'genealogy', title: genealogyDisplayTitle(languageName), owner_id: ownerId, visibility, root_language_id: languageId, is_main: true },
    { kind: 'etymology', title: etymologyDisplayTitle(languageName), owner_id: ownerId, visibility, root_language_id: languageId, is_main: true },
  ]);
}

// Called whenever a language is renamed, so its two main displays (shown
// under "My displays") don't go stale — always overwrites, even if an
// owner had customized a main display's title, since the ask here is for
// these specifically to track the language name automatically.
export async function syncMainDisplayTitles(languageId: string, languageName: string) {
  await supabase
    .from('displays')
    .update({ title: genealogyDisplayTitle(languageName) })
    .eq('root_language_id', languageId)
    .eq('kind', 'genealogy')
    .eq('is_main', true);
  await supabase
    .from('displays')
    .update({ title: etymologyDisplayTitle(languageName) })
    .eq('root_language_id', languageId)
    .eq('kind', 'etymology')
    .eq('is_main', true);
}

export async function findOrCreateGenealogyDisplay(userId: string, languageId: string, languageName: string): Promise<Display> {
  const { data: mine } = await supabase
    .from('displays')
    .select('*')
    .eq('kind', 'genealogy')
    .eq('root_language_id', languageId)
    .eq('owner_id', userId)
    .maybeSingle();
  if (mine) return mine;

  const { data: anyVisible } = await supabase
    .from('displays')
    .select('*')
    .eq('kind', 'genealogy')
    .eq('root_language_id', languageId)
    .limit(1)
    .maybeSingle();
  if (anyVisible) return anyVisible;

  const { data: created, error } = await supabase
    .from('displays')
    .insert({ kind: 'genealogy', title: genealogyDisplayTitle(languageName), owner_id: userId, root_language_id: languageId })
    .select()
    .single();
  if (error || !created) throw error || new Error('Could not create display.');
  return created;
}
