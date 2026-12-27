import {
  authorizePatientAccess,
  clean,
  db,
  getActorSession,
  jsonError,
  makeId,
  tryAudit,
} from '../_healthCore.js'

const REQUIRED_AI_CONSENTS = ['medical_data_processing', 'ai_assistance']

async function hasRequiredAiConsent(supabase, patientId) {
  const checks = await Promise.all(REQUIRED_AI_CONSENTS.map((type) => supabase.from('patient_consents')
    .select('consent_given,created_at')
    .eq('patient_id', patientId)
    .eq('consent_type', type)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()))
  const failed = checks.find((result) => result.error)
  if (failed) return { ok: false, error: failed.error.message }
  const missing = REQUIRED_AI_CONSENTS.filter((type, index) => checks[index].data?.consent_given !== true)
  return { ok: missing.length === 0, missing }
}

export default async function handler(req, res) {
  const supabase = db()
  if (!supabase) return jsonError(res, 500, 'Supabase is not configured.')

  const actor = getActorSession(req)
  if (!actor) return jsonError(res, 401, 'A valid signed-in patient or doctor session is required.')

  if (req.method === 'GET') {
    if (actor.type === 'patient') {
      const [intakes, approvedSummaries] = await Promise.all([
        supabase.from('gd_assistant_intakes').select('id,language_name,summary_text,routing_note,safety_notice,status,created_at')
          .eq('patient_id', actor.id).order('created_at', { ascending: false }).limit(50),
        supabase.from('gd_staff_summaries').select('id,summary_type,summary_text,reviewer_type,reviewer_note,reviewed_by,reviewed_at,status,consultation_id,created_at')
          .eq('patient_id', actor.id).eq('status', 'approved').order('reviewed_at', { ascending: false }).limit(50),
      ])
      if (intakes.error || approvedSummaries.error) return jsonError(res, 500, [intakes.error?.message, approvedSummaries.error?.message].filter(Boolean).join(' | '), { migrationRequired: 'Run server/phase5-ai-upgrade.sql in Supabase.' })
      return res.json({ intakes: intakes.data || [], approvedSummaries: approvedSummaries.data || [] })
    }

    const patientId = clean(req.query?.patientId, 160)
    if (patientId) {
      const access = await authorizePatientAccess(supabase, req, patientId, { doctorOnly: true })
      if (!access.ok) return jsonError(res, access.status, access.error)
      const [summaries, reviews] = await Promise.all([
        supabase.from('gd_staff_summaries').select('id,patient_id,summary_type,summary_text,reviewer_type,status,actor_id,reviewer_note,reviewed_by,reviewed_at,consultation_id,created_at')
          .eq('patient_id', patientId).order('created_at', { ascending: false }).limit(50),
        supabase.from('gd_safety_reviews').select('id,patient_id,staff_summary_id,consultation_id,review_result,reviewer_note,reviewed_by,reviewed_at,created_at')
          .eq('patient_id', patientId).order('created_at', { ascending: false }).limit(50),
      ])
      if (summaries.error || reviews.error) return jsonError(res, 500, [summaries.error?.message, reviews.error?.message].filter(Boolean).join(' | '), { migrationRequired: 'Run server/phase5-ai-upgrade.sql in Supabase.' })
      return res.json({ staffSummaries: summaries.data || [], safetyReviews: reviews.data || [] })
    }

    const { data, error } = await supabase.from('gd_staff_summaries')
      .select('id,patient_id,summary_type,summary_text,reviewer_type,status,consultation_id,created_at')
      .eq('actor_id', actor.id).order('created_at', { ascending: false }).limit(50)
    if (error) return jsonError(res, 500, error.message, { migrationRequired: 'Run server/phase5-ai-upgrade.sql in Supabase.' })
    return res.json({ staffSummaries: data || [] })
  }

  if (req.method === 'PATCH') {
    if (actor.type !== 'doctor') return jsonError(res, 403, 'Only an authorised doctor may review an AI clinical draft.')
    const body = req.body || {}
    const patientId = clean(body.patientId, 160)
    const summaryId = clean(body.summaryId, 160)
    const decision = clean(body.decision, 40)
    const reviewerNote = clean(body.reviewerNote, 2400)
    if (!patientId || !summaryId || !['approved', 'rejected', 'needs_revision'].includes(decision)) {
      return jsonError(res, 400, 'patientId, summaryId and a valid review decision are required.')
    }
    const access = await authorizePatientAccess(supabase, req, patientId, { doctorOnly: true })
    if (!access.ok) return jsonError(res, access.status, access.error)
    if (decision === 'approved') {
      const consent = await hasRequiredAiConsent(supabase, patientId)
      if (consent.error) return jsonError(res, 500, consent.error, { migrationRequired: 'Run server/phase1-health-os.sql in Supabase.' })
      if (!consent.ok) return jsonError(res, 403, 'The patient has withdrawn or has not granted the required AI and medical-data consent. This summary cannot be published to the patient.', { requiredConsents: consent.missing })
    }

    const { data: existing, error: lookupError } = await supabase.from('gd_staff_summaries')
      .select('id,patient_id,actor_id,status,summary_type')
      .eq('id', summaryId).eq('patient_id', patientId).maybeSingle()
    if (lookupError) return jsonError(res, 500, lookupError.message, { migrationRequired: 'Run server/phase5-ai-upgrade.sql in Supabase.' })
    if (!existing) return jsonError(res, 404, 'AI clinical draft not found for this patient.')
    if (existing.status !== 'pending_human_review') return jsonError(res, 409, 'This AI clinical draft has already been reviewed.')

    const now = new Date().toISOString()
    const passportEvent = {
      id: makeId('hpe'),
      patient_id: patientId,
      event_type: decision === 'approved' ? 'clinical_ai_advisory_approved' : 'clinical_ai_advisory_reviewed',
      title: decision === 'approved' ? 'Clinician-approved AI-assisted summary' : 'AI-assisted summary reviewed',
      summary: decision === 'approved'
        ? 'A doctor reviewed and approved this AI-assisted summary for patient viewing. It remains a clinical summary, not a prescription.'
        : 'A doctor reviewed this AI-assisted summary. It was not approved for patient-facing use.',
      source_table: 'gd_staff_summaries',
      source_id: summaryId,
      event_at: now,
      metadata: { status: decision, reviewerId: actor.id },
      created_at: now,
    }
    const { data: updated, error: reviewError } = await supabase.rpc('gd_review_ai_summary_with_event', {
      p_summary_id: summaryId,
      p_patient_id: patientId,
      p_decision: decision,
      p_reviewer_id: actor.id,
      p_reviewer_note: reviewerNote || null,
      p_passport_event: passportEvent,
    })
    if (reviewError) return jsonError(res, 500, reviewError.message, { migrationRequired: 'Run the latest server/phase1-to-phase5-hardening.sql migration.' })
    await tryAudit(supabase, {
      actorId: actor.id,
      actorType: 'doctor',
      action: 'clinical_ai_draft_reviewed',
      resourceType: 'gd_staff_summaries',
      resourceId: summaryId,
      riskLevel: 'high',
      metadata: { patientId, decision },
    })
    return res.json({ staffSummary: updated, decision, patientVisible: decision === 'approved' })
  }

  if (req.method === 'POST') {
    const body = req.body || {}
    const sourceText = clean(body.sourceText, 6000)
    const summaryText = clean(body.summaryText, 10000)
    const now = new Date().toISOString()
    if (!sourceText || !summaryText) return jsonError(res, 400, 'Source text and the AI summary are required.')

    if (actor.type === 'patient') {
      const consent = await hasRequiredAiConsent(supabase, actor.id)
      if (consent.error) return jsonError(res, 500, consent.error, { migrationRequired: 'Run server/phase1-health-os.sql in Supabase.' })
      if (!consent.ok) return jsonError(res, 403, 'Saving AI-generated information requires your latest Medical Data Processing and AI Assistance consent. Update your choices in Health Passport first.', { requiredConsents: consent.missing })
      const row = {
        id: makeId('ai-intake'),
        patient_id: actor.id,
        patient_code: clean(body.patientCode, 160) || null,
        language_name: clean(body.languageName, 60) || 'English',
        intake_text: sourceText,
        summary_text: summaryText,
        routing_note: 'Patient-saved AI information; clinician review may be appropriate',
        safety_notice: 'AI-generated information only. Not a diagnosis or prescription.',
        actor_id: actor.id,
        status: 'saved_by_patient',
        created_at: now,
        updated_at: now,
      }
      const event = {
        id: makeId('hpe'),
        patient_id: actor.id,
        event_type: 'ai_intake_saved',
        title: 'AI health intake saved',
        summary: 'Patient-saved AI information. This is not a diagnosis or prescription.',
        source_table: 'gd_assistant_intakes',
        source_id: row.id,
        event_at: now,
        metadata: { status: row.status },
        created_at: now,
      }
      const { data: bundle, error } = await supabase.rpc('gd_create_patient_ai_intake_bundle', {
        p_intake: row,
        p_passport_event: event,
      })
      if (error) return jsonError(res, 500, error.message, { migrationRequired: 'Run the latest server/phase1-to-phase5-hardening.sql migration.' })
      await tryAudit(supabase, { actorId: actor.id, actorType: 'patient', action: 'ai_intake_saved_to_passport', resourceType: 'gd_assistant_intakes', resourceId: row.id, riskLevel: 'medium' })
      return res.status(201).json({ intake: bundle?.intake || row, message: 'Saved to your Health Passport.' })
    }

    const patientId = clean(body.patientId, 160)
    if (!patientId) return jsonError(res, 400, 'Enter the patient ID to attach this advisory summary to a patient record.')
    const access = await authorizePatientAccess(supabase, req, patientId, { doctorOnly: true })
    if (!access.ok) return jsonError(res, access.status, access.error)
    const consent = await hasRequiredAiConsent(supabase, patientId)
    if (consent.error) return jsonError(res, 500, consent.error, { migrationRequired: 'Run server/phase1-health-os.sql in Supabase.' })
    if (!consent.ok) return jsonError(res, 403, 'Saving a doctor AI advisory requires the patient\'s latest Medical Data Processing and AI Assistance consent.', { requiredConsents: consent.missing })
    const consultationId = clean(body.consultationId, 160) || null

    const summary = {
      id: makeId('staff-summary'),
      patient_id: patientId,
      patient_code: clean(body.patientCode, 160) || null,
      summary_type: 'doctor_advisory',
      source_text: sourceText,
      summary_text: summaryText,
      reviewer_type: 'doctor_unreviewed',
      actor_id: actor.id,
      consultation_id: consultationId,
      status: 'pending_human_review',
      reviewed_by: null,
      reviewed_at: null,
      created_at: now,
    }
    const review = {
      id: makeId('safety-review'),
      user_id: actor.id,
      user_type: 'doctor',
      patient_id: patientId,
      patient_code: clean(body.patientCode, 160) || null,
      consultation_id: consultationId,
      source_text: sourceText,
      review_result: 'pending_human_review',
      reviewer_note: 'AI output saved as an advisory draft. The treating doctor must independently verify all facts, tests, medicines and decisions.',
      staff_summary_id: summary.id,
      metadata: { staffSummaryId: summary.id, savedByDoctor: actor.id },
      created_at: now,
    }
    const passportEvent = {
      id: makeId('hpe'),
      patient_id: patientId,
      event_type: 'clinical_ai_advisory_saved',
      title: 'AI-assisted clinical draft added',
      summary: 'A clinician saved an AI-assisted draft. It is pending independent doctor review and is not a signed diagnosis or prescription.',
      source_table: 'gd_staff_summaries',
      source_id: summary.id,
      event_at: now,
      metadata: { status: summary.status, consultationId },
      created_at: now,
    }
    const { data: bundle, error } = await supabase.rpc('gd_create_doctor_ai_summary_bundle', {
      p_summary: summary,
      p_safety_review: review,
      p_passport_event: passportEvent,
    })
    if (error) return jsonError(res, 500, error.message, { migrationRequired: 'Run the latest server/phase1-to-phase5-hardening.sql migration.' })
    const savedSummary = bundle?.staffSummary || summary
    await tryAudit(supabase, { actorId: actor.id, actorType: 'doctor', action: 'clinical_ai_draft_saved', resourceType: 'gd_staff_summaries', resourceId: savedSummary.id, riskLevel: 'high', metadata: { patientId, consultationId } })
    return res.status(201).json({
      staffSummary: savedSummary,
      safetyReviewId: bundle?.safetyReview?.id || review.id,
      reviewPending: true,
      message: 'Saved to the patient record as an unsigned draft pending doctor review.',
    })
  }

  res.setHeader('Allow', 'GET, POST, PATCH')
  return jsonError(res, 405, 'Method not allowed.')
}
