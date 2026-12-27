-- GlobalDoctorConnect - Phase 5 AI workflow persistence
-- AI output is advisory only. Doctor-generated content remains pending human review.
-- No automated diagnosis, e-prescribing, prescription signature or autonomous clinical action is enabled.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS public.gd_assistant_intakes (
  id TEXT PRIMARY KEY,
  patient_id TEXT,
  patient_code TEXT,
  language_name TEXT DEFAULT 'English',
  intake_text TEXT,
  summary_text TEXT,
  routing_note TEXT DEFAULT 'human review',
  safety_notice TEXT DEFAULT 'AI information only; not a diagnosis',
  actor_id TEXT,
  status TEXT DEFAULT 'saved',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.gd_staff_summaries (
  id TEXT PRIMARY KEY,
  patient_id TEXT,
  patient_code TEXT,
  summary_type TEXT DEFAULT 'doctor_advisory',
  source_text TEXT,
  summary_text TEXT NOT NULL,
  reviewer_type TEXT DEFAULT 'doctor_unreviewed',
  actor_id TEXT,
  consultation_id TEXT,
  status TEXT DEFAULT 'pending_human_review',
  reviewed_by TEXT,
  reviewed_at TIMESTAMPTZ,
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
  patient_id TEXT,
  patient_code TEXT,
  consultation_id TEXT,
  source_text TEXT,
  review_result TEXT DEFAULT 'pending_human_review',
  reviewer_note TEXT,
  reviewed_by TEXT,
  reviewed_at TIMESTAMPTZ,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Additive compatibility for Phase 5 tables created by the first migration.
ALTER TABLE public.gd_assistant_intakes ADD COLUMN IF NOT EXISTS patient_code TEXT;
ALTER TABLE public.gd_assistant_intakes ADD COLUMN IF NOT EXISTS language_name TEXT DEFAULT 'English';
ALTER TABLE public.gd_assistant_intakes ADD COLUMN IF NOT EXISTS intake_text TEXT;
ALTER TABLE public.gd_assistant_intakes ADD COLUMN IF NOT EXISTS summary_text TEXT;
ALTER TABLE public.gd_assistant_intakes ADD COLUMN IF NOT EXISTS routing_note TEXT DEFAULT 'human review';
ALTER TABLE public.gd_assistant_intakes ADD COLUMN IF NOT EXISTS safety_notice TEXT DEFAULT 'AI information only; not a diagnosis';
ALTER TABLE public.gd_assistant_intakes ADD COLUMN IF NOT EXISTS actor_id TEXT;
ALTER TABLE public.gd_assistant_intakes ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'saved';
ALTER TABLE public.gd_assistant_intakes ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

ALTER TABLE public.gd_staff_summaries ADD COLUMN IF NOT EXISTS patient_code TEXT;
ALTER TABLE public.gd_staff_summaries ADD COLUMN IF NOT EXISTS summary_type TEXT DEFAULT 'doctor_advisory';
ALTER TABLE public.gd_staff_summaries ADD COLUMN IF NOT EXISTS source_text TEXT;
ALTER TABLE public.gd_staff_summaries ADD COLUMN IF NOT EXISTS summary_text TEXT;
ALTER TABLE public.gd_staff_summaries ADD COLUMN IF NOT EXISTS reviewer_type TEXT DEFAULT 'doctor_unreviewed';
ALTER TABLE public.gd_staff_summaries ADD COLUMN IF NOT EXISTS actor_id TEXT;
ALTER TABLE public.gd_staff_summaries ADD COLUMN IF NOT EXISTS consultation_id TEXT;
ALTER TABLE public.gd_staff_summaries ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'pending_human_review';
ALTER TABLE public.gd_staff_summaries ADD COLUMN IF NOT EXISTS reviewed_by TEXT;
ALTER TABLE public.gd_staff_summaries ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;

ALTER TABLE public.gd_support_summaries ADD COLUMN IF NOT EXISTS request_id TEXT;
ALTER TABLE public.gd_support_summaries ADD COLUMN IF NOT EXISTS requester_name TEXT;
ALTER TABLE public.gd_support_summaries ADD COLUMN IF NOT EXISTS source_text TEXT;
ALTER TABLE public.gd_support_summaries ADD COLUMN IF NOT EXISTS summary_text TEXT;
ALTER TABLE public.gd_support_summaries ADD COLUMN IF NOT EXISTS urgency TEXT DEFAULT 'normal';

ALTER TABLE public.gd_safety_reviews ADD COLUMN IF NOT EXISTS user_type TEXT;
ALTER TABLE public.gd_safety_reviews ADD COLUMN IF NOT EXISTS patient_id TEXT;
ALTER TABLE public.gd_safety_reviews ADD COLUMN IF NOT EXISTS patient_code TEXT;
ALTER TABLE public.gd_safety_reviews ADD COLUMN IF NOT EXISTS consultation_id TEXT;
ALTER TABLE public.gd_safety_reviews ADD COLUMN IF NOT EXISTS source_text TEXT;
ALTER TABLE public.gd_safety_reviews ADD COLUMN IF NOT EXISTS review_result TEXT DEFAULT 'pending_human_review';
ALTER TABLE public.gd_safety_reviews ADD COLUMN IF NOT EXISTS reviewer_note TEXT;
ALTER TABLE public.gd_safety_reviews ADD COLUMN IF NOT EXISTS reviewed_by TEXT;
ALTER TABLE public.gd_safety_reviews ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;
ALTER TABLE public.gd_safety_reviews ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS idx_gd_assistant_intakes_patient ON public.gd_assistant_intakes(patient_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_gd_staff_summaries_patient ON public.gd_staff_summaries(patient_id, patient_code, summary_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_gd_staff_summaries_actor ON public.gd_staff_summaries(actor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_gd_support_summaries_request ON public.gd_support_summaries(request_id);
CREATE INDEX IF NOT EXISTS idx_gd_safety_reviews_user ON public.gd_safety_reviews(user_id, user_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_gd_safety_reviews_patient ON public.gd_safety_reviews(patient_id, created_at DESC);

-- Independent workflow fields for doctor review of AI-generated clinical drafts.
ALTER TABLE public.gd_staff_summaries ADD COLUMN IF NOT EXISTS reviewer_note TEXT;
ALTER TABLE public.gd_safety_reviews ADD COLUMN IF NOT EXISTS staff_summary_id TEXT;

CREATE INDEX IF NOT EXISTS idx_gd_safety_reviews_summary ON public.gd_safety_reviews(staff_summary_id);

ALTER TABLE public.gd_assistant_intakes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gd_staff_summaries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gd_support_summaries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gd_safety_reviews ENABLE ROW LEVEL SECURITY;


-- Atomically commit the doctor decision to both the AI summary and its safety-review record.
CREATE OR REPLACE FUNCTION public.gd_review_ai_summary(
  p_summary_id TEXT,
  p_patient_id TEXT,
  p_decision TEXT,
  p_reviewer_id TEXT,
  p_reviewer_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $gdc_ai_review$
DECLARE
  v_summary public.gd_staff_summaries%ROWTYPE;
BEGIN
  IF p_decision NOT IN ('approved', 'rejected', 'needs_revision') THEN
    RAISE EXCEPTION 'Invalid AI review decision.';
  END IF;

  UPDATE public.gd_staff_summaries
  SET status = p_decision,
      reviewer_type = 'doctor_reviewed',
      reviewer_note = NULLIF(p_reviewer_note, ''),
      reviewed_by = p_reviewer_id,
      reviewed_at = NOW()
  WHERE id = p_summary_id
    AND patient_id = p_patient_id
    AND status = 'pending_human_review'
  RETURNING * INTO v_summary;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'AI clinical draft was not found or was already reviewed.';
  END IF;

  UPDATE public.gd_safety_reviews
  SET review_result = p_decision,
      reviewer_note = COALESCE(NULLIF(p_reviewer_note, ''), 'Doctor reviewed the AI-assisted clinical draft.'),
      reviewed_by = p_reviewer_id,
      reviewed_at = NOW()
  WHERE staff_summary_id = p_summary_id
    AND patient_id = p_patient_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Safety-review record is missing; AI review was rolled back.';
  END IF;

  RETURN to_jsonb(v_summary);
END;
$gdc_ai_review$;

REVOKE ALL ON FUNCTION public.gd_review_ai_summary(TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gd_review_ai_summary(TEXT, TEXT, TEXT, TEXT, TEXT) TO service_role;

NOTIFY pgrst, 'reload schema';
