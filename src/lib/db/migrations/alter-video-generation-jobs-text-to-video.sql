-- Video från bara en beskrivning (ägarbeslut 2026-12-10): en order utan
-- startbild har varken source_media_id eller source_url, och ordern sparar
-- vilken Runway-modell kunden valde och betalade för. Befintliga rader var
-- alla gen4_turbo med startbild, så standardvärdet stämmer för dem.
-- Additiv och idempotent. Måste vara applicerad innan koden som läser
-- kolumnen model når samma databas.
ALTER TABLE video_generation_jobs
  ADD COLUMN IF NOT EXISTS model TEXT NOT NULL DEFAULT 'gen4_turbo';

ALTER TABLE video_generation_jobs ALTER COLUMN source_media_id DROP NOT NULL;
ALTER TABLE video_generation_jobs ALTER COLUMN source_url DROP NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'video_generation_jobs_source_check'
      AND conrelid = 'video_generation_jobs'::regclass
  ) THEN
    ALTER TABLE video_generation_jobs ADD CONSTRAINT video_generation_jobs_source_check
      CHECK ((source_media_id IS NULL) = (source_url IS NULL));
  END IF;
END $$;
