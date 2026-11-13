-- Keyword search on the Contacts with notes page filters contacts.latest_notes
-- with ILIKE '%term%'. A trigram index keeps that fast as contacts grow.

DO $$
DECLARE
  trgm_schema text;
BEGIN
  SELECT n.nspname
  INTO trgm_schema
  FROM pg_extension e
  INNER JOIN pg_namespace n ON n.oid = e.extnamespace
  WHERE e.extname = 'pg_trgm';

  IF trgm_schema IS NULL THEN
    CREATE EXTENSION pg_trgm WITH SCHEMA extensions;
    trgm_schema := 'extensions';
  END IF;

  EXECUTE format(
    'CREATE INDEX IF NOT EXISTS contacts_latest_notes_trgm_idx
       ON public.contacts USING gin (latest_notes %I.gin_trgm_ops)
       WHERE latest_notes IS NOT NULL',
    trgm_schema
  );
END;
$$;
