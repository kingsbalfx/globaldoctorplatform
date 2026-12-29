-- Durable, consultation-scoped vital capture and real-time signaling.
-- Apply after SUPABASE_FULL_REPAIR_SCHEMA.sql and server/consultation-chat-audio.sql.

BEGIN;

ALTER TABLE public.vital_parameters
  ADD COLUMN IF NOT EXISTS facility_id TEXT REFERENCES public.facilities(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT,
  ADD COLUMN IF NOT EXISTS updated_by_type TEXT,
  ADD COLUMN IF NOT EXISTS updated_by_id TEXT,
  ADD COLUMN IF NOT EXISTS update_version INTEGER NOT NULL DEFAULT 1;

ALTER TABLE public.vital_parameter_requests
  ADD COLUMN IF NOT EXISTS facility_id TEXT REFERENCES public.facilities(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_vital_parameters_consultation_latest
  ON public.vital_parameters(consultation_id, measured_at DESC);
CREATE INDEX IF NOT EXISTS idx_vital_parameters_facility_patient
  ON public.vital_parameters(facility_id, patient_id, measured_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_vital_parameters_consultation_idempotency
  ON public.vital_parameters(consultation_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_vital_requests_consultation_status
  ON public.vital_parameter_requests(consultation_id, status, requested_at DESC);

ALTER TABLE public.vital_parameters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vital_parameter_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public.vital_parameters FROM PUBLIC, anon, authenticated;
REVOKE ALL PRIVILEGES ON TABLE public.vital_parameter_requests FROM PUBLIC, anon, authenticated;
GRANT ALL PRIVILEGES ON TABLE public.vital_parameters TO service_role;
GRANT ALL PRIVILEGES ON TABLE public.vital_parameter_requests TO service_role;

CREATE OR REPLACE FUNCTION public.gd_save_consultation_vital(
  p_consultation_id TEXT,
  p_patient_id TEXT,
  p_doctor_id TEXT,
  p_facility_id TEXT,
  p_vital_id TEXT,
  p_idempotency_key TEXT,
  p_request_id TEXT,
  p_parameter_name TEXT,
  p_parameter_value TEXT,
  p_unit TEXT,
  p_source TEXT,
  p_confidence NUMERIC,
  p_metadata JSONB,
  p_measured_at TIMESTAMPTZ,
  p_actor_type TEXT,
  p_actor_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_consultation public.consultations_ng%ROWTYPE;
  v_vital public.vital_parameters%ROWTYPE;
  v_request public.vital_parameter_requests%ROWTYPE;
  v_signal_id TEXT;
  v_parameter_name TEXT := LOWER(BTRIM(COALESCE(p_parameter_name, '')));
  v_value TEXT := BTRIM(COALESCE(p_parameter_value, ''));
  v_now TIMESTAMPTZ := clock_timestamp();
BEGIN
  IF COALESCE(BTRIM(p_consultation_id), '') = ''
     OR COALESCE(BTRIM(p_patient_id), '') = ''
     OR COALESCE(BTRIM(p_doctor_id), '') = ''
     OR COALESCE(BTRIM(p_actor_id), '') = ''
     OR COALESCE(p_actor_type, '') NOT IN ('patient', 'doctor', 'facility')
     OR v_parameter_name NOT IN (
       'blood_pressure', 'heart_rate', 'temperature', 'oxygen_level',
       'respiratory_rate', 'glucose', 'weight', 'notes',
       'stress_level', 'tremor', 'reaction_time'
     )
     OR v_value = ''
     OR (v_parameter_name = 'notes' AND LENGTH(v_value) > 2000)
     OR (v_parameter_name <> 'notes' AND LENGTH(v_value) > 80)
     OR (p_confidence IS NOT NULL AND (p_confidence < 0 OR p_confidence > 1))
     OR (p_idempotency_key IS NOT NULL AND LENGTH(p_idempotency_key) > 180) THEN
    RAISE EXCEPTION 'Invalid vital reading.' USING ERRCODE = '22023';
  END IF;

  IF v_parameter_name = 'blood_pressure' THEN
    IF v_value !~ '^[0-9]{2,3}/[0-9]{2,3}$' THEN
      RAISE EXCEPTION 'Blood pressure must use systolic/diastolic format.' USING ERRCODE = '22023';
    END IF;
  ELSIF v_parameter_name <> 'notes' THEN
    IF v_value !~ '^[0-9]+(\.[0-9]{1,2})?$' THEN
      RAISE EXCEPTION 'Vital readings must be numeric except notes and blood pressure.' USING ERRCODE = '22023';
    END IF;
  END IF;

  SELECT * INTO v_consultation
    FROM public.consultations_ng c
   WHERE c.id = p_consultation_id
   FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Consultation not found.' USING ERRCODE = 'P0002';
  END IF;
  IF v_consultation.patient_id IS DISTINCT FROM p_patient_id
     OR v_consultation.doctor_id IS DISTINCT FROM p_doctor_id
     OR v_consultation.facility_id IS DISTINCT FROM p_facility_id
     OR COALESCE(v_consultation.status, '') NOT IN ('in_progress', 'active') THEN
    RAISE EXCEPTION 'Consultation participants or status do not match.' USING ERRCODE = '42501';
  END IF;
  IF NOT (
    (p_actor_type = 'patient' AND p_actor_id = v_consultation.patient_id)
    OR (p_actor_type = 'doctor' AND p_actor_id = v_consultation.doctor_id)
    OR (p_actor_type = 'facility' AND v_consultation.facility_id IS NOT NULL AND p_actor_id = v_consultation.facility_id)
  ) THEN
    RAISE EXCEPTION 'Actor is not a participant in this consultation.' USING ERRCODE = '42501';
  END IF;
  IF p_actor_type = 'patient' AND p_request_id IS NULL THEN
    RAISE EXCEPTION 'Patient vital readings must respond to an active consultation request.' USING ERRCODE = '42501';
  END IF;

  IF p_request_id IS NOT NULL THEN
    SELECT * INTO v_request
      FROM public.vital_parameter_requests r
     WHERE r.id = p_request_id
       AND r.consultation_id = p_consultation_id
       AND r.patient_id = p_patient_id
       AND r.doctor_id = p_doctor_id
       AND r.parameter_name = v_parameter_name
       AND r.status IN ('pending', 'measuring')
     FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Vital request is no longer active or does not match this consultation.' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF p_vital_id IS NOT NULL THEN
    SELECT * INTO v_vital
      FROM public.vital_parameters v
     WHERE v.id = p_vital_id
       AND v.consultation_id = p_consultation_id
       AND v.patient_id = p_patient_id
       AND v.doctor_id = p_doctor_id
       AND v.facility_id IS NOT DISTINCT FROM p_facility_id
     FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Vital reading was not found in this consultation.' USING ERRCODE = 'P0002';
    END IF;
    UPDATE public.vital_parameters
       SET parameter_name = v_parameter_name,
           parameter_value = v_value,
           unit = NULLIF(BTRIM(COALESCE(p_unit, '')), ''),
           source = NULLIF(BTRIM(COALESCE(p_source, 'manual')), ''),
           confidence = p_confidence,
           metadata = COALESCE(p_metadata, '{}'::JSONB),
           measured_at = COALESCE(p_measured_at, v_now),
           updated_by_type = p_actor_type,
           updated_by_id = p_actor_id,
           update_version = update_version + 1,
           updated_at = v_now
     WHERE id = p_vital_id
     RETURNING * INTO v_vital;
  ELSE
    IF p_idempotency_key IS NOT NULL THEN
      SELECT * INTO v_vital
        FROM public.vital_parameters v
       WHERE v.consultation_id = p_consultation_id
         AND v.idempotency_key = p_idempotency_key;
      IF FOUND THEN
        IF v_vital.patient_id IS DISTINCT FROM p_patient_id
           OR v_vital.parameter_name IS DISTINCT FROM v_parameter_name
           OR v_vital.parameter_value IS DISTINCT FROM v_value THEN
          RAISE EXCEPTION 'Vital idempotency key was reused with different data.' USING ERRCODE = '23505';
        END IF;
        RETURN jsonb_build_object('vital', to_jsonb(v_vital), 'replayed', TRUE);
      END IF;
    END IF;

    INSERT INTO public.vital_parameters(
      id, consultation_id, patient_id, doctor_id, facility_id, request_id,
      parameter_name, parameter_value, unit, source, confidence, metadata,
      measured_at, idempotency_key, updated_by_type, updated_by_id,
      update_version, created_at, updated_at
    ) VALUES (
      COALESCE(NULLIF(p_vital_id, ''), 'vital-' || gen_random_uuid()::TEXT),
      p_consultation_id, p_patient_id, p_doctor_id, p_facility_id, p_request_id,
      v_parameter_name, v_value, NULLIF(BTRIM(COALESCE(p_unit, '')), ''),
      COALESCE(NULLIF(BTRIM(p_source), ''), 'manual'), p_confidence,
      COALESCE(p_metadata, '{}'::JSONB), COALESCE(p_measured_at, v_now),
      p_idempotency_key, p_actor_type, p_actor_id, 1, v_now, v_now
    ) RETURNING * INTO v_vital;
  END IF;

  IF p_request_id IS NOT NULL THEN
    UPDATE public.vital_parameter_requests
       SET status = 'completed', completed_at = v_now, updated_at = v_now
     WHERE id = p_request_id;
  END IF;

  v_signal_id := 'vital-signal-' || gen_random_uuid()::TEXT;
  INSERT INTO public.video_signals(id, room_id, sender_id, sender_type, type, payload, created_at)
  VALUES (
    v_signal_id,
    p_consultation_id,
    p_actor_id,
    p_actor_type,
    'vitals_update',
    jsonb_build_object(
      'consultationId', p_consultation_id,
      'patientId', p_patient_id,
      'doctorId', p_doctor_id,
      'facilityId', p_facility_id,
      'vital', to_jsonb(v_vital)
    ),
    v_now
  );

  RETURN jsonb_build_object('vital', to_jsonb(v_vital), 'signalId', v_signal_id, 'replayed', FALSE);
END;
$function$;

REVOKE ALL ON FUNCTION public.gd_save_consultation_vital(
  TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT,
  NUMERIC, JSONB, TIMESTAMPTZ, TEXT, TEXT
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gd_save_consultation_vital(
  TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT,
  NUMERIC, JSONB, TIMESTAMPTZ, TEXT, TEXT
) TO service_role;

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
VALUES ('consultation-vitals-phase3') ON CONFLICT (migration_id) DO NOTHING;

NOTIFY pgrst, 'reload schema';
COMMIT;
