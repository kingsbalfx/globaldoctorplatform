import { clean, db, jsonError, makeId, tryAudit, authorizePatientAccess } from '../_healthCore.js'

async function attachTasks(supabase, plans) {
  const rows = Array.isArray(plans) ? plans : []
  if (!rows.length) return rows
  const ids = rows.map((plan) => plan.id).filter(Boolean)
  const { data, error } = await supabase.from('care_plan_tasks')
    .select('*').in('care_plan_id', ids).order('created_at', { ascending: true })
  if (error) return rows.map((plan) => ({ ...plan, tasks: [], task_error: error.message }))
  const grouped = (data || []).reduce((acc, task) => {
    if (!acc[task.care_plan_id]) acc[task.care_plan_id] = []
    acc[task.care_plan_id].push(task)
    return acc
  }, {})
  return rows.map((plan) => ({ ...plan, tasks: grouped[plan.id] || [] }))
}

export default async function handler(req, res) {
  const supabase = db()
  if (!supabase) return jsonError(res, 500, 'Supabase is not configured.')

  if (req.method === 'GET') {
    const patientId = clean(req.query?.patientId, 160)
    if (!patientId) return jsonError(res, 400, 'patientId is required.')
    const access = await authorizePatientAccess(supabase, req, patientId)
    if (!access.ok) return jsonError(res, access.status, access.error)
    const { data, error } = await supabase.from('patient_care_plans')
      .select('*').eq('patient_id', patientId).order('created_at', { ascending: false }).limit(50)
    if (error) return jsonError(res, 500, error.message, { migrationRequired: 'Run server/phase1-health-os.sql in Supabase.' })
    return res.json({ carePlans: await attachTasks(supabase, data || []) })
  }

  if (req.method === 'POST') {
    const body = req.body || {}
    const patientId = clean(body.patientId, 160)
    const title = clean(body.title, 220)
    if (!patientId || !title) return jsonError(res, 400, 'patientId and title are required.')
    const access = await authorizePatientAccess(supabase, req, patientId, { doctorOnly: true })
    if (!access.ok) return jsonError(res, access.status, access.error)

    const now = new Date().toISOString()
    const plan = {
      id: makeId('careplan'),
      patient_id: patientId,
      doctor_id: access.actor.id,
      consultation_id: clean(body.consultationId, 160) || null,
      title,
      diagnosis: clean(body.diagnosis, 500) || null,
      goals: clean(body.goals, 3000) || null,
      instructions: clean(body.instructions, 6000) || null,
      red_flags: clean(body.redFlags, 3000) || null,
      follow_up_date: body.followUpDate || null,
      status: clean(body.status, 40) || 'active',
      created_by_type: access.actor.type,
      created_by_id: access.actor.id,
      created_at: now,
      updated_at: now,
    }

    const tasks = (Array.isArray(body.tasks) ? body.tasks : []).map((task) => ({
      id: makeId('task'),
      care_plan_id: plan.id,
      patient_id: patientId,
      task_type: clean(task.taskType || task.type, 80) || 'instruction',
      title: clean(task.title, 220),
      details: clean(task.details, 2000) || null,
      due_at: task.dueAt || null,
      completed: false,
      created_at: now,
    })).filter((task) => task.title)

    const populationTasks = tasks.map((task) => ({
      id: makeId('poptask'),
      program_id: null,
      patient_id: patientId,
      patient_code: null,
      assigned_to: access.actor.id,
      assigned_facility: null,
      task_type: task.task_type || 'follow_up',
      title: task.title,
      details: task.details,
      priority: 'normal',
      due_at: task.due_at,
      status: 'open',
      completed_at: null,
      created_by_type: 'doctor',
      created_by_id: access.actor.id,
      metadata: { source: 'patient_care_plans', carePlanId: plan.id, carePlanTaskId: task.id },
      created_at: now,
      updated_at: now,
    }))

    const passportEvent = {
      id: makeId('hpe'),
      patient_id: patientId,
      event_type: 'care_plan',
      title: plan.title,
      summary: plan.instructions || plan.goals || '',
      source_table: 'patient_care_plans',
      source_id: plan.id,
      event_at: now,
      metadata: { diagnosis: plan.diagnosis, taskCount: tasks.length },
      created_at: now,
    }

    // All four records are committed together or rolled back together.
    const { data: bundle, error } = await supabase.rpc('gd_create_care_plan_bundle', {
      p_plan: plan,
      p_tasks: tasks,
      p_population_tasks: populationTasks,
      p_passport_event: passportEvent,
    })
    if (error) return jsonError(res, 500, error.message, { migrationRequired: 'Run server/phase1-to-phase5-hardening.sql in Supabase.' })

    const savedPlan = bundle?.carePlan || plan
    const savedTasks = Array.isArray(bundle?.tasks) ? bundle.tasks : tasks
    const populationTaskCount = Number(bundle?.populationTaskCount || 0)

    await tryAudit(supabase, {
      actorId: access.actor.id,
      actorType: plan.created_by_type,
      action: 'care_plan_created',
      resourceType: 'patient_care_plans',
      resourceId: plan.id,
      riskLevel: 'medium',
      metadata: { patientId, diagnosis: plan.diagnosis, taskCount: savedTasks.length },
    })

    return res.status(201).json({
      carePlan: { ...savedPlan, tasks: savedTasks },
      populationTaskCount,
      taskWarning: null,
      message: 'Care plan and linked follow-up tasks created atomically.',
    })
  }

  res.setHeader('Allow', 'GET, POST')
  return jsonError(res, 405, 'Method not allowed.')
}
