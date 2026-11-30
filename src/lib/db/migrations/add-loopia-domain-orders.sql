-- All fields are optional for orders created before the Loopia pilot.
ALTER TABLE domain_orders
  ADD COLUMN IF NOT EXISTS registrant_encrypted text,
  ADD COLUMN IF NOT EXISTS terms_accepted_at timestamptz,
  ADD COLUMN IF NOT EXISTS renewal_price_ore integer,
  ADD COLUMN IF NOT EXISTS loopia_customer_number text,
  ADD COLUMN IF NOT EXISTS reconcile_after timestamptz,
  ADD COLUMN IF NOT EXISTS connection_started_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_domain_orders_reconcile
  ON domain_orders (reconcile_after) WHERE reconcile_after IS NOT NULL;
