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
      const [intakes, errorCheck] = await Promise.all([
        supabase.from('gd_assistant_intakes').select('id,language_name,summary_text,routing_note,safety_notice,status,created_at')
          .eq('patient_id', actor.id).order('created_at', { ascending: false }).limit(50),
        Promise.resolve(null),
      ])
      if (intakes.error) return jsonError(res, 500, intakes.error.message, { migrationRequired: 'Run server/phase5-ai-upgrade.sql in Supabase.' })
      return res.json({ intakes: intakes.data || [] })
    }

    const patientId = clean(req.query?.patientId, 160)
    if (patientId) {
      const access = await authorizePatientAccess(supabase, req, patientId, { doctorOnly: true })
      if (!access.ok) return jsonError(res, access.status, access.error)
      const [summaries, reviews] = await Promise.all([
        supabase.from('gd_staff_summaries').select('id,patient_id,summary_type,summary_text,reviewer_type,status,consultation_id,created_at')
          .eq('patient_id', patientId).order('created_at', { ascending: false }).limit(50),
        supabase.from('gd_safety_reviews').select('id,patient_id,consultation_id,review_result,reviewer_note,reviewed_by,reviewed_at,created_at')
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
      reviewPending: true,
      message: 'Saved to the patient record as an unsigned draft pending doctor review.',
    })
  }

  res.setHeader('Allow', 'GET, POST')
  return jsonError(res, 405, 'Method not allowed.')
}
