-- Log of SMS the app sends on its own (birthday wishes, birthday alerts to
-- Super Admins, contacts-assigned notices). `dedupe_key` is unique per
-- organization so a retried job or a second cron run never sends twice.
-- Written by the server with the service role; Super Admins can read it.

CREATE TABLE IF NOT EXISTS public.sms_automated_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL
    REFERENCES public.organizations(id) ON DELETE CASCADE,
  template_key TEXT NOT NULL
    CHECK (template_key IN ('BIRTHDAY_WISH', 'BIRTHDAY_ADMIN_ALERT', 'CONTACTS_ASSIGNED')),
  dedupe_key TEXT NOT NULL,
  telepastor_id UUID REFERENCES public.telepastors(id) ON DELETE SET NULL,
  phone_normalized TEXT NOT NULL,
  body TEXT NOT NULL,
  -- pending: claimed, not yet sent; sent: accepted by the provider (or
  -- recorded in test mode); failed: provider refused or SMS not set up.
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'sent', 'failed')),
  provider TEXT,
  provider_message_id TEXT,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (organization_id, dedupe_key)
);

CREATE INDEX IF NOT EXISTS sms_automated_messages_org_created_idx
  ON public.sms_automated_messages (organization_id, created_at DESC);

DROP TRIGGER IF EXISTS sms_automated_messages_updated_at
  ON public.sms_automated_messages;
CREATE TRIGGER sms_automated_messages_updated_at
  BEFORE UPDATE ON public.sms_automated_messages
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.sms_automated_messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS sms_automated_messages_select_policy
  ON public.sms_automated_messages;
CREATE POLICY sms_automated_messages_select_policy
  ON public.sms_automated_messages
  FOR SELECT
  TO authenticated
  USING (
    public.can_send_sms_broadcasts()
    AND organization_id = public.current_organization_id()
  );
