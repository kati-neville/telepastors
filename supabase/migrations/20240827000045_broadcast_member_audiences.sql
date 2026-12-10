-- Broadcasts now go to ministry members (telepastors table), not contacts.
-- The old contact scopes stay in the enum so past broadcasts keep their labels.

ALTER TYPE public.broadcast_recipient_scope ADD VALUE IF NOT EXISTS 'ALL_MEMBERS';
ALTER TYPE public.broadcast_recipient_scope ADD VALUE IF NOT EXISTS 'ALL_GOVERNORS';
ALTER TYPE public.broadcast_recipient_scope ADD VALUE IF NOT EXISTS 'ALL_LEADERS';
ALTER TYPE public.broadcast_recipient_scope ADD VALUE IF NOT EXISTS 'ALL_TELEPASTORS';

ALTER TABLE public.sms_broadcast_recipients
  ADD COLUMN IF NOT EXISTS telepastor_id UUID
    REFERENCES public.telepastors(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS sms_broadcast_recipients_telepastor_id_idx
  ON public.sms_broadcast_recipients (telepastor_id);
