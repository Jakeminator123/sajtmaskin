-- Existing host defaults can grant more than the original migration added.
-- Keep both ACL changes atomic even when db:init runs this file directly;
-- db:migrate also wraps the file and its ledger entry in one transaction.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    REVOKE ALL PRIVILEGES ON TABLE
      public.kostnadsfri_mail_feedback, public.kostnadsfri_mailbox_checks
      FROM service_role;
    GRANT SELECT, INSERT, UPDATE ON TABLE
      public.kostnadsfri_mail_feedback, public.kostnadsfri_mailbox_checks
      TO service_role;
  END IF;
END $$;
