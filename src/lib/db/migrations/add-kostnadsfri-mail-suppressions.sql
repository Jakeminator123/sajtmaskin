-- Spärrlista per mejladress för kostnadsfri-utskicken (ägarbeslut 2026-12-14).
-- Additiv: en ny tabell. Befintliga tabeller och rader ändras inte.
--
-- En rad per adress som har sagt nej till fler mejl. Adressen är normaliserad
-- av servern (trimmad, gemener) och är nyckeln, så samma adress spärras oavsett
-- vilket företag (slug) ett senare utskick gäller och också när företagsraden
-- saknas. `source` säger hur spärren kom in: `one-click` (mejlets
-- avregistreringsknapp), `reply` (ett «nej tack» i inkorgen), `manual` (lagd för
-- hand genom API:t) eller `page` (hämtad nedan ur en företagsrad som redan var
-- avregistrerad). Första spärren gäller: en rad skrivs aldrig över.
CREATE TABLE IF NOT EXISTS public.kostnadsfri_mail_suppressions (
  email TEXT PRIMARY KEY CHECK (email = btrim(email) AND email <> '' AND char_length(email) <= 320),
  suppressed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  source TEXT NOT NULL CHECK (source IN ('one-click', 'reply', 'manual', 'page'))
);

-- Avregistreringar som redan står på en företagsrad får sin adress i listan, så
-- att de också gäller under en ny slug. Bara läsning av `kostnadsfri_pages`;
-- körs migreringen igen ändras inget (ON CONFLICT DO NOTHING).
INSERT INTO public.kostnadsfri_mail_suppressions (email, suppressed_at, source)
SELECT DISTINCT ON (lower(btrim(contact_email)))
  lower(btrim(contact_email)),
  CASE
    WHEN extra_data->>'unsubscribedAt' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$'
      THEN (extra_data->>'unsubscribedAt')::timestamptz
    ELSE NOW()
  END,
  'page'
FROM public.kostnadsfri_pages
WHERE jsonb_typeof(extra_data) = 'object'
  AND coalesce(btrim(extra_data->>'unsubscribedAt'), '') <> ''
  AND coalesce(btrim(contact_email), '') <> ''
  AND char_length(btrim(contact_email)) <= 320
ORDER BY lower(btrim(contact_email)), extra_data->>'unsubscribedAt'
ON CONFLICT (email) DO NOTHING;

ALTER TABLE public.kostnadsfri_mail_suppressions ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.kostnadsfri_mail_suppressions FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.kostnadsfri_mail_suppressions FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    -- service_role may only read and insert: a suppression is never rewritten or
    -- removed through this grant. Lifting one is an owner action as the table owner.
    REVOKE ALL PRIVILEGES ON TABLE public.kostnadsfri_mail_suppressions FROM service_role;
    GRANT SELECT, INSERT ON TABLE public.kostnadsfri_mail_suppressions TO service_role;
    -- Table grants do not bypass RLS on vanilla Postgres; keep the policy in
    -- the migration itself, independent of db:init's general RLS pass.
    DROP POLICY IF EXISTS kostnadsfri_mail_suppressions_backend_full_access ON public.kostnadsfri_mail_suppressions;
    CREATE POLICY kostnadsfri_mail_suppressions_backend_full_access ON public.kostnadsfri_mail_suppressions
      FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
END $$;
