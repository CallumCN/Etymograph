-- ============================================================================
-- Retitles existing main displays to the new format ("<name> language
-- genealogy" / "<name> etymology", no dashes) using each language's
-- CURRENT name — fixes displays created before this format existed, and
-- ones left stale from a language rename that predates the frontend
-- auto-sync (lib/displays.ts: syncMainDisplayTitles).
-- ============================================================================

update displays d
set title = l.name || ' language genealogy'
from languages l
where d.root_language_id = l.id and d.kind = 'genealogy' and d.is_main;

update displays d
set title = l.name || ' etymology'
from languages l
where d.root_language_id = l.id and d.kind = 'etymology' and d.is_main;
