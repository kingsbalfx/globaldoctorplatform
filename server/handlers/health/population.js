import {
  authorizePatientAccess,
  clean,
  db,
  getActorSession,
  getPlatformAdminFromRequest,
  jsonError,
  makeId,
  tryAudit,
} from '../_healthCore.js'

const TABLES = {
  programs: 'gd_population_programs',
  tasks: 'gd_population_tasks',
  campaigns: 'gd_health_campaigns',
  stock: 'gd_population_stock',
  metrics: 'gd_population_metrics',
}

function makeCode(prefix) {
  return `${prefix}-${makeId('').replace(/[^a-z0-9]/gi, '').toUpperCase().slice(-10)}`
}

async function readRows(supabase, table, configure = (query) => query) {
  const query = configure(supabase.from(table).select('*').order('created_at', { ascending: false }).limit(120))
  const { data, error } = await query
  return { data: data || [], error: error?.message || null }
}

export default async function handler(req, res) {
  const supabase = db()
  if (!supabase) return jsonError(res, 500, 'Supabase is not configured.')

  const admin = await getPlatformAdminFromRequest(supabase, req)
  const actor = admin || getActorSession(req)
  if (!actor) return jsonError(res, 401, 'A valid patient/doctor session or platform-admin login is required.')

  if (req.method === 'GET') {
    if (actor.type === 'patient') {
      const patientId = actor.id
      const [requests, consents, fileLogs, campaigns] = await Promise.all([
        readRows(supabase, 'gd_patient_data_requests', (q) => q.eq('patient_id', patientId)),
        readRows(supabase, 'gd_consent_history', (q) => q.eq('patient_id', patientId)),
        readRows(supabase, 'gd_file_access_events', (q) => q.eq('patient_id', patientId)),
        readRows(supabase, TABLES.campaigns, (q) => q.eq('status', 'active').in('target_audience', ['general_public', 'patients']).or(`scheduled_at.is.null,scheduled_at.lte.${new Date().toISOString()}`)),
      ])
      const failed = [requests, consents, fileLogs, campaigns].filter((x) => x.error)
      return res.json({
        role: 'patient',
        dataRequests: requests.data,
        consentHistory: consents.data,
        fileAccessEvents: fileLogs.data,
        campaigns: campaigns.data,
        warnings: failed.map((x) => x.error),
      })
    }

    if (actor.type === 'doctor') {
      const [programs, tasks, campaigns] = await Promise.all([
        readRows(supabase, TABLES.programs, (q) => q.in('status', ['active', 'planned'])),
        readRows(supabase, TABLES.tasks, (q) => q.eq('assigned_to', actor.id)),
        readRows(supabase, TABLES.campaigns, (q) => q.eq('status', 'active').in('target_audience', ['general_public', 'doctors']).or(`scheduled_at.is.null,scheduled_at.lte.${new Date().toISOString()}`)),
      ])
      // Inventory and facility metrics are only visible when the signed-in doctor
      // has an explicit facility scope in an assigned operational task. Never
      // return global stock as a convenience fallback.
      const facilityIds = [...new Set((tasks.data || []).map((task) => clean(task.assigned_facility, 160)).filter(Boolean))]
      const [stock, metrics] = facilityIds.length
        ? await Promise.all([
          readRows(supabase, TABLES.stock, (q) => q.in('facility_id', facilityIds)),
          readRows(supabase, TABLES.metrics, (q) => q.in('facility_id', facilityIds)),
        ])
        : [{ data: [], error: null }, { data: [], error: null }]
      const failed = [programs, tasks, campaigns, stock, metrics].filter((x) => x.error)
      const warnings = failed.map((x) => x.error)
      if (!facilityIds.length) warnings.push('Facility stock and metrics are hidden until an authorised facility assignment is configured.')
      return res.json({
        role: 'doctor',
        programs: programs.data,
        tasks: tasks.data,
        campaigns: campaigns.data,
        stock: stock.data,
        metrics: metrics.data,
        warnings,
      })
    }

    const [
      programs, tasks, campaigns, stock, metrics, permissions,
      fileLogs, dataRequests, consentHistory, securitySteps,
    ] = await Promise.all([
      readRows(supabase, TABLES.programs),
      readRows(supabase, TABLES.tasks),
      readRows(supabase, TABLES.campaigns),
      readRows(supabase, TABLES.stock),
      readRows(supabase, TABLES.metrics),
      readRows(supabase, 'gd_role_permissions'),
      readRows(supabase, 'gd_file_access_events'),
      readRows(supabase, 'gd_patient_data_requests'),
      readRows(supabase, 'gd_consent_history'),
      readRows(supabase, 'gd_admin_security_steps'),
    ])
    const all = [programs, tasks, campaigns, stock, metrics, permissions, fileLogs, dataRequests, consentHistory, securitySteps]
    return res.json({
      role: 'admin',
      programs: programs.data,
      tasks: tasks.data,
      campaigns: campaigns.data,
      stock: stock.data,
      metrics: metrics.data,
      permissions: permissions.data,
      fileAccessEvents: fileLogs.data,
      dataRequests: dataRequests.data,
      consentHistory: consentHistory.data,
      securitySteps: securitySteps.data,
      warnings: all.filter((x) => x.error).map((x) => x.error),
    })
  }

  if (req.method === 'POST') {
    const body = req.body || {}
    const module = clean(body.module, 80)
    const now = new Date().toISOString()

    if (actor.type === 'patient') {
      if (module !== 'data_request') return jsonError(res, 403, 'Patient accounts may only submit requests about their own data.')
      const requestType = clean(body.requestType, 40) || 'access'
      if (!['access', 'export', 'correction', 'erasure'].includes(requestType)) return jsonError(res, 400, 'Unsupported data-request type.')
      const row = {
        id: makeId('datareq'),
        request_code: makeCode('DREQ'),
        patient_id: actor.id,
        request_type: requestType,
        contact: clean(body.contact, 180) || null,
        status: 'pending',
        notes: clean(body.notes, 1200) || null,
        created_at: now,
        updated_at: now,
      }
      const { data, error } = await supabase.from('gd_patient_data_requests').insert(row).select('*').maybeSingle()
      if (error) return jsonError(res, 500, error.message, { migrationRequired: 'Run server/phase4-population-health.sql in Supabase.' })
      await tryAudit(supabase, { actorId: actor.id, actorType: 'patient', action: 'patient_data_request_created', resourceType: 'gd_patient_data_requests', resourceId: row.id, riskLevel: 'medium', metadata: { requestType } })
      return res.status(201).json({ dataRequest: data || row, message: 'Your data request has been submitted for review.' })
    }

    if (actor.type === 'doctor') {
      if (module !== 'task_status') return jsonError(res, 403, 'Doctors may update only tasks assigned to their own account.')
      const taskId = clean(body.taskId, 160)
      const status = clean(body.status, 40)
      if (!taskId || !['open', 'in_progress', 'completed', 'blocked'].includes(status)) return jsonError(res, 400, 'A task ID and valid status are required.')
      const { data, error } = await supabase.rpc('gd_update_population_task_status', {
        p_task_id: taskId,
        p_actor_id: actor.id,
        p_status: status,
      })
      if (error) return jsonError(res, 500, error.message, { migrationRequired: 'Run the latest server/phase1-to-phase5-hardening.sql migration.' })
      const task = data?.task || null
      if (!task) return jsonError(res, 404, 'Assigned task not found.')
      const carePlanSyncWarning = data?.carePlanSyncWarning || null

      await tryAudit(supabase, { actorId: actor.id, actorType: 'doctor', action: 'population_task_updated', resourceType: TABLES.tasks, resourceId: taskId, riskLevel: 'low', metadata: { status, carePlanTaskId: task?.metadata?.carePlanTaskId || null } })
      return res.json({ task, carePlanSyncWarning, message: 'Assigned task updated and linked Health Passport task synchronised.' })
    }

    if (module === 'program') {
      const name = clean(body.name, 180)
      if (!name) return jsonError(res, 400, 'Program name is required.')
      const row = {
        id: makeId('program'),
        program_code: makeCode('PRG'),
        name,
        target_group: clean(body.targetGroup, 180) || null,
        description: clean(body.description, 2400) || null,
        region: clean(body.region, 180) || null,
        status: ['planned', 'active', 'paused', 'completed'].includes(body.status) ? body.status : 'planned',
        starts_at: body.startsAt || null,
        ends_at: body.endsAt || null,
        created_by_type: actor.type,
        created_by_id: actor.id,
        metadata: body.metadata || {},
        created_at: now,
        updated_at: now,
      }
      const { data, error } = await supabase.from(TABLES.programs).insert(row).select('*').maybeSingle()
      if (error) return jsonError(res, 500, error.message, { migrationRequired: 'Run server/phase4-population-health.sql in Supabase.' })
      await tryAudit(supabase, { actorId: actor.id, actorType: actor.type, action: 'population_program_created', resourceType: TABLES.programs, resourceId: row.id, riskLevel: 'medium' })
      return res.status(201).json({ program: data || row })
    }

    if (module === 'task') {
      const title = clean(body.title, 220)
      const programId = clean(body.programId, 160)
      const patientId = clean(body.patientId, 160)
      if (!title) return jsonError(res, 400, 'Task title is required.')
      // This branch is platform-admin-only; patient-specific access is verified when doctors
      // update their own assigned tasks, not when an admin creates the work item.
      const row = {
        id: makeId('poptask'),
        program_id: programId || null,
        patient_id: patientId || null,
        patient_code: clean(body.patientCode, 160) || null,
        assigned_to: clean(body.assignedTo, 160) || null,
        assigned_facility: clean(body.assignedFacility, 160) || null,
        task_type: clean(body.taskType, 80) || 'follow_up',
        title,
        details: clean(body.details, 2400) || null,
        priority: ['low', 'normal', 'high', 'urgent'].includes(body.priority) ? body.priority : 'normal',
        due_at: body.dueAt || null,
        status: 'open',
        completed_at: null,
        created_by_type: actor.type,
        created_by_id: actor.id,
        metadata: body.metadata || {},
        created_at: now,
        updated_at: now,
      }
      const { data, error } = await supabase.from(TABLES.tasks).insert(row).select('*').maybeSingle()
      if (error) return jsonError(res, 500, error.message, { migrationRequired: 'Run server/phase4-population-health.sql in Supabase.' })
      await tryAudit(supabase, { actorId: actor.id, actorType: actor.type, action: 'population_task_created', resourceType: TABLES.tasks, resourceId: row.id, riskLevel: row.priority === 'urgent' ? 'high' : 'medium', metadata: { programId, patientId, assignedTo: row.assigned_to } })
      return res.status(201).json({ task: data || row })
    }

    if (module === 'campaign') {
      const title = clean(body.title, 220)
      const message = clean(body.message, 5000)
      if (!title || !message) return jsonError(res, 400, 'Campaign title and message are required.')
      const allowedChannels = ['in_app', 'sms', 'whatsapp', 'email']
      const requestedChannels = Array.isArray(body.deliveryChannels)
        ? body.deliveryChannels
        : [body.channel || 'in_app']
      const deliveryChannels = [...new Set(requestedChannels
        .map((value) => clean(value, 24).toLowerCase())
        .filter((value) => allowedChannels.includes(value)))]
      if (!deliveryChannels.length) return jsonError(res, 400, 'Select at least one valid campaign delivery channel.')
      const suppliedMetadata = body.metadata && typeof body.metadata === 'object' && !Array.isArray(body.metadata)
        ? body.metadata : {}
      const scheduledAt = body.scheduledAt ? new Date(body.scheduledAt).toISOString() : null
      const row = {
        id: makeId('campaign'),
        campaign_code: makeCode('CMP'),
        program_id: clean(body.programId, 160) || null,
        title,
        message,
        language_name: clean(body.languageName, 60) || 'English',
        target_audience: clean(body.targetAudience, 180) || 'general_public',
        channel: deliveryChannels.join(','),
        status: body.status === 'active' ? 'active' : 'draft',
        scheduled_at: scheduledAt,
        published_at: body.status === 'active' && (!scheduledAt || new Date(scheduledAt).getTime() <= Date.now()) ? now : null,
        created_by_type: actor.type,
        created_by_id: actor.id,
        metadata: { ...suppliedMetadata, deliveryChannels },
        created_at: now,
        updated_at: now,
      }
      const { data, error } = await supabase.from(TABLES.campaigns).insert(row).select('*').maybeSingle()
      if (error) return jsonError(res, 500, error.message, { migrationRequired: 'Run server/phase4-population-health.sql in Supabase.' })
      await tryAudit(supabase, {
        actorId: actor.id,
        actorType: actor.type,
        action: 'population_campaign_created',
        resourceType: TABLES.campaigns,
        resourceId: row.id,
        riskLevel: 'medium',
        metadata: { deliveryChannels, audience: row.target_audience, scheduledAt },
      })
      return res.status(201).json({ campaign: data || row, message: 'Campaign configuration saved. External delivery requires recipient opt-in and configured provider accounts.' })
    }

    if (module === 'stock') {
      const itemName = clean(body.itemName, 180)
      if (!itemName) return jsonError(res, 400, 'Stock item name is required.')
      const onHand = Number(body.quantityOnHand)
      const threshold = Number(body.reorderThreshold)
      if (!Number.isFinite(onHand) || onHand < 0 || !Number.isFinite(threshold) || threshold < 0) return jsonError(res, 400, 'Stock quantity and reorder threshold must be non-negative numbers.')
      const row = {
        id: makeId('stock'),
        facility_id: clean(body.facilityId, 160) || null,
        item_name: itemName,
        unit: clean(body.unit, 50) || 'units',
        quantity_on_hand: onHand,
        reorder_threshold: threshold,
        expires_at: body.expiresAt || null,
        status: onHand <= threshold ? 'reorder_required' : 'available',
        updated_by: actor.id,
        created_at: now,
        updated_at: now,
      }
      const { data, error } = await supabase.from(TABLES.stock).insert(row).select('*').maybeSingle()
      if (error) return jsonError(res, 500, error.message, { migrationRequired: 'Run server/phase4-population-health.sql in Supabase.' })
      await tryAudit(supabase, { actorId: actor.id, actorType: actor.type, action: 'population_stock_updated', resourceType: TABLES.stock, resourceId: row.id, riskLevel: row.status === 'reorder_required' ? 'high' : 'low' })
      return res.status(201).json({ stockItem: data || row })
    }

    if (module === 'metric') {
      const metricName = clean(body.metricName, 180)
      const value = Number(body.metricValue)
      if (!metricName || !Number.isFinite(value)) return jsonError(res, 400, 'Metric name and a numeric value are required.')
      const row = {
        id: makeId('metric'),
        metric_key: clean(body.metricKey, 120) || metricName.toLowerCase().replace(/[^a-z0-9]+/g, '_'),
        metric_name: metricName,
        metric_value: value,
        metric_unit: clean(body.metricUnit, 60) || null,
        region: clean(body.region, 180) || null,
        facility_id: clean(body.facilityId, 160) || null,
        period_start: body.periodStart || null,
        period_end: body.periodEnd || null,
        source: clean(body.source, 180) || 'manual_entry',
        created_by_type: actor.type,
        created_by_id: actor.id,
        metadata: body.metadata || {},
        created_at: now,
      }
      const { data, error } = await supabase.from(TABLES.metrics).insert(row).select('*').maybeSingle()
      if (error) return jsonError(res, 500, error.message, { migrationRequired: 'Run server/phase4-population-health.sql in Supabase.' })
      await tryAudit(supabase, { actorId: actor.id, actorType: actor.type, action: 'population_metric_created', resourceType: TABLES.metrics, resourceId: row.id, riskLevel: 'low' })
      return res.status(201).json({ metric: data || row })
    }

    if (module === 'permission') {
      const roleName = clean(body.roleName, 100)
      const permissionKey = clean(body.permissionKey, 180)
      if (!roleName || !permissionKey) return jsonError(res, 400, 'Role and permission key are required.')
      const row = { id: makeId('perm'), role_name: roleName, permission_key: permissionKey, permission_scope: clean(body.permissionScope, 120) || 'global', allowed: body.allowed !== false, description: clean(body.description, 800), created_at: now }
      const { data, error } = await supabase.from('gd_role_permissions').upsert(row, { onConflict: 'role_name,permission_key,permission_scope' }).select('*').maybeSingle()
      if (error) return jsonError(res, 500, error.message, { migrationRequired: 'Run server/phase4-population-health.sql in Supabase.' })
      await tryAudit(supabase, { actorId: actor.id, actorType: actor.type, action: 'role_permission_updated', resourceType: 'gd_role_permissions', resourceId: row.id, riskLevel: 'high', metadata: { roleName, permissionKey, allowed: row.allowed } })
      return res.status(201).json({ permission: data || row })
    }

    return jsonError(res, 400, 'Unknown population-health action.')
  }

  if (req.method === 'PATCH') {
    if (actor.type !== 'admin') return jsonError(res, 403, 'Only platform admins may review compliance requests.')
    const body = req.body || {}
    const now = new Date().toISOString()
    if (body.module === 'data_request') {
      const id = clean(body.id, 160)
      const status = clean(body.status, 40)
      if (!id || !['pending', 'in_review', 'completed', 'rejected'].includes(status)) return jsonError(res, 400, 'Request ID and a valid status are required.')
      const { data, error } = await supabase.from('gd_patient_data_requests').update({
        status,
        notes: clean(body.notes, 1200) || null,
        reviewed_by: actor.id,
        reviewed_at: now,
        updated_at: now,
      }).eq('id', id).select('*').maybeSingle()
      if (error) return jsonError(res, 500, error.message)
      if (!data) return jsonError(res, 404, 'Data request not found.')
      await tryAudit(supabase, { actorId: actor.id, actorType: 'admin', action: 'patient_data_request_reviewed', resourceType: 'gd_patient_data_requests', resourceId: id, riskLevel: 'medium', metadata: { status } })
      return res.json({ dataRequest: data })
    }
    return jsonError(res, 400, 'Unknown compliance action.')
  }

  res.setHeader('Allow', 'GET, POST, PATCH')
  return jsonError(res, 405, 'Method not allowed.')
}
