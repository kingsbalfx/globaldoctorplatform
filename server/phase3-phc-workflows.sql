-- Facility-scoped PHC workflows used by the Facility Portal.
-- Apply after server/SUPABASE_PHASE1_TO_PHASE5.sql and phase3-hospital-phc.sql.

BEGIN;

ALTER TABLE public.facility_queue_entries
  ADD COLUMN IF NOT EXISTS consultation_id TEXT,
  ADD COLUMN IF NOT EXISTS triage_notes TEXT,
  ADD COLUMN IF NOT EXISTS triage_completed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS triage_by TEXT;

ALTER TABLE public.facility_referrals
  ADD COLUMN IF NOT EXISTS consultation_id TEXT;

ALTER TABLE public.pharmacy_dispense_records
  ADD COLUMN IF NOT EXISTS consultation_id TEXT,
  ADD COLUMN IF NOT EXISTS prescription_id TEXT,
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT,
  ADD COLUMN IF NOT EXISTS dispensed_by_type TEXT DEFAULT 'facility',
  ADD COLUMN IF NOT EXISTS dispense_details JSONB NOT NULL DEFAULT '{}'::JSONB;

ALTER TABLE public.lab_workflow_orders
  ADD COLUMN IF NOT EXISTS consultation_id TEXT,
  ADD COLUMN IF NOT EXISTS result_value TEXT,
  ADD COLUMN IF NOT EXISTS result_unit TEXT,
  ADD COLUMN IF NOT EXISTS result_notes TEXT,
  ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reviewed_by TEXT;

CREATE INDEX IF NOT EXISTS idx_facility_queue_consultation
  ON public.facility_queue_entries(facility_id, consultation_id, checked_in_at DESC);
CREATE INDEX IF NOT EXISTS idx_facility_referrals_consultation
  ON public.facility_referrals(from_facility_id, consultation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pharmacy_dispense_facility_recent
  ON public.pharmacy_dispense_records(facility_id, dispensed_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_pharmacy_dispense_idempotency
  ON public.pharmacy_dispense_records(facility_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_lab_workflow_facility_recent
  ON public.lab_workflow_orders(facility_id, created_at DESC);

ALTER TABLE public.facility_queue_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.facility_referrals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pharmacy_dispense_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lab_workflow_orders ENABLE ROW LEVEL SECURITY;

REVOKE ALL PRIVILEGES ON TABLE public.facility_queue_entries FROM PUBLIC, anon, authenticated;
REVOKE ALL PRIVILEGES ON TABLE public.facility_referrals FROM PUBLIC, anon, authenticated;
REVOKE ALL PRIVILEGES ON TABLE public.pharmacy_dispense_records FROM PUBLIC, anon, authenticated;
REVOKE ALL PRIVILEGES ON TABLE public.lab_workflow_orders FROM PUBLIC, anon, authenticated;
GRANT ALL PRIVILEGES ON TABLE public.facility_queue_entries TO service_role;
GRANT ALL PRIVILEGES ON TABLE public.facility_referrals TO service_role;
GRANT ALL PRIVILEGES ON TABLE public.pharmacy_dispense_records TO service_role;
GRANT ALL PRIVILEGES ON TABLE public.lab_workflow_orders TO service_role;

CREATE TABLE IF NOT EXISTS public.gd_schema_migrations (
  migration_id TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  source_sha256 TEXT,
  applied_by TEXT NOT NULL DEFAULT current_user
);
ALTER TABLE public.gd_schema_migrations ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public.gd_schema_migrations FROM PUBLIC, anon, authenticated;
GRANT ALL PRIVILEGES ON TABLE public.gd_schema_migrations TO service_role;
INSERT INTO public.gd_schema_migrations(migration_id)
VALUES ('phase3-phc-workflows') ON CONFLICT (migration_id) DO NOTHING;

NOTIFY pgrst, 'reload schema';
COMMIT;
