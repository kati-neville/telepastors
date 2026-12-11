-- Telepastors directory: count only contacts in the organization's ACTIVE
-- campaign. With no active campaign, every member shows 0.

CREATE OR REPLACE FUNCTION public.get_directory_assigned_contact_counts()
RETURNS TABLE (
  assignee_id uuid,
  assigned_count integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  actor_id uuid;
  actor_role public.ministry_role;
  actor_org uuid;
BEGIN
  actor_id := public.current_telepastor_id();
  actor_role := public.current_ministry_role();
  actor_org := public.current_organization_id();

  IF actor_id IS NULL OR actor_role IS NULL OR actor_org IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF actor_role NOT IN ('SUPER_ADMIN', 'GOVERNOR', 'LEADER') THEN
    RAISE EXCEPTION 'Not authorized to view directory assignment counts';
  END IF;

  RETURN QUERY
  SELECT
    c.current_assignee_id,
    count(*)::integer
  FROM public.contacts c
  WHERE c.current_assignee_id IS NOT NULL
    AND c.organization_id = actor_org
    AND c.campaign_id = public.get_active_campaign_id(actor_org)
    AND (
      actor_role = 'SUPER_ADMIN'
      OR c.current_assignee_id = actor_id
      OR (
        actor_role = 'GOVERNOR'
        AND EXISTS (
          SELECT 1
          FROM public.telepastors t
          WHERE t.id = c.current_assignee_id
            AND t.organization_id = actor_org
            AND (t.id = actor_id OR t.governor_id = actor_id)
        )
      )
      OR (
        actor_role = 'LEADER'
        AND EXISTS (
          SELECT 1
          FROM public.telepastors t
          WHERE t.id = c.current_assignee_id
            AND t.organization_id = actor_org
            AND (t.id = actor_id OR t.leader_id = actor_id)
        )
      )
    )
  GROUP BY c.current_assignee_id;
END;
$$;

NOTIFY pgrst, 'reload schema';
