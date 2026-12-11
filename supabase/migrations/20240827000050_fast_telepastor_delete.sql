-- Make deleting a member fast enough to finish.
--
-- Deleting a telepastor cascades to their contact_assignments. For every
-- assignment row removed, Postgres must find rows pointing at it through
-- contacts.current_assignment_id and contact_assignments.superseded_by. Neither
-- column was indexed, so each removed row scanned both tables in full and a
-- member with thousands of assignments (e.g. a governor who received bulk
-- contacts) hit the statement timeout.

CREATE INDEX IF NOT EXISTS contacts_current_assignment_id_idx
  ON public.contacts (current_assignment_id);

CREATE INDEX IF NOT EXISTS contact_assignments_superseded_by_idx
  ON public.contact_assignments (superseded_by);

CREATE INDEX IF NOT EXISTS contact_assignments_assigned_by_idx
  ON public.contact_assignments (assigned_by);

CREATE INDEX IF NOT EXISTS sms_broadcasts_created_by_idx
  ON public.sms_broadcasts (created_by);

CREATE INDEX IF NOT EXISTS contact_imports_imported_by_idx
  ON public.contact_imports (imported_by);

-- Removes a member's call/assignment history a batch at a time, so each call
-- stays well under the statement timeout (report-stat triggers fire per row).
-- The app calls it until it returns 0, then deletes the telepastor row.
-- Same end result as the ON DELETE rules: contacts are released (assignee set
-- to NULL), call attempts and assignments are removed.
CREATE OR REPLACE FUNCTION public.purge_telepastor_history_batch(
  p_telepastor_id uuid,
  p_limit integer DEFAULT 500
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_done integer;
BEGIN
  UPDATE public.contacts
  SET current_assignee_id = NULL
  WHERE id IN (
    SELECT c.id
    FROM public.contacts c
    WHERE c.current_assignee_id = p_telepastor_id
    LIMIT p_limit
  );
  GET DIAGNOSTICS v_done = ROW_COUNT;
  IF v_done > 0 THEN
    RETURN v_done;
  END IF;

  DELETE FROM public.call_attempts
  WHERE id IN (
    SELECT a.id
    FROM public.call_attempts a
    WHERE a.telepastor_id = p_telepastor_id
    LIMIT p_limit
  );
  GET DIAGNOSTICS v_done = ROW_COUNT;
  IF v_done > 0 THEN
    RETURN v_done;
  END IF;

  DELETE FROM public.contact_assignments
  WHERE id IN (
    SELECT ca.id
    FROM public.contact_assignments ca
    WHERE ca.assignee_id = p_telepastor_id
    LIMIT p_limit
  );
  GET DIAGNOSTICS v_done = ROW_COUNT;
  RETURN v_done;
END;
$$;

REVOKE ALL ON FUNCTION public.purge_telepastor_history_batch(uuid, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_telepastor_history_batch(uuid, integer)
  TO service_role;

NOTIFY pgrst, 'reload schema';
