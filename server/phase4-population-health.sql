-- GlobalDoc Connect - Phase 4 Population Health + Data Governance
-- Run through the consolidated migration or execute this file in Supabase SQL Editor.
-- All writes are performed by authenticated server endpoints using the service-role key.
-- No anon/authenticated table policies are created; direct client table access stays closed.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Data governance, consent history, access logging, patient data rights and admin MFA audit.
CREATE TABLE IF NOT EXISTS public.gd_role_permissions (
  id TEXT PRIMARY KEY,
  role_name TEXT NOT NULL,
  permission_key TEXT NOT NULL,
  permission_scope TEXT DEFAULT 'global',
  allowed BOOLEAN DEFAULT TRUE,
  description TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.gd_file_access_events (
  id TEXT PRIMARY KEY,
  file_id TEXT,
  file_name TEXT,
  patient_id TEXT,
  patient_code TEXT,
  actor_id TEXT,
  actor_type TEXT,
  access_reason TEXT,
  action_name TEXT DEFAULT 'viewed',
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.gd_patient_data_requests (
  id TEXT PRIMARY KEY,
  request_code TEXT UNIQUE NOT NULL,
  patient_id TEXT,
  patient_code TEXT,
  request_type TEXT DEFAULT 'export',
  contact TEXT,
  status TEXT DEFAULT 'pending',
  notes TEXT,
  reviewed_by TEXT,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.gd_consent_history (
  id TEXT PRIMARY KEY,
  patient_id TEXT,
  patient_code TEXT,
  consent_type TEXT NOT NULL,
  consent_status TEXT DEFAULT 'given',
  version TEXT DEFAULT 'v1',
  source TEXT DEFAULT 'app',
  actor_id TEXT,
  actor_type TEXT,
  notes TEXT,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.gd_admin_security_steps (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  user_type TEXT DEFAULT 'admin',
  method_name TEXT DEFAULT 'email',
  destination TEXT,
  status TEXT DEFAULT 'pending',
  expires_at TIMESTAMPTZ,
  verified_at TIMESTAMPTZ,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Population programme registry.
CREATE TABLE IF NOT EXISTS public.gd_population_programs (
  id TEXT PRIMARY KEY,
  program_code TEXT UNIQUE,
  name TEXT NOT NULL,
  target_group TEXT,
  description TEXT,
  region TEXT,
  status TEXT DEFAULT 'planned',
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  created_by_type TEXT,
  created_by_id TEXT,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Follow-up and public-health tasks; patient-specific tasks are guarded by doctor/patient relationship checks in the API.
CREATE TABLE IF NOT EXISTS public.gd_population_tasks (
  id TEXT PRIMARY KEY,
  program_id TEXT REFERENCES public.gd_population_programs(id) ON DELETE SET NULL,
  patient_id TEXT,
  patient_code TEXT,
  assigned_to TEXT,
  assigned_facility TEXT,
  task_type TEXT DEFAULT 'follow_up',
  title TEXT NOT NULL,
  details TEXT,
  priority TEXT DEFAULT 'normal',
  due_at TIMESTAMPTZ,
  status TEXT DEFAULT 'open',
  completed_at TIMESTAMPTZ,
  created_by_type TEXT,
  created_by_id TEXT,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Published public-health campaigns. Campaign rows do not contain patient-level recipient data.
CREATE TABLE IF NOT EXISTS public.gd_health_campaigns (
  id TEXT PRIMARY KEY,
  campaign_code TEXT UNIQUE,
  program_id TEXT REFERENCES public.gd_population_programs(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  language_name TEXT DEFAULT 'English',
  target_audience TEXT DEFAULT 'general_public',
  channel TEXT DEFAULT 'in_app',
  status TEXT DEFAULT 'draft',
  scheduled_at TIMESTAMPTZ,
  published_at TIMESTAMPTZ,
  created_by_type TEXT,
  created_by_id TEXT,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Facility stock monitoring; this records inventory counts, not procurement or dispensing.
CREATE TABLE IF NOT EXISTS public.gd_population_stock (
  id TEXT PRIMARY KEY,
  facility_id TEXT,
  item_name TEXT NOT NULL,
  unit TEXT DEFAULT 'units',
  quantity_on_hand NUMERIC(14,2) NOT NULL DEFAULT 0,
  reorder_threshold NUMERIC(14,2) NOT NULL DEFAULT 0,
  expires_at DATE,
  status TEXT DEFAULT 'available',
  updated_by TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Aggregate metrics must be entered without identifiable patient information.
CREATE TABLE IF NOT EXISTS public.gd_population_metrics (
  id TEXT PRIMARY KEY,
  metric_key TEXT NOT NULL,
  metric_name TEXT NOT NULL,
  metric_value NUMERIC(16,4) NOT NULL,
  metric_unit TEXT,
  region TEXT,
  facility_id TEXT,
  period_start DATE,
  period_end DATE,
  source TEXT DEFAULT 'manual_entry',
  created_by_type TEXT,
  created_by_id TEXT,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Additive compatibility for installations with an earlier Phase 4 schema.
ALTER TABLE public.gd_role_permissions ADD COLUMN IF NOT EXISTS permission_scope TEXT DEFAULT 'global';
ALTER TABLE public.gd_role_permissions ADD COLUMN IF NOT EXISTS allowed BOOLEAN DEFAULT TRUE;
ALTER TABLE public.gd_file_access_events ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT '{}'::jsonb;
ALTER TABLE public.gd_patient_data_requests ADD COLUMN IF NOT EXISTS reviewed_by TEXT;
ALTER TABLE public.gd_patient_data_requests ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;
ALTER TABLE public.gd_patient_data_requests ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE public.gd_consent_history ADD COLUMN IF NOT EXISTS actor_id TEXT;
ALTER TABLE public.gd_consent_history ADD COLUMN IF NOT EXISTS actor_type TEXT;
ALTER TABLE public.gd_consent_history ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT '{}'::jsonb;
ALTER TABLE public.gd_admin_security_steps ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT '{}'::jsonb;

CREATE UNIQUE INDEX IF NOT EXISTS uq_gd_role_permissions_key ON public.gd_role_permissions(role_name, permission_key, permission_scope);
CREATE INDEX IF NOT EXISTS idx_gd_role_permissions ON public.gd_role_permissions(role_name, permission_key);
CREATE INDEX IF NOT EXISTS idx_gd_file_access_patient ON public.gd_file_access_events(patient_id, patient_code, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_gd_patient_data_requests ON public.gd_patient_data_requests(patient_id, patient_code, status);
CREATE INDEX IF NOT EXISTS idx_gd_consent_history ON public.gd_consent_history(patient_id, patient_code, consent_type);
CREATE INDEX IF NOT EXISTS idx_gd_admin_security_steps ON public.gd_admin_security_steps(user_id, user_type, status);
CREATE INDEX IF NOT EXISTS idx_gd_population_program_status ON public.gd_population_programs(status, region);
CREATE INDEX IF NOT EXISTS idx_gd_population_tasks_assignee ON public.gd_population_tasks(assigned_to, status, due_at);
CREATE INDEX IF NOT EXISTS idx_gd_population_tasks_patient ON public.gd_population_tasks(patient_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_gd_health_campaigns_status ON public.gd_health_campaigns(status, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_gd_population_stock_facility ON public.gd_population_stock(facility_id, status);
CREATE INDEX IF NOT EXISTS idx_gd_population_metrics_period ON public.gd_population_metrics(metric_key, period_start, period_end);

-- Service-role API only. Enabling RLS without public policies denies direct anon/authenticated table access.
ALTER TABLE public.gd_role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gd_file_access_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gd_patient_data_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gd_consent_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gd_admin_security_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gd_population_programs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gd_population_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gd_health_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gd_population_stock ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gd_population_metrics ENABLE ROW LEVEL SECURITY;

NOTIFY pgrst, 'reload schema';
