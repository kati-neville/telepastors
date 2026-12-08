-- One ACTIVE campaign per organization.
-- Live calling queue/stats are scoped to that campaign; past campaigns keep
-- assignments for historical stats.

CREATE OR REPLACE FUNCTION public.get_active_campaign_id(
  p_organization_id uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT c.id
  FROM public.campaigns c
  WHERE c.organization_id = COALESCE(
      p_organization_id,
      public.current_organization_id()
    )
    AND c.status = 'ACTIVE'
  ORDER BY c.updated_at DESC, c.created_at DESC
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.trg_enforce_one_active_campaign()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status = 'ACTIVE' AND NEW.organization_id IS NOT NULL THEN
    UPDATE public.campaigns
    SET status = 'COMPLETED',
        updated_at = now()
    WHERE organization_id = NEW.organization_id
      AND status = 'ACTIVE'
      AND id IS DISTINCT FROM NEW.id;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS campaigns_one_active ON public.campaigns;
CREATE TRIGGER campaigns_one_active
  BEFORE INSERT OR UPDATE OF status, organization_id
  ON public.campaigns
  FOR EACH ROW
  WHEN (NEW.status = 'ACTIVE')
  EXECUTE FUNCTION public.trg_enforce_one_active_campaign();

-- Collapse any existing multi-active rows before the unique index.
WITH ranked AS (
  SELECT
    id,
    row_number() OVER (
      PARTITION BY organization_id
      ORDER BY updated_at DESC, created_at DESC
    ) AS rn
  FROM public.campaigns
  WHERE status = 'ACTIVE'
)
UPDATE public.campaigns c
SET status = 'COMPLETED',
    updated_at = now()
FROM ranked r
WHERE c.id = r.id
  AND r.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS campaigns_one_active_per_org_uidx
  ON public.campaigns (organization_id)
  WHERE status = 'ACTIVE';

-- Live telepastor stats: active campaign only.
CREATE OR REPLACE FUNCTION public.get_my_call_stats()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  actor_id UUID;
  actor_org UUID;
  active_campaign UUID;
  v_result jsonb;
BEGIN
  actor_id := public.current_telepastor_id();
  actor_org := public.current_organization_id();

  IF actor_id IS NULL OR actor_org IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  active_campaign := public.get_active_campaign_id(actor_org);

  IF active_campaign IS NULL THEN
    RETURN jsonb_build_object(
      'assigned', 0,
      'completed', 0,
      'remaining', 0,
      'coming', 0,
      'notComing', 0,
      'unreachable', 0,
      'switchedOff', 0,
      'wrongNumber', 0,
      'other', 0,
      'contactsWithNotes', 0,
      'campaignId', NULL,
      'campaignName', NULL
    );
  END IF;

  SELECT jsonb_build_object(
    'assigned', COALESCE(sum(s.total_contacts), 0)::bigint,
    'completed', COALESCE(sum(s.completed), 0)::bigint,
    'remaining', COALESCE(sum(s.remaining), 0)::bigint,
    'coming', COALESCE(sum(s.coming), 0)::bigint,
    'notComing', COALESCE(sum(s.not_coming), 0)::bigint,
    'unreachable', COALESCE(sum(s.unreachable), 0)::bigint,
    'switchedOff', COALESCE(sum(s.switched_off), 0)::bigint,
    'wrongNumber', COALESCE(sum(s.wrong_number), 0)::bigint,
    'other', COALESCE(sum(s.other), 0)::bigint,
    'contactsWithNotes', COALESCE(sum(s.with_notes), 0)::bigint,
    'campaignId', active_campaign,
    'campaignName', camp.name
  )
  INTO v_result
  FROM public.campaigns camp
  LEFT JOIN public.campaign_assignee_stats s
    ON s.campaign_id = camp.id
   AND s.assignee_id = actor_id
   AND s.organization_id = actor_org
  WHERE camp.id = active_campaign
    AND camp.organization_id = actor_org
  GROUP BY camp.name;

  RETURN COALESCE(
    v_result,
    jsonb_build_object(
      'assigned', 0,
      'completed', 0,
      'remaining', 0,
      'coming', 0,
      'notComing', 0,
      'unreachable', 0,
      'switchedOff', 0,
      'wrongNumber', 0,
      'other', 0,
      'contactsWithNotes', 0,
      'campaignId', active_campaign,
      'campaignName', NULL
    )
  );
END;
$$;

-- Past (non-active) campaign performance for the signed-in caller.
CREATE OR REPLACE FUNCTION public.get_my_past_campaign_stats()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  actor_id UUID;
  actor_org UUID;
  v_rows jsonb;
BEGIN
  actor_id := public.current_telepastor_id();
  actor_org := public.current_organization_id();

  IF actor_id IS NULL OR actor_org IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'campaignId', camp.id,
        'campaignName', camp.name,
        'status', camp.status::text,
        'assigned', COALESCE(s.total_contacts, 0),
        'completed', COALESCE(s.completed, 0),
        'coming', COALESCE(s.coming, 0),
        'reached',
          COALESCE(s.coming, 0)
          + COALESCE(s.not_coming, 0)
          + COALESCE(s.other, 0),
        'completionPercentage',
          CASE
            WHEN COALESCE(s.total_contacts, 0) <= 0 THEN 0
            ELSE round(
              (COALESCE(s.completed, 0)::numeric * 1000)
              / s.total_contacts
            ) / 10
          END
      )
      ORDER BY camp.updated_at DESC, camp.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_rows
  FROM public.campaign_assignee_stats s
  INNER JOIN public.campaigns camp
    ON camp.id = s.campaign_id
  WHERE s.assignee_id = actor_id
    AND s.organization_id = actor_org
    AND camp.organization_id = actor_org
    AND camp.status <> 'ACTIVE'
    AND COALESCE(s.total_contacts, 0) > 0;

  RETURN COALESCE(v_rows, '[]'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION public.get_active_campaign_id(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_active_campaign_id(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.get_my_past_campaign_stats() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_past_campaign_stats() TO authenticated;

GRANT EXECUTE ON FUNCTION public.get_my_call_stats() TO authenticated;

NOTIFY pgrst, 'reload schema';
