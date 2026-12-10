-- Editable SMS templates for automatic messages (birthday wishes, assignment
-- notices). The app ships a default for each key; a row here overrides it.

CREATE TABLE IF NOT EXISTS public.sms_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL
    REFERENCES public.organizations(id) ON DELETE CASCADE,
  template_key TEXT NOT NULL
    CHECK (template_key IN (
      'BIRTHDAY_WISH',
      'BIRTHDAY_ADMIN_ALERT',
      'CONTACTS_ASSIGNED'
    )),
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1000),
  is_enabled BOOLEAN NOT NULL DEFAULT true,
  updated_by UUID REFERENCES public.telepastors(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (organization_id, template_key)
);

DROP TRIGGER IF EXISTS sms_templates_updated_at ON public.sms_templates;
CREATE TRIGGER sms_templates_updated_at
  BEFORE UPDATE ON public.sms_templates
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.sms_templates ENABLE ROW LEVEL SECURITY;

-- Super Admins of the organization only.
DROP POLICY IF EXISTS sms_templates_select_policy ON public.sms_templates;
CREATE POLICY sms_templates_select_policy ON public.sms_templates
  FOR SELECT
  TO authenticated
  USING (
    public.can_send_sms_broadcasts()
    AND organization_id = public.current_organization_id()
  );

DROP POLICY IF EXISTS sms_templates_insert_policy ON public.sms_templates;
CREATE POLICY sms_templates_insert_policy ON public.sms_templates
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.can_send_sms_broadcasts()
    AND organization_id = public.current_organization_id()
  );

DROP POLICY IF EXISTS sms_templates_update_policy ON public.sms_templates;
CREATE POLICY sms_templates_update_policy ON public.sms_templates
  FOR UPDATE
  TO authenticated
  USING (
    public.can_send_sms_broadcasts()
    AND organization_id = public.current_organization_id()
  )
  WITH CHECK (
    public.can_send_sms_broadcasts()
    AND organization_id = public.current_organization_id()
  );

DROP POLICY IF EXISTS sms_templates_delete_policy ON public.sms_templates;
CREATE POLICY sms_templates_delete_policy ON public.sms_templates
  FOR DELETE
  TO authenticated
  USING (
    public.can_send_sms_broadcasts()
    AND organization_id = public.current_organization_id()
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON public.sms_templates TO authenticated;
