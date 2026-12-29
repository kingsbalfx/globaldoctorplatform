import { useCallback, useEffect, useMemo, useState } from 'react'
import { apiFetch } from '../lib/apiFetch'

const EMPTY = { patients: [], queue: [], referrals: [], pharmacy: [], labs: [], prescriptions: [] }
const WORK_TABS = [
  ['queue', 'Patient queue and triage'],
  ['referrals', 'Referrals'],
  ['pharmacy', 'Pharmacy dispense'],
  ['labs', 'Laboratory'],
]
const VITAL_FIELDS = [
  ['blood_pressure', 'Blood pressure', 'e.g. 120/80'],
  ['heart_rate', 'Heart rate', 'bpm'],
  ['temperature', 'Temperature', '°C'],
  ['oxygen_level', 'SpO₂', '%'],
  ['respiratory_rate', 'Respiratory rate', 'breaths/min'],
  ['glucose', 'Blood glucose', 'mg/dL'],
  ['weight', 'Weight', 'kg'],
  ['notes', 'Triage notes', 'Symptoms or observations'],
]

function fieldClass() {
  return 'w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-cyan-600 focus:ring-2 focus:ring-cyan-100'
}

function patientLabel(patient) {
  return `${patient.name || patient.id} · ${patient.id}`
}

function vitalsSyncMessage(sync, fallback) {
  if (!sync) return fallback
  if (!sync.consultationId) return sync.reason ? `${fallback} ${sync.reason}` : fallback
  const parts = [fallback]
  if (sync.synced?.length) parts.push(`${sync.synced.length} reading(s) shared live with consultation ${sync.consultationId}.`)
  if (sync.skipped?.length) parts.push(`${sync.skipped.map((item) => item.parameter).join(', ')} stayed facility-only.`)
  if (!sync.synced?.length && !sync.skipped?.length) parts.push('No consultation readings were sent.')
  return parts.join(' ')
}

function FacilityPhcWorkspace({ facility, sessionProof, consultationId = '', doctorId = '' }) {
  const [data, setData] = useState(EMPTY)
  const [facilities, setFacilities] = useState([])
  const [activeTab, setActiveTab] = useState('queue')
  const [selectedPatientId, setSelectedPatientId] = useState('')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [messageType, setMessageType] = useState('success')
  const [queueReason, setQueueReason] = useState('')
  const [queuePriority, setQueuePriority] = useState('normal')
  const [triageEntryId, setTriageEntryId] = useState('')
  const [triageVitals, setTriageVitals] = useState({})
  const [referralTarget, setReferralTarget] = useState('')
  const [referralReason, setReferralReason] = useState('')
  const [referralSpecialty, setReferralSpecialty] = useState('')
  const [referralUrgency, setReferralUrgency] = useState('routine')
  const [prescriptionId, setPrescriptionId] = useState('')
  const [medicineName, setMedicineName] = useState('')
  const [medicineQuantity, setMedicineQuantity] = useState('')
  const [labName, setLabName] = useState('')
  const [specimenType, setSpecimenType] = useState('')

  const facilityId = String(facility?.id || '')
  const headers = useMemo(() => ({
    'Content-Type': 'application/json',
    'x-session-proof': sessionProof || '',
    'x-actor-type': 'facility',
    'x-actor-id': facilityId,
  }), [facilityId, sessionProof])
  const endpoint = `/api/facilities/${encodeURIComponent(facilityId)}/phc`

  const load = useCallback(async () => {
    if (!facilityId || !sessionProof) return
    setLoading(true)
    try {
      const response = await apiFetch(`${endpoint}/workspace`, { headers })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || 'PHC workspace could not be loaded.')
      setData({ ...EMPTY, ...result })
      setSelectedPatientId((current) => current || result.patients?.[0]?.id || '')
      if (!prescriptionId && result.prescriptions?.length) setPrescriptionId(result.prescriptions[0].id)
    } catch (error) {
      setMessage(error.message || 'PHC workspace could not be loaded.')
      setMessageType('error')
    } finally {
      setLoading(false)
    }
  }, [endpoint, facilityId, headers, sessionProof])

  useEffect(() => {
    void load()
    let cancelled = false
    apiFetch('/api/facilities?type=phc').then((response) => response.json().catch(() => ({}))).then((result) => {
      if (!cancelled) setFacilities((result.facilities || []).filter((item) => item.id !== facilityId && item.is_active !== false))
    }).catch(() => null)
    return () => { cancelled = true }
  }, [load, facilityId])

  const submit = async (path, body, success) => {
    setSaving(true)
    setMessage('')
    try {
      const response = await apiFetch(`${endpoint}${path}`, {
        method: 'POST', headers, body: JSON.stringify(body),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || 'The workflow update failed.')
      setMessage(success)
      setMessageType('success')
      await load()
      return result
    } catch (error) {
      setMessage(error.message || 'The workflow update failed.')
      setMessageType('error')
      return null
    } finally {
      setSaving(false)
    }
  }

  const updateQueue = async (entryId, updates, success) => {
    setSaving(true)
    setMessage('')
    try {
      const response = await apiFetch(`${endpoint}/queue/${encodeURIComponent(entryId)}`, {
        method: 'PATCH', headers, body: JSON.stringify(updates),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || 'Triage update failed.')
      setMessage(vitalsSyncMessage(result.vitalsSync, success))
      setMessageType(result.vitalsSync?.skipped?.length ? 'warning' : 'success')
      setTriageEntryId('')
      setTriageVitals({})
      await load()
    } catch (error) {
      setMessage(error.message || 'Triage update failed.')
      setMessageType('error')
    } finally {
      setSaving(false)
    }
  }

  const updateLab = async (labId, updates) => {
    setSaving(true)
    setMessage('')
    try {
      const response = await apiFetch(`${endpoint}/labs/${encodeURIComponent(labId)}`, {
        method: 'PATCH', headers, body: JSON.stringify(updates),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || 'Lab order update failed.')
      setMessage('Lab workflow updated.')
      setMessageType('success')
      await load()
    } catch (error) {
      setMessage(error.message || 'Lab order update failed.')
      setMessageType('error')
    } finally {
      setSaving(false)
    }
  }

  if (!facilityId) return null

  return (
    <section className="mt-6 rounded-3xl border border-cyan-100 bg-white p-5 shadow-sm sm:p-7">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-xs font-black uppercase tracking-[0.18em] text-cyan-700">Phase 3 · Facility operations</p>
          <h2 className="mt-1 text-xl font-black text-slate-900">PHC workflows</h2>
          <p className="mt-1 max-w-2xl text-sm text-slate-600">Facility-scoped queue, triage, referral, dispensing and lab work linked to the platform patient and consultation records.</p>
        </div>
        <button type="button" onClick={() => void load()} disabled={loading} className="rounded-full bg-slate-100 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-200 disabled:opacity-50">{loading ? 'Refreshing…' : 'Refresh workflows'}</button>
      </div>

      {message && <p role="status" className={`mt-4 rounded-xl px-4 py-3 text-sm ${messageType === 'error' ? 'bg-red-50 text-red-800' : messageType === 'warning' ? 'bg-amber-50 text-amber-900' : 'bg-emerald-50 text-emerald-800'}`}>{message}</p>}

      <div className="mt-5 grid gap-3 sm:grid-cols-4">
        {[
          ['Waiting', data.queue.filter((item) => item.status === 'waiting').length],
          ['Active triage', data.queue.filter((item) => item.status === 'triage').length],
          ['Open referrals', data.referrals.filter((item) => item.status === 'pending').length],
          ['Open lab work', data.labs.filter((item) => !['reviewed', 'cancelled'].includes(item.status)).length],
        ].map(([label, value]) => <div key={label} className="rounded-2xl bg-slate-50 p-4"><p className="text-xs font-bold uppercase tracking-wider text-slate-500">{label}</p><p className="mt-2 text-2xl font-black text-slate-900">{value}</p></div>)}
      </div>

      <div className="mt-5 flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        {WORK_TABS.map(([id, label]) => <button key={id} type="button" onClick={() => setActiveTab(id)} className={`rounded-full px-4 py-2 text-sm font-semibold ${activeTab === id ? 'bg-cyan-700 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}`}>{label}</button>)}
      </div>

      {activeTab === 'queue' && <div className="mt-5 grid gap-6 lg:grid-cols-[0.9fr_1.1fr]">
        <form onSubmit={(event) => { event.preventDefault(); void submit('/queue', { patientId: selectedPatientId, reason: queueReason, priority: queuePriority, consultationId }, 'Patient checked into the facility queue.') }} className="rounded-2xl border border-slate-200 p-4">
          <h3 className="font-bold text-slate-900">Check in for triage</h3>
          <label className="mt-3 block text-xs font-semibold text-slate-600">Facility patient<select className={`${fieldClass()} mt-1`} value={selectedPatientId} onChange={(event) => setSelectedPatientId(event.target.value)} required><option value="">Select patient</option>{data.patients.map((patient) => <option key={patient.id} value={patient.id}>{patientLabel(patient)}</option>)}</select></label>
          <label className="mt-3 block text-xs font-semibold text-slate-600">Reason for visit<input className={`${fieldClass()} mt-1`} value={queueReason} onChange={(event) => setQueueReason(event.target.value)} maxLength={1000} placeholder="Symptoms or visit purpose" /></label>
          <label className="mt-3 block text-xs font-semibold text-slate-600">Priority<select className={`${fieldClass()} mt-1`} value={queuePriority} onChange={(event) => setQueuePriority(event.target.value)}><option value="normal">Normal</option><option value="urgent">Urgent</option><option value="emergency">Emergency</option></select></label>
          <button disabled={saving || !selectedPatientId} className="mt-4 rounded-xl bg-cyan-700 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50">Add to today&apos;s queue</button>
        </form>
        <div className="space-y-3">
          <h3 className="font-bold text-slate-900">Today&apos;s patient queue</h3>
          {!data.queue.length && <p className="rounded-2xl bg-slate-50 p-4 text-sm text-slate-500">No patients have checked in today.</p>}
          {data.queue.map((entry) => {
            const patient = data.patients.find((item) => item.id === entry.patient_id)
            return <article key={entry.id} className="rounded-2xl border border-slate-200 p-4">
              <div className="flex flex-wrap items-start justify-between gap-3"><div><p className="font-bold text-slate-900">{patient?.name || entry.patient_id}</p><p className="mt-1 text-xs text-slate-500">{entry.reason || 'No visit reason'} · {new Date(entry.checked_in_at).toLocaleTimeString()}</p></div><span className="rounded-full bg-cyan-50 px-3 py-1 text-xs font-bold uppercase text-cyan-800">{entry.status}</span></div>
              <p className="mt-2 text-xs text-slate-600">{entry.priority} priority{entry.vitals && Object.keys(entry.vitals).length ? ` · ${Object.keys(entry.vitals).length} triage readings` : ''}</p>
              <div className="mt-3 flex flex-wrap gap-2"><button type="button" onClick={() => { setTriageEntryId(entry.id); setTriageVitals(entry.vitals || {}) }} className="rounded-lg bg-slate-100 px-3 py-2 text-xs font-bold text-slate-700">Record triage</button><select aria-label="Queue status" className="rounded-lg border border-slate-200 px-3 py-2 text-xs" value={entry.status} onChange={(event) => void updateQueue(entry.id, { status: event.target.value }, 'Queue status updated.')}><option value="waiting">Waiting</option><option value="triage">Triage</option><option value="in_consultation">In consultation</option><option value="completed">Completed</option><option value="cancelled">Cancelled</option></select></div>
              {triageEntryId === entry.id && <form onSubmit={(event) => { event.preventDefault(); void updateQueue(entry.id, { status: 'triage', vitals: triageVitals, consultationId }, 'Triage readings saved.') }} className="mt-4 grid gap-2 sm:grid-cols-2">
                {VITAL_FIELDS.map(([key, label, placeholder]) => <label key={key} className="text-xs font-semibold text-slate-600">{label}<input className={`${fieldClass()} mt-1`} value={triageVitals[key] || ''} onChange={(event) => setTriageVitals((current) => ({ ...current, [key]: event.target.value }))} placeholder={placeholder} inputMode={key === 'blood_pressure' || key === 'notes' ? 'text' : 'decimal'} maxLength={key === 'notes' ? 2000 : 32} /></label>)}
                <p className="text-xs text-slate-500 sm:col-span-2">{consultationId ? 'Numeric triage readings are shared live with the open consultation. Blood pressure uses systolic/diastolic format, e.g. 120/80.' : 'Open a consultation with this patient to share triage readings with the doctor in real time.'}</p>
                <button disabled={saving} className="rounded-xl bg-cyan-700 px-4 py-2.5 text-sm font-bold text-white sm:col-span-2">Save facility triage</button>
              </form>}
            </article>
          })}
        </div>
      </div>}

      {activeTab === 'referrals' && <div className="mt-5 grid gap-6 lg:grid-cols-2">
        <form onSubmit={(event) => { event.preventDefault(); void submit('/referrals', { patientId: selectedPatientId, toFacilityId: referralTarget, reason: referralReason, specialty: referralSpecialty, urgency: referralUrgency, consultationId, doctorId }, 'Facility referral created.') }} className="rounded-2xl border border-slate-200 p-4">
          <h3 className="font-bold text-slate-900">Create referral</h3>
          <label className="mt-3 block text-xs font-semibold text-slate-600">Patient<select className={`${fieldClass()} mt-1`} value={selectedPatientId} onChange={(event) => setSelectedPatientId(event.target.value)} required><option value="">Select patient</option>{data.patients.map((patient) => <option key={patient.id} value={patient.id}>{patientLabel(patient)}</option>)}</select></label>
          <label className="mt-3 block text-xs font-semibold text-slate-600">Receiving PHC<select className={`${fieldClass()} mt-1`} value={referralTarget} onChange={(event) => setReferralTarget(event.target.value)} required><option value="">Choose facility</option>{facilities.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.state || 'Nigeria'}</option>)}</select></label>
          <label className="mt-3 block text-xs font-semibold text-slate-600">Specialty<input className={`${fieldClass()} mt-1`} value={referralSpecialty} onChange={(event) => setReferralSpecialty(event.target.value)} placeholder="e.g. Internal medicine" /></label>
          <label className="mt-3 block text-xs font-semibold text-slate-600">Reason<textarea className={`${fieldClass()} mt-1`} value={referralReason} onChange={(event) => setReferralReason(event.target.value)} required rows={3} /></label>
          <label className="mt-3 block text-xs font-semibold text-slate-600">Urgency<select className={`${fieldClass()} mt-1`} value={referralUrgency} onChange={(event) => setReferralUrgency(event.target.value)}><option value="routine">Routine</option><option value="urgent">Urgent</option><option value="emergency">Emergency</option></select></label>
          <button disabled={saving} className="mt-4 rounded-xl bg-cyan-700 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50">Send referral</button>
        </form>
        <div className="space-y-3"><h3 className="font-bold text-slate-900">Facility referrals</h3>{data.referrals.map((item) => <article key={item.id} className="rounded-2xl border border-slate-200 p-4"><p className="font-bold text-slate-900">{item.reason}</p><p className="mt-1 text-xs text-slate-600">{item.patient_id} · {item.urgency} · {item.status}</p><p className="mt-1 text-xs text-slate-500">{item.from_facility_id === facilityId ? 'Outgoing' : 'Incoming'} · {item.code || item.id}</p></article>)}{!data.referrals.length && <p className="rounded-2xl bg-slate-50 p-4 text-sm text-slate-500">No referrals are recorded.</p>}</div>
      </div>}

      {activeTab === 'pharmacy' && <div className="mt-5 grid gap-6 lg:grid-cols-[0.9fr_1.1fr]">
        <form onSubmit={(event) => { event.preventDefault(); const idempotencyKey = globalThis.crypto?.randomUUID?.() || `dispense-${facilityId}-${Date.now()}`; void submit('/pharmacy/dispense', { patientId: selectedPatientId, prescriptionId, medicineName, quantity: medicineQuantity, idempotencyKey }, 'Medication dispense recorded.') }} className="rounded-2xl border border-slate-200 p-4">
          <h3 className="font-bold text-slate-900">Record a dispense</h3>
          <label className="mt-3 block text-xs font-semibold text-slate-600">Patient<select className={`${fieldClass()} mt-1`} value={selectedPatientId} onChange={(event) => setSelectedPatientId(event.target.value)} required><option value="">Select patient</option>{data.patients.map((patient) => <option key={patient.id} value={patient.id}>{patientLabel(patient)}</option>)}</select></label>
          <label className="mt-3 block text-xs font-semibold text-slate-600">Clinician prescription<select className={`${fieldClass()} mt-1`} value={prescriptionId} onChange={(event) => setPrescriptionId(event.target.value)} required><option value="">Choose prescription</option>{data.prescriptions.filter((item) => item.patient_id === selectedPatientId && ['sent', 'active', 'issued'].includes(String(item.status).toLowerCase())).map((item) => <option key={item.id} value={item.id}>{item.id} · {new Date(item.issued_at).toLocaleDateString()}</option>)}</select></label>
          <label className="mt-3 block text-xs font-semibold text-slate-600">Medicine<input className={`${fieldClass()} mt-1`} value={medicineName} onChange={(event) => setMedicineName(event.target.value)} required maxLength={180} /></label>
          <label className="mt-3 block text-xs font-semibold text-slate-600">Quantity<input className={`${fieldClass()} mt-1`} value={medicineQuantity} onChange={(event) => setMedicineQuantity(event.target.value)} required maxLength={80} /></label>
          <button disabled={saving || !selectedPatientId || !prescriptionId} className="mt-4 rounded-xl bg-cyan-700 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50">Save dispense record</button>
        </form>
        <div className="space-y-3"><h3 className="font-bold text-slate-900">Dispense history</h3>{data.pharmacy.map((item) => <article key={item.id} className="rounded-2xl border border-slate-200 p-4"><p className="font-bold text-slate-900">{item.medicine_name} · {item.quantity}</p><p className="mt-1 text-xs text-slate-600">Patient {item.patient_id} · {item.status} · prescription {item.prescription_id || item.medication_order_id}</p></article>)}{!data.pharmacy.length && <p className="rounded-2xl bg-slate-50 p-4 text-sm text-slate-500">No dispense records yet.</p>}</div>
        {selectedPatientId && !data.prescriptions.some((item) => item.patient_id === selectedPatientId && ['sent', 'active', 'issued'].includes(String(item.status).toLowerCase())) && <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900 lg:col-span-2">No active clinician prescription is available for this patient. The pharmacy workflow requires a prescription linked to the same patient.</p>}
      </div>}

      {activeTab === 'labs' && <div className="mt-5 grid gap-6 lg:grid-cols-[0.9fr_1.1fr]">
        <form onSubmit={(event) => { event.preventDefault(); void submit('/labs', { patientId: selectedPatientId, consultationId, doctorId, testName: labName, specimenType }, 'Lab workflow request created.') }} className="rounded-2xl border border-slate-200 p-4">
          <h3 className="font-bold text-slate-900">Request lab work</h3>
          <label className="mt-3 block text-xs font-semibold text-slate-600">Patient<select className={`${fieldClass()} mt-1`} value={selectedPatientId} onChange={(event) => setSelectedPatientId(event.target.value)} required><option value="">Select patient</option>{data.patients.map((patient) => <option key={patient.id} value={patient.id}>{patientLabel(patient)}</option>)}</select></label>
          <label className="mt-3 block text-xs font-semibold text-slate-600">Test<input className={`${fieldClass()} mt-1`} value={labName} onChange={(event) => setLabName(event.target.value)} required maxLength={180} placeholder="Test name" /></label>
          <label className="mt-3 block text-xs font-semibold text-slate-600">Specimen<input className={`${fieldClass()} mt-1`} value={specimenType} onChange={(event) => setSpecimenType(event.target.value)} maxLength={120} placeholder="Blood, urine, swab…" /></label>
          <button disabled={saving || !selectedPatientId} className="mt-4 rounded-xl bg-cyan-700 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50">Create lab workflow</button>
        </form>
        <div className="space-y-3"><h3 className="font-bold text-slate-900">Lab workflow board</h3>{data.labs.map((item) => <article key={item.id} className="rounded-2xl border border-slate-200 p-4"><div className="flex flex-wrap items-center justify-between gap-2"><div><p className="font-bold text-slate-900">{item.test_name}</p><p className="mt-1 text-xs text-slate-600">Patient {item.patient_id} · {item.specimen_type || 'Specimen not recorded'}</p></div><select aria-label={`Status for ${item.test_name}`} className="rounded-lg border border-slate-200 px-3 py-2 text-xs" value={item.status} onChange={(event) => void updateLab(item.id, { status: event.target.value })}><option value="requested">Requested</option><option value="collected">Collected</option><option value="processing">Processing</option><option value="resulted">Resulted</option><option value="reviewed">Reviewed</option><option value="cancelled">Cancelled</option></select></div><div className="mt-3 grid gap-2 sm:grid-cols-[1fr_120px_auto]"><input aria-label="Lab result" className={fieldClass()} placeholder="Result" defaultValue={item.result_value || ''} onBlur={(event) => { if (event.target.value !== (item.result_value || '')) void updateLab(item.id, { resultValue: event.target.value }) }} /><input aria-label="Result unit" className={fieldClass()} placeholder="Unit" defaultValue={item.result_unit || ''} onBlur={(event) => { if (event.target.value !== (item.result_unit || '')) void updateLab(item.id, { resultUnit: event.target.value }) }} /><button type="button" disabled={saving} onClick={() => void updateLab(item.id, { status: 'reviewed' })} className="rounded-xl bg-slate-900 px-3 py-2 text-xs font-bold text-white disabled:opacity-50">Review</button></div></article>)}{!data.labs.length && <p className="rounded-2xl bg-slate-50 p-4 text-sm text-slate-500">No lab workflow orders yet.</p>}</div>
      </div>}
    </section>
  )
}

export default FacilityPhcWorkspace
