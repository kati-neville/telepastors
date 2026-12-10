-- Per-organization SMS provider settings (Sailup).
-- Secrets are encrypted by the app (AES-256-GCM, SMS_SECRETS_KEY) before they
-- are stored; the database only ever sees ciphertext.

CREATE TABLE IF NOT EXISTS public.organization_sms_settings (
  organization_id UUID PRIMARY KEY
    REFERENCES public.organizations(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'sailup'
    CHECK (provider IN ('sailup')),
  sender_id TEXT
    CHECK (sender_id IS NULL OR sender_id ~ '^[A-Za-z0-9 ]{1,11}$'),
  api_key_ciphertext TEXT,
  api_key_last4 TEXT,
  webhook_secret_ciphertext TEXT,
  test_mode BOOLEAN NOT NULL DEFAULT true,
  updated_by UUID REFERENCES public.telepastors(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS organization_sms_settings_updated_at
  ON public.organization_sms_settings;
CREATE TRIGGER organization_sms_settings_updated_at
  BEFORE UPDATE ON public.organization_sms_settings
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.organization_sms_settings ENABLE ROW LEVEL SECURITY;

-- Super Admins of the organization only.
DROP POLICY IF EXISTS organization_sms_settings_select_policy
  ON public.organization_sms_settings;
CREATE POLICY organization_sms_settings_select_policy
  ON public.organization_sms_settings
  FOR SELECT
  TO authenticated
  USING (
    public.can_send_sms_broadcasts()
    AND organization_id = public.current_organization_id()
  );

DROP POLICY IF EXISTS organization_sms_settings_insert_policy
  ON public.organization_sms_settings;
CREATE POLICY organization_sms_settings_insert_policy
  ON public.organization_sms_settings
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.can_send_sms_broadcasts()
    AND organization_id = public.current_organization_id()
  );

DROP POLICY IF EXISTS organization_sms_settings_update_policy
  ON public.organization_sms_settings;
CREATE POLICY organization_sms_settings_update_policy
  ON public.organization_sms_settings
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

GRANT SELECT, INSERT, UPDATE ON public.organization_sms_settings TO authenticated;
