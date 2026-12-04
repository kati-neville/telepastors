-- Campaign create was failing for Super Admins after multitenancy:
-- INSERT ... RETURNING is filtered by can_view_campaign, which requires
-- organization_id = current_organization_id(). If the client-sent org was
-- missing/mismatched, PostgREST returned PGRST116 and the UI showed a
-- misleading "member" permission error.
--
-- Fix: create campaigns via SECURITY DEFINER RPC that stamps the actor org,
-- tighten campaign write policies to the current org, and restore
-- can_view_campaign for leaders/telepastors with org scope.

CREATE OR REPLACE FUNCTION public.can_view_campaign(target_campaign_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  actor_id UUID;
  actor_role public.ministry_role;
  actor_org UUID;
BEGIN
  actor_id := public.current_telepastor_id();
  actor_role := public.current_ministry_role();
  actor_org := public.current_organization_id();

  IF actor_id IS NULL OR actor_role IS NULL OR actor_org IS NULL THEN
    RETURN false;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.campaigns camp
    WHERE camp.id = target_campaign_id
      AND camp.organization_id = actor_org
  ) THEN
    RETURN false;
  END IF;

  IF actor_role IN ('SUPER_ADMIN', 'GOVERNOR') THEN
    RETURN public.can_manage_campaigns();
  END IF;

  IF actor_role IN ('LEADER', 'TELEPASTOR') THEN
    RETURN EXISTS (
      SELECT 1
      FROM public.contacts c
      WHERE c.campaign_id = target_campaign_id
        AND c.organization_id = actor_org
        AND public.can_view_contact(c.id)
    );
  END IF;

  RETURN false;
END;
$$;

DROP POLICY IF EXISTS campaigns_insert_policy ON public.campaigns;
CREATE POLICY campaigns_insert_policy ON public.campaigns
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.can_manage_campaigns()
    AND public.same_organization(organization_id)
  );

DROP POLICY IF EXISTS campaigns_update_policy ON public.campaigns;
CREATE POLICY campaigns_update_policy ON public.campaigns
  FOR UPDATE
  TO authenticated
  USING (
    public.can_manage_campaigns()
    AND public.same_organization(organization_id)
  )
  WITH CHECK (
    public.can_manage_campaigns()
    AND public.same_organization(organization_id)
  );

CREATE OR REPLACE FUNCTION public.create_campaign(
  p_name text,
  p_description text DEFAULT NULL,
  p_event_date date DEFAULT NULL,
  p_status public.campaign_status DEFAULT 'DRAFT'
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  actor_id UUID;
  actor_role public.ministry_role;
  actor_org UUID;
  new_id UUID;
BEGIN
  actor_id := public.current_telepastor_id();
  actor_role := public.current_ministry_role();
  actor_org := public.current_organization_id();

  IF actor_id IS NULL OR actor_role IS NULL OR actor_org IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF actor_role NOT IN ('SUPER_ADMIN', 'GOVERNOR') THEN
    RAISE EXCEPTION 'Not authorized to create campaigns';
  END IF;

  IF p_name IS NULL OR length(btrim(p_name)) = 0 THEN
    RAISE EXCEPTION 'Campaign name is required';
  END IF;

  INSERT INTO public.campaigns (
    organization_id,
    name,
    description,
    event_date,
    status,
    created_by
  )
  VALUES (
    actor_org,
    btrim(p_name),
    NULLIF(btrim(COALESCE(p_description, '')), ''),
    p_event_date,
    COALESCE(p_status, 'DRAFT'::public.campaign_status),
    actor_id
  )
  RETURNING id INTO new_id;

  RETURN new_id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_campaign(
  text, text, date, public.campaign_status
) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.create_campaign(
  text, text, date, public.campaign_status
) TO authenticated;

NOTIFY pgrst, 'reload schema';
