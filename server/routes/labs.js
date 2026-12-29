// Laboratory ordering, laboratory order listing and laboratory payment routes.
//
// Extracted from server/index.js so the Express entry point only wires domain modules together.
// Shared platform helpers are injected through the dependency object by server/index.js.
import { actorSessionFromRequest } from '../auth/actor-session-proof.js'
import { doctorHasPatientRelationship } from '../handlers/_healthCore.js'
import { calculateLabCommissionNgn } from '../../src/lib/ngPricing.js'

export function registerLabRoutes(app, deps = {}) {
  const { creditFacilityWallet, findConsultationRoom, findPatientByIdentifier, generateId, getFacilityById, getPublicAppUrl, insertAdaptive, sendUserNotificationEmail, supabase, updatePlatformBalance } = deps

  app.post('/api/labs/order', async (req, res) => {
    const actor = actorSessionFromRequest(req)
    if (!actor || actor.actorType !== 'doctor') return res.status(401).json({ error: 'A valid signed doctor session is required.' })
    const { consultationId, patientId, patientName, doctorId, doctorName, doctorLicenseNumber, doctorSignatureDataUrl, facilityId, tests, total_price_ngn } = req.body
    if (!patientId || !doctorId || String(doctorId) !== actor.actorId || !consultationId || !Array.isArray(tests) || !tests.length || !total_price_ngn) return res.status(400).json({ error: 'A matching patient, doctor, consultation, requested tests, and estimated price are required' })

    const { room, error: consultationError } = await findConsultationRoom(String(consultationId))
    if (consultationError) return res.status(503).json({ error: 'Consultation access could not be verified.' })
    if (!room || String(room.patient_id || '') !== String(patientId) || String(room.doctor_id || '') !== actor.actorId) {
      return res.status(403).json({ error: 'This consultation does not match the patient and doctor.' })
    }

    if (facilityId) {
      const facility = await getFacilityById(facilityId)
      if (!facility || String(facility.type || '').toLowerCase() !== 'lab' || facility.is_active === false) return res.status(400).json({ error: 'facilityId must identify an active lab' })
    }

    const [{ data: doctorRow }, patientRecord] = await Promise.all([
      supabase.from('doctors').select('name, license_number, signature_data_url').eq('id', doctorId).maybeSingle(),
      findPatientByIdentifier(patientId),
    ])
    const signatureDataUrl = doctorRow?.signature_data_url || null
    const resolvedPatientId = patientRecord?.id || patientId
    const resolvedPatientName = patientRecord?.name || null
    const resolvedDoctorName = doctorRow?.name || null
    const resolvedDoctorLicenseNumber = doctorLicenseNumber || doctorRow?.license_number || null

    const order = {
      id: generateId('labord'),
      consultation_id: consultationId || null, patient_id: resolvedPatientId, doctor_id: doctorId,
      patient_name: resolvedPatientName, doctor_name: resolvedDoctorName,
      doctor_license_number: resolvedDoctorLicenseNumber,
      doctor_signature_data_url: signatureDataUrl,
      company_name: 'GlobalDoc', logo_text: 'GD',
      facility_id: facilityId, tests, total_price_ngn: Math.round(total_price_ngn),
      status: 'ordered', created_at: new Date().toISOString()
    }
    const { error: labOrderError } = await supabase.from('lab_orders').insert(order)
    if (labOrderError) return res.status(500).json({ error: labOrderError.message })
    await insertAdaptive('notifications', {
      id: generateId('notif'),
      user_id: resolvedPatientId,
      user_type: 'patient',
      notification_type: 'lab_order',
      type: 'lab_order',
      title: 'New lab request available',
      message: `Dr. ${resolvedDoctorName || 'your doctor'} sent a lab request you can review and download.`,
      related_resource_type: 'lab_order',
      related_resource_id: order.id,
      is_read: false,
      notification_channels: ['in_app', 'email'],
      created_at: new Date().toISOString(),
    })
    const emailDelivery = await sendUserNotificationEmail({
      userId: resolvedPatientId,
      userType: 'patient',
      email: patientRecord?.email,
      name: resolvedPatientName,
      subject: 'New GlobalDoc lab request',
      message: `Dr. ${resolvedDoctorName || 'your doctor'} sent a lab request. It is saved in your lab request portal for review and download.`,
      actionUrl: `${getPublicAppUrl()}/patient`,
      purpose: 'lab_order',
      resourceType: 'lab_order',
      resourceId: order.id,
    })
    res.status(201).json({ order, emailDelivery, message: 'Lab order created' })
  })

  app.get('/api/labs/orders', async (req, res) => {
    const actor = actorSessionFromRequest(req)
    if (!actor) return res.status(401).json({ error: 'A valid signed session is required.' })
    const { patientId, doctorId, facilityId, consultationId } = req.query
    let query = supabase.from('lab_orders').select('*').order('created_at', { ascending: false })
    if (actor.actorType === 'patient') {
      if (!patientId || String(patientId) !== actor.actorId) return res.status(403).json({ error: 'Patients can only read their own lab orders.' })
      query = query.eq('patient_id', actor.actorId)
    } else if (actor.actorType === 'doctor') {
      if (doctorId && String(doctorId) !== actor.actorId) return res.status(403).json({ error: 'Doctors can only read their own lab orders.' })
      query = query.eq('doctor_id', actor.actorId)
      if (patientId && !await doctorHasPatientRelationship(supabase, actor.actorId, patientId)) return res.status(403).json({ error: 'This patient is not linked to your clinical records.' })
      if (patientId) query = query.eq('patient_id', patientId)
    } else if (actor.actorType === 'facility') {
      if (!facilityId || String(facilityId) !== actor.actorId) return res.status(403).json({ error: 'Facilities can only read their own lab orders.' })
      query = query.eq('facility_id', actor.actorId)
      if (patientId) {
        const scopedPatient = await supabase.from('patients').select('id').eq('id', patientId).eq('facility_id', actor.actorId).maybeSingle()
        if (scopedPatient.error) return res.status(503).json({ error: 'Facility patient access could not be verified.' })
        if (!scopedPatient.data) return res.status(404).json({ error: 'Patient not found for this facility.' })
        query = query.eq('patient_id', patientId)
      }
    } else return res.status(403).json({ error: 'This account cannot read lab orders.' })
    if (consultationId) query = query.eq('consultation_id', consultationId)
    const { data, error } = await query.limit(100)
    if (error) return res.status(500).json({ error: error.message })
    res.json({ orders: data || [] })
  })

  app.post('/api/labs/pay', async (req, res) => {
    const { orderId, amount_paid_ngn, method } = req.body
    if (!orderId || !amount_paid_ngn) return res.status(400).json({ error: 'orderId and amount_paid_ngn required' })

    const { data: order } = await supabase.from('lab_orders').select('*').eq('id', orderId).maybeSingle()
    if (!order) return res.status(404).json({ error: 'Lab order not found' })
    if (order.status === 'paid') return res.json({ order, message: 'Already paid' })

    const commission = calculateLabCommissionNgn(amount_paid_ngn)
    const payment = {
      id: generateId('labpay'),
      order_id: orderId,
      facility_id: order.facility_id,
      amount_paid_ngn: commission.total_ngn,
      platform_commission_ngn: commission.platform_commission_ngn,
      facility_net_ngn: commission.facility_net_ngn,
      method: method || 'cash',
      created_at: new Date().toISOString()
    }
    await supabase.from('lab_payments').insert(payment)

    await creditFacilityWallet(order.facility_id, commission.facility_net_ngn, { reason: 'Lab payment (net)', ref_type: 'lab_order', ref_id: orderId })
    await updatePlatformBalance(commission.platform_commission_ngn, 0)

    await supabase.from('lab_orders').update({ status: 'paid', paid_at: new Date().toISOString() }).eq('id', orderId)

    res.json({ order: { ...order, status: 'paid' }, payment, message: 'Lab payment recorded' })
  })

  // ---------- ANNOUNCEMENTS ----------

}
