-- Broadcasts to phone numbers typed in by hand (e.g. a test to one number).

ALTER TYPE public.broadcast_recipient_scope ADD VALUE IF NOT EXISTS 'MANUAL_NUMBERS';
