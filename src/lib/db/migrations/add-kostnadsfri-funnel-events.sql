-- Finmaskig trattlogg för direktlänken (2026-12-08). Additiv: en ny tabell och
-- tre nullbara kolumner på mejlregistret. Inga befintliga rader läses om,
-- fylls i eller skrivs över; historik behåller NULL.
--
-- En rad per händelse. `message_id` sätts bara av servern ur mejlets egen
-- token (eller kampanjprojektets aktiveringsmejl), aldrig ur något webbläsaren
-- skickar. `visit_id` är ett slumpat id per sidladdning som bara finns i
-- webbläsarens minne. Ingen IP, ingen user agent och ingen e-post lagras här.
CREATE TABLE IF NOT EXISTS public.kostnadsfri_funnel_events (
  id BIGSERIAL PRIMARY KEY,
  slug TEXT NOT NULL,
  message_id TEXT CHECK (message_id IS NULL OR message_id ~ '^[a-f0-9]{32}$'),
  visit_id TEXT CHECK (visit_id IS NULL OR visit_id ~ '^[a-f0-9]{32}$'),
  event TEXT NOT NULL CHECK (event ~ '^[a-z0-9-]{1,40}$'),
  value INTEGER CHECK (value IS NULL OR value >= 0),
  env TEXT NOT NULL CHECK (env IN ('production', 'preview', 'development')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_kostnadsfri_funnel_events_created
  ON public.kostnadsfri_funnel_events(created_at);
CREATE INDEX IF NOT EXISTS idx_kostnadsfri_funnel_events_message_created
  ON public.kostnadsfri_funnel_events(message_id, created_at);

-- Bransch och kampanj per mejl, så att tratten kan delas upp. `industry` är
-- registrets etikett när mejlet registrerades, `industry_theme` ett av
-- snabbspårets teman (eller `original`), `campaign` avsändarens valfria etikett.
ALTER TABLE public.kostnadsfri_mail_events
  ADD COLUMN IF NOT EXISTS industry TEXT;
ALTER TABLE public.kostnadsfri_mail_events
  ADD COLUMN IF NOT EXISTS industry_theme TEXT;
ALTER TABLE public.kostnadsfri_mail_events
  ADD COLUMN IF NOT EXISTS campaign TEXT;

ALTER TABLE public.kostnadsfri_funnel_events ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.kostnadsfri_funnel_events FROM anon;
    REVOKE ALL ON SEQUENCE public.kostnadsfri_funnel_events_id_seq FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.kostnadsfri_funnel_events FROM authenticated;
    REVOKE ALL ON SEQUENCE public.kostnadsfri_funnel_events_id_seq FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    -- service_role may only read and insert; rows are never updated. Rows older
    -- than two years are deleted by the retention job as the table owner
    -- (`pruneKostnadsfriFunnelEvents`, issue #2051), not through this grant.
    REVOKE ALL PRIVILEGES ON TABLE public.kostnadsfri_funnel_events FROM service_role;
    GRANT SELECT, INSERT ON TABLE public.kostnadsfri_funnel_events TO service_role;
    GRANT USAGE ON SEQUENCE public.kostnadsfri_funnel_events_id_seq TO service_role;
    -- Table grants do not bypass RLS on vanilla Postgres; keep the policy in
    -- the migration itself, independent of db:init's general RLS pass.
    DROP POLICY IF EXISTS kostnadsfri_funnel_events_backend_full_access ON public.kostnadsfri_funnel_events;
    CREATE POLICY kostnadsfri_funnel_events_backend_full_access ON public.kostnadsfri_funnel_events
      FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
END $$;
