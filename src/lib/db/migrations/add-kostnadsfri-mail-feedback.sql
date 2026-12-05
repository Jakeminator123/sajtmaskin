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
    -- Table grants do not bypass RLS on vanilla Postgres. Keep the policies
    -- in the upgrade migration, independent of db:init's general RLS pass.
    -- DELETE stays denied by the table privileges above.
    DROP POLICY IF EXISTS kostnadsfri_mail_feedback_backend_full_access ON public.kostnadsfri_mail_feedback;
    CREATE POLICY kostnadsfri_mail_feedback_backend_full_access ON public.kostnadsfri_mail_feedback
      FOR ALL TO service_role USING (true) WITH CHECK (true);
    DROP POLICY IF EXISTS kostnadsfri_mailbox_checks_backend_full_access ON public.kostnadsfri_mailbox_checks;
    CREATE POLICY kostnadsfri_mailbox_checks_backend_full_access ON public.kostnadsfri_mailbox_checks
      FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
END $$;
