import {
  authorizePatientAccess,
  clean,
  db,
  getActorSession,
  jsonError,
  makeId,
  tryAudit,
} from '../_healthCore.js'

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

    const { data: existing, error: lookupError } = await supabase.from('gd_staff_summaries')
      .select('id,patient_id,actor_id,status,summary_type')
      .eq('id', summaryId).eq('patient_id', patientId).maybeSingle()
    if (lookupError) return jsonError(res, 500, lookupError.message, { migrationRequired: 'Run server/phase5-ai-upgrade.sql in Supabase.' })
    if (!existing) return jsonError(res, 404, 'AI clinical draft not found for this patient.')
    if (existing.status !== 'pending_human_review') return jsonError(res, 409, 'This AI clinical draft has already been reviewed.')

    const now = new Date().toISOString()
    const { data: updated, error: updateError } = await supabase.from('gd_staff_summaries').update({
      status: decision,
      reviewer_type: 'doctor_reviewed',
      reviewer_note: reviewerNote || null,
      reviewed_by: actor.id,
      reviewed_at: now,
    }).eq('id', summaryId).eq('patient_id', patientId).eq('status', 'pending_human_review')
      .select('id,patient_id,summary_type,summary_text,reviewer_type,reviewer_note,reviewed_by,reviewed_at,status,consultation_id,created_at')
      .maybeSingle()
    if (updateError) return jsonError(res, 500, updateError.message)
    if (!updated) return jsonError(res, 409, 'This AI clinical draft changed while you were reviewing it.')

    const { error: reviewError } = await supabase.from('gd_safety_reviews').update({
      review_result: decision,
      reviewer_note: reviewerNote || (decision === 'approved' ? 'Doctor reviewed and approved this AI-assisted draft.' : 'Doctor reviewed this AI-assisted draft and did not approve it for patient-facing use.'),
      reviewed_by: actor.id,
      reviewed_at: now,
    }).eq('staff_summary_id', summaryId).eq('patient_id', patientId)
    if (reviewError) return jsonError(res, 500, 'The AI summary review was saved, but its safety-review record could not be updated: ' + reviewError.message)

    await supabase.from('health_passport_events').insert({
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
    })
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
      const { data, error } = await supabase.from('gd_assistant_intakes').insert(row).select('id,patient_id,language_name,summary_text,routing_note,safety_notice,status,created_at').maybeSingle()
      if (error) return jsonError(res, 500, error.message, { migrationRequired: 'Run server/phase5-ai-upgrade.sql in Supabase.' })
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
      await supabase.from('health_passport_events').insert(event)
      await tryAudit(supabase, { actorId: actor.id, actorType: 'patient', action: 'ai_intake_saved_to_passport', resourceType: 'gd_assistant_intakes', resourceId: row.id, riskLevel: 'medium' })
      return res.status(201).json({ intake: data || row, message: 'Saved to your Health Passport.' })
    }

    const patientId = clean(body.patientId, 160)
    if (!patientId) return jsonError(res, 400, 'Enter the patient ID to attach this advisory summary to a patient record.')
    const access = await authorizePatientAccess(supabase, req, patientId, { doctorOnly: true })
    if (!access.ok) return jsonError(res, access.status, access.error)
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
    const { data, error } = await supabase.from('gd_staff_summaries').insert(summary).select('id,patient_id,summary_type,summary_text,reviewer_type,status,consultation_id,created_at').maybeSingle()
    if (error) return jsonError(res, 500, error.message, { migrationRequired: 'Run server/phase5-ai-upgrade.sql in Supabase.' })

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
    const { error: reviewError } = await supabase.from('gd_safety_reviews').insert(review)
    if (reviewError) return jsonError(res, 500, 'The summary was saved, but the safety-review record could not be created: ' + reviewError.message)

    await supabase.from('health_passport_events').insert({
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
    })
    await tryAudit(supabase, { actorId: actor.id, actorType: 'doctor', action: 'clinical_ai_draft_saved', resourceType: 'gd_staff_summaries', resourceId: summary.id, riskLevel: 'high', metadata: { patientId, consultationId } })
    return res.status(201).json({
      staffSummary: data || summary,
      safetyReviewId: review.id,
      reviewPending: true,
      message: 'Saved to the patient record as an unsigned draft pending doctor review.',
    })
  }

  res.setHeader('Allow', 'GET, POST, PATCH')
  return jsonError(res, 405, 'Method not allowed.')
}
