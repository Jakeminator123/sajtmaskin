CREATE TABLE IF NOT EXISTS public.kostnadsfri_mail_feedback (
  message_id text NOT NULL REFERENCES public.kostnadsfri_mail_events(message_id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('reply','automatic','delivered','bounced','delayed')),
  observed_at timestamptz NOT NULL,
  PRIMARY KEY (message_id, kind)
);
CREATE TABLE IF NOT EXISTS public.kostnadsfri_mailbox_checks (
  mailbox text PRIMARY KEY,
  checked_at timestamptz NOT NULL
);
ALTER TABLE public.kostnadsfri_mail_feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kostnadsfri_mailbox_checks ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON public.kostnadsfri_mail_feedback, public.kostnadsfri_mailbox_checks FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON public.kostnadsfri_mail_feedback, public.kostnadsfri_mailbox_checks FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT, UPDATE ON public.kostnadsfri_mail_feedback, public.kostnadsfri_mailbox_checks TO service_role;
  END IF;
END $$;
