-- GlobalDoctorConnect - Phase 5 AI Upgrade
-- Safe intake summaries, doctor-facing summaries, support summaries and guardrail audit records.
-- AI outputs are assistive text only and require human review. This migration does not store raw audio.

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS public.gd_assistant_intakes (
  id TEXT PRIMARY KEY,
  patient_id TEXT,
  patient_code TEXT,
  language_name TEXT DEFAULT 'English',
  intake_text TEXT,
  summary_text TEXT,
  routing_note TEXT DEFAULT 'human review',
  safety_notice TEXT DEFAULT 'summary only',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.gd_staff_summaries (
  id TEXT PRIMARY KEY,
  patient_id TEXT,
  patient_code TEXT,
  summary_type TEXT DEFAULT 'doctor',
  source_text TEXT,
  summary_text TEXT NOT NULL,
  reviewer_type TEXT DEFAULT 'staff',
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.gd_support_summaries (
  id TEXT PRIMARY KEY,
  request_id TEXT,
  requester_name TEXT,
  source_text TEXT,
  summary_text TEXT NOT NULL,
  urgency TEXT DEFAULT 'normal',
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.gd_safety_reviews (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  user_type TEXT,
  source_text TEXT,
  review_result TEXT DEFAULT 'safe_summary_only',
  reviewer_note TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_gd_assistant_intakes_patient ON public.gd_assistant_intakes(patient_id, patient_code);
CREATE INDEX IF NOT EXISTS idx_gd_staff_summaries_patient ON public.gd_staff_summaries(patient_id, patient_code, summary_type);
CREATE INDEX IF NOT EXISTS idx_gd_support_summaries_request ON public.gd_support_summaries(request_id);
CREATE INDEX IF NOT EXISTS idx_gd_safety_reviews_user ON public.gd_safety_reviews(user_id, user_type);

ALTER TABLE public.gd_assistant_intakes ADD COLUMN IF NOT EXISTS patient_code TEXT;
ALTER TABLE public.gd_assistant_intakes ADD COLUMN IF NOT EXISTS language_name TEXT DEFAULT 'English';
ALTER TABLE public.gd_assistant_intakes ADD COLUMN IF NOT EXISTS intake_text TEXT;
ALTER TABLE public.gd_assistant_intakes ADD COLUMN IF NOT EXISTS summary_text TEXT;
ALTER TABLE public.gd_assistant_intakes ADD COLUMN IF NOT EXISTS routing_note TEXT DEFAULT 'human review';
ALTER TABLE public.gd_assistant_intakes ADD COLUMN IF NOT EXISTS safety_notice TEXT DEFAULT 'summary only';
ALTER TABLE public.gd_staff_summaries ADD COLUMN IF NOT EXISTS patient_code TEXT;
ALTER TABLE public.gd_staff_summaries ADD COLUMN IF NOT EXISTS summary_type TEXT DEFAULT 'doctor';
ALTER TABLE public.gd_staff_summaries ADD COLUMN IF NOT EXISTS source_text TEXT;
ALTER TABLE public.gd_staff_summaries ADD COLUMN IF NOT EXISTS summary_text TEXT;
ALTER TABLE public.gd_staff_summaries ADD COLUMN IF NOT EXISTS reviewer_type TEXT DEFAULT 'staff';
ALTER TABLE public.gd_support_summaries ADD COLUMN IF NOT EXISTS request_id TEXT;
ALTER TABLE public.gd_support_summaries ADD COLUMN IF NOT EXISTS requester_name TEXT;
ALTER TABLE public.gd_support_summaries ADD COLUMN IF NOT EXISTS source_text TEXT;
ALTER TABLE public.gd_support_summaries ADD COLUMN IF NOT EXISTS summary_text TEXT;
ALTER TABLE public.gd_support_summaries ADD COLUMN IF NOT EXISTS urgency TEXT DEFAULT 'normal';
ALTER TABLE public.gd_safety_reviews ADD COLUMN IF NOT EXISTS user_type TEXT;
ALTER TABLE public.gd_safety_reviews ADD COLUMN IF NOT EXISTS source_text TEXT;
ALTER TABLE public.gd_safety_reviews ADD COLUMN IF NOT EXISTS review_result TEXT DEFAULT 'safe_summary_only';
ALTER TABLE public.gd_safety_reviews ADD COLUMN IF NOT EXISTS reviewer_note TEXT;

NOTIFY pgrst, 'reload schema';
