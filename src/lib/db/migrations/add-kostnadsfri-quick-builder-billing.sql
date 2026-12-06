ALTER TABLE public.generation_billings
  DROP CONSTRAINT IF EXISTS generation_billings_campaign_phase_check,
  ADD CONSTRAINT generation_billings_campaign_phase_check CHECK (
    (campaign_entitlement_id IS NULL AND campaign_phase IS NULL)
    OR (
      campaign_entitlement_id IS NOT NULL
      AND campaign_phase IS NOT NULL
      AND campaign_phase IN ('initial', 'followup', 'quick_followup_1', 'quick_followup_2', 'quick_followup_3')
    )
  );
