import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, ClipboardCheck, FileText, Loader2, RefreshCw, ShieldCheck, Stethoscope } from 'lucide-react'
import { apiFetch } from '../lib/apiFetch'
import HealthPhaseNavigation from '../components/HealthPhaseNavigation'

const consentItems = [
  { type: 'telehealth_consultation', label: 'Telehealth consultation consent', help: 'I agree to receive care through digital consultation where appropriate.' },
  { type: 'medical_data_processing', label: 'Medical data processing', help: 'I agree that my health data can be used to support my care.' },
  { type: 'ai_assistance', label: 'AI assistant support', help: 'I understand AI may summarize or route my request, but it does not replace a licensed clinician.' },
  { type: 'file_sharing', label: 'Secure file sharing', help: 'I allow my uploaded records to be shared with assigned care team members.' },
  { type: 'emergency_contact', label: 'Emergency escalation', help: 'I allow emergency contact or urgent escalation where medically necessary.' },
]

function loadSession() {
  if (typeof window === 'undefined') return { role: '', user: null }
  try {
    const patient = JSON.parse(window.localStorage.getItem('gd_patient_session') || 'null')
    if (patient?.id) return { role: 'patient', user: patient }
  } catch {
    // ignore
  }
  try {
    const doctor = JSON.parse(window.localStorage.getItem('gd_doctor_session') || 'null')
    if (doctor?.id) return { role: 'doctor', user: doctor }
  } catch {
    // ignore
  }
  return { role: '', user: null }
}

function shortDate(value) {
  if (!value) return 'No date'
  try { return new Date(value).toLocaleString() } catch { return String(value) }
}

function PassportTable({ title, rows = [], columns = [], emptyText = 'No records found.' }) {
  const records = Array.isArray(rows) ? rows : []
  return (
    <details className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-3 p-4 [&::-webkit-details-marker]:hidden">
        <span className="font-black text-slate-900">{title}</span>
        <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-bold text-slate-600">{records.length} records · Expand</span>
      </summary>
      {records.length === 0 ? (
        <p className="border-t border-slate-100 p-4 text-sm text-slate-500">{emptyText}</p>
      ) : (
        <div className="overflow-x-auto border-t border-slate-100">
          <table className="min-w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
              <tr>{columns.map((column) => <th key={column.label} className="whitespace-nowrap px-4 py-3">{column.label}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {records.map((record, index) => (
                <tr key={record.id || index} className="align-top">
                  {columns.map((column) => (
                    <td key={column.label} className="max-w-[360px] whitespace-pre-wrap px-4 py-3 text-slate-700">
                      {column.render ? column.render(record) : (record[column.key] ?? '—')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </details>
  )
}

function AdvancedHealthOS({ sessionOverride = null, patientIdOverride = '', consultationIdOverride = '', embedded = false }) {
  const session = useMemo(() => sessionOverride || loadSession(), [sessionOverride])
  const [patientId, setPatientId] = useState(patientIdOverride || (session.role === 'patient' ? session.user.id : ''))
  const [passport, setPassport] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [consents, setConsents] = useState(() => Object.fromEntries(consentItems.map((item) => [item.type, false])))
  const [triage, setTriage] = useState({ symptoms: '', duration: '', severity: 'mild', age: '', pregnancyStatus: '' })
  const [triageResult, setTriageResult] = useState(null)
  const [carePlan, setCarePlan] = useState({ title: '', diagnosis: '', goals: '', instructions: '', redFlags: '', followUpDate: '' })
  const [note, setNote] = useState({ patientId: '', consultationId: '', subjective: '', objective: '', assessment: '', plan: '', diagnosis: '', followUp: '', status: 'draft' })
  const [activeSection, setActiveSection] = useState('overview')
  const [aiReviewNotes, setAiReviewNotes] = useState({})
  const [reviewingAiSummaryId, setReviewingAiSummaryId] = useState('')

  useEffect(() => {
    if (patientIdOverride) {
      setPatientId(patientIdOverride)
      setNote((current) => ({ ...current, patientId: patientIdOverride, consultationId: consultationIdOverride || current.consultationId }))
    }
  }, [patientIdOverride, consultationIdOverride])

  const activePatientId = session.role === 'patient' ? session.user.id : (patientIdOverride || patientId.trim())
  const actorHeaders = {
    'x-actor-type': session.role,
    'x-actor-id': session.user?.id || '',
    'x-session-proof': session.user?.session_proof || '',
  }

  const loadPassport = async () => {
    if (!activePatientId) return
    setLoading(true)
    setError('')
    try {
      if (!session.user?.id || !session.user?.session_proof || !['patient', 'doctor'].includes(session.role)) {
        throw new Error('Sign in as the patient or an authorised doctor before opening Health Passport.')
      }
      const response = await apiFetch(`/api/health/passport?patientId=${encodeURIComponent(activePatientId)}`, {
        headers: {
          'x-actor-type': session.role,
          'x-actor-id': session.user.id,
          'x-session-proof': session.user.session_proof,
        },
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || 'Unable to load health passport')
      setPassport(data)
    } catch (err) {
      setPassport(null)
      setError(err.message || 'Unable to load health passport')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (activePatientId) void loadPassport()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePatientId])

  useEffect(() => {
    const latest = new Map()
    for (const row of passport?.consents || []) {
      if (row?.consent_type && !latest.has(row.consent_type)) latest.set(row.consent_type, Boolean(row.consent_given))
    }
    setConsents(Object.fromEntries(consentItems.map((item) => [item.type, latest.get(item.type) ?? false])))
  }, [passport?.consents])

  const submitConsents = async () => {
    if (!activePatientId) return setError('Enter a patient ID first.')
    setLoading(true)
    setError('')
    setNotice('')
    try {
      const response = await apiFetch('/api/health/consent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...actorHeaders },
        body: JSON.stringify({
          patientId: activePatientId,
          consents: consentItems.map((item) => ({ type: item.type, given: Boolean(consents[item.type]) })),
          source: 'advanced_health_os_page',
        }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || 'Consent could not be saved.')
      setNotice('Consent records saved.')
      await loadPassport()
    } catch (err) {
      setError(err.message || 'Consent could not be saved.')
    } finally {
      setLoading(false)
    }
  }

  const submitTriage = async (event) => {
    event.preventDefault()
    if (!triage.symptoms.trim()) return setError('Enter symptoms first.')
    setLoading(true)
    setError('')
    setTriageResult(null)
    try {
      const response = await apiFetch('/api/health/triage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...actorHeaders },
        body: JSON.stringify({ patientId: activePatientId || undefined, patientName: session.user?.name, ...triage, source: 'advanced_health_os_page' }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || 'Triage failed.')
      setTriageResult(data)
      if (activePatientId) await loadPassport()
    } catch (err) {
      setError(err.message || 'Triage failed.')
    } finally {
      setLoading(false)
    }
  }

  const submitCarePlan = async (event) => {
    event.preventDefault()
    if (!activePatientId || !carePlan.title.trim()) return setError('Patient ID and care plan title are required.')
    setLoading(true)
    setError('')
    setNotice('')
    try {
      const response = await apiFetch('/api/health/care-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...actorHeaders },
        body: JSON.stringify({
          patientId: activePatientId,
          consultationId: consultationIdOverride || undefined,
          ...carePlan,
          tasks: [
            carePlan.followUpDate ? { title: 'Attend follow-up', details: carePlan.instructions, dueAt: carePlan.followUpDate, taskType: 'follow_up' } : null,
            carePlan.redFlags ? { title: 'Watch for danger signs', details: carePlan.redFlags, taskType: 'safety' } : null,
          ].filter(Boolean),
        }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || 'Care plan could not be saved.')
      setCarePlan({ title: '', diagnosis: '', goals: '', instructions: '', redFlags: '', followUpDate: '' })
      setNotice(data.taskWarning
        ? `Care plan saved, but Phase 4 follow-up tasks need attention: ${data.taskWarning}`
        : `Care plan saved. ${Number(data.populationTaskCount || 0)} follow-up task(s) added to Population Health.`)
      await loadPassport()
    } catch (err) {
      setError(err.message || 'Care plan could not be saved.')
    } finally {
      setLoading(false)
    }
  }

  const reviewAiSummary = async (summaryId, decision) => {
    if (session.role !== 'doctor' || !activePatientId) return setError('A linked doctor session is required to review this AI draft.')
    setReviewingAiSummaryId(summaryId)
    setError('')
    setNotice('')
    try {
      const response = await apiFetch('/api/health/ai-records', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...actorHeaders },
        body: JSON.stringify({
          patientId: activePatientId,
          summaryId,
          decision,
          reviewerNote: aiReviewNotes[summaryId] || '',
        }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || 'AI draft review could not be saved.')
      setNotice(decision === 'approved'
        ? 'AI summary approved. It is now visible in the patient Health Passport.'
        : 'AI summary reviewed and withheld from the patient-facing Health Passport.')
      await loadPassport()
    } catch (err) {
      setError(err.message || 'AI draft review could not be saved.')
    } finally {
      setReviewingAiSummaryId('')
    }
  }

  const submitNote = async (event) => {
    event.preventDefault()
    if (session.role !== 'doctor') return setError('Only a doctor session can save structured care notes.')
    if (!note.patientId.trim()) return setError('Enter patient ID for the care note.')
    setLoading(true)
    setError('')
    setNotice('')
    try {
      const response = await apiFetch('/api/health/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...actorHeaders },
        body: JSON.stringify({ ...note, patientId: patientIdOverride || note.patientId || activePatientId, consultationId: consultationIdOverride || note.consultationId }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || 'Care note could not be saved.')
      setNotice('Structured care note saved.')
      setPatientId(note.patientId)
      setNote({ patientId: note.patientId, consultationId: '', subjective: '', objective: '', assessment: '', plan: '', diagnosis: '', followUp: '', status: 'draft' })
    } catch (err) {
      setError(err.message || 'Care note could not be saved.')
    } finally {
      setLoading(false)
    }
  }

  const timeline = passport?.timeline || []
  const carePlans = passport?.carePlans || []
  const medicineOrders = passport?.medicationOrders || []
  const prescriptionRows = passport?.prescriptions || []
  const labRows = passport?.labResults || []
  const visitSummaries = passport?.consultationSummaries || []
  const passportEvents = passport?.passportEvents || []
  const carePlanTasks = passport?.carePlanTasks || []
  const clinicalNotes = passport?.clinicalNotes || []
  const consentRows = passport?.consents || []
  const consentHistoryRows = passport?.consentHistory || []
  const documentRows = passport?.files || []
  const appointmentRows = passport?.appointments || []
  const legacyClinicalNotes = passport?.patientClinicalNotes || []
  const vitalRows = passport?.vitalParameters || []
  const vitalRequestRows = passport?.vitalParameterRequests || []
  const emergencyRows = passport?.emergencyRequests || []

  return (
    <main className="mx-auto max-w-7xl px-6 py-10 sm:px-8">
      <section className={`overflow-hidden rounded-[2rem] bg-slate-950 ${embedded ? 'p-5' : 'p-8'} text-white shadow-2xl shadow-slate-900/20`}>
        <p className="inline-flex items-center rounded-full bg-white/10 px-4 py-2 text-xs font-black uppercase tracking-[0.22em] text-cyan-100">Phase 1 Advanced Health OS</p>
        <h1 className={`${embedded ? 'mt-2 text-2xl' : 'mt-4 text-4xl'} font-black`}>Health Passport</h1>
        <p className="mt-3 max-w-3xl text-sm leading-7 text-slate-300">One longitudinal record shared across patient and authorised care-team views. Consent, triage, visits, medicines, laboratory data, and follow-up are connected to the same patient record.</p>
      </section>

      {error && <p className="mt-6 rounded-2xl bg-red-50 px-4 py-3 text-sm font-bold text-red-700">{error}</p>}
      {notice && <p className="mt-6 rounded-2xl bg-emerald-50 px-4 py-3 text-sm font-bold text-emerald-700">{notice}</p>}

      {!embedded && <HealthPhaseNavigation activePhase={1} sessionRole={session.role} />}
      <nav aria-label="Phase 1 sections" className="mt-5 flex flex-wrap gap-2">
        {[
          { id: 'overview', label: 'Overview', detail: 'Profile, consent and triage' },
          { id: 'records', label: 'Health records', detail: 'Visits, files, medicines and labs' },
          { id: 'care', label: 'Care plans & notes', detail: 'Follow-up and clinician notes' },
        ].map((section) => (
          <button
            key={section.id}
            type="button"
            aria-pressed={activeSection === section.id}
            onClick={() => setActiveSection(section.id)}
            className={`rounded-2xl border px-4 py-3 text-left transition ${activeSection === section.id ? 'border-brand-700 bg-brand-700 text-white shadow-md' : 'border-slate-200 bg-white text-slate-700 hover:border-brand-300 hover:bg-brand-50'}`}
          >
            <span className="block text-sm font-black">{section.label}</span>
            <span className="mt-1 block text-xs opacity-75">{section.detail}</span>
          </button>
        ))}
      </nav>

      {activeSection === 'overview' && (
      <div className="mt-8 grid gap-6 lg:grid-cols-[0.85fr_1.15fr]">
        <aside className="space-y-6">
          {passport?.patient && <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-lg shadow-slate-200/50">
            <h2 className="font-black text-slate-900">Patient profile</h2>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              {[
                ['Name', passport.patient.full_name || passport.patient.name],
                ['Patient ID', passport.patient.id],
                ['Email', passport.patient.email],
                ['Phone', passport.patient.phone],
                ['Gender', passport.patient.gender],
                ['Date of birth', passport.patient.date_of_birth],
                ['Patient code', passport.patient.patient_code || passport.patientCode],
                ['Country', passport.patient.country],
              ].filter((item) => item[1]).map(([label, value]) => <div key={label} className="rounded-xl bg-slate-50 p-3"><p className="text-[11px] font-bold uppercase text-slate-500">{label}</p><p className="mt-1 break-words text-sm font-semibold text-slate-800">{String(value)}</p></div>)}
            </div>
          </div>}
          <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-lg shadow-slate-200/50">
            <div className="flex items-center justify-between gap-3"><div><h2 className="font-black text-slate-900">Current session</h2><p className="mt-1 text-sm text-slate-500">{session.role ? `${session.role}: ${session.user?.name || session.user?.email || session.user?.id}` : 'No patient or doctor session found.'}</p></div><button type="button" onClick={loadPassport} disabled={!activePatientId || loading} className="rounded-full bg-slate-100 p-3 text-slate-700 hover:bg-slate-200 disabled:opacity-40"><RefreshCw className="h-4 w-4" /></button></div>
            {session.role !== 'patient' && !patientIdOverride && <label className="mt-4 block text-sm font-bold text-slate-700">Patient ID<input value={patientId} onChange={(event) => setPatientId(event.target.value)} className="mt-2 w-full rounded-2xl border border-slate-200 px-4 py-3 outline-none focus:border-brand-400" placeholder="patient id" /></label>}
          </div>

          {session.role === 'patient' && <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-lg shadow-slate-200/50">
            <div className="flex items-start gap-3"><ShieldCheck className="h-5 w-5 text-brand-700" /><div><h2 className="font-black text-slate-900">Consent center</h2><p className="text-sm text-slate-500">Consent is opt-in. Your latest saved choices are shown here; unticked options remain declined.</p></div></div>
            <div className="mt-4 space-y-3">{consentItems.map((item) => <label key={item.type} className="flex gap-3 rounded-2xl bg-slate-50 p-3 text-sm"><input type="checkbox" checked={Boolean(consents[item.type])} onChange={(event) => setConsents((current) => ({ ...current, [item.type]: event.target.checked }))} className="mt-1" /><span><span className="font-bold text-slate-900">{item.label}</span><span className="mt-1 block text-xs leading-5 text-slate-500">{item.help}</span></span></label>)}</div>
            <button type="button" onClick={submitConsents} disabled={!activePatientId || loading} className="mt-4 w-full rounded-2xl bg-brand-700 px-4 py-3 text-sm font-bold text-white hover:bg-brand-600 disabled:bg-slate-300">Save consent</button>
          </div>}

          <form onSubmit={submitTriage} className="rounded-3xl border border-slate-200 bg-white p-5 shadow-lg shadow-slate-200/50">
            <div className="flex items-start gap-3"><AlertTriangle className="h-5 w-5 text-red-600" /><div><h2 className="font-black text-slate-900">Emergency red-flag triage</h2><p className="text-sm text-slate-500">Detect urgent symptoms and route safely.</p></div></div>
            <textarea value={triage.symptoms} onChange={(event) => setTriage((current) => ({ ...current, symptoms: event.target.value }))} rows={4} className="mt-4 w-full rounded-2xl border border-slate-200 px-4 py-3 text-sm outline-none focus:border-red-400 resize-y" placeholder="Describe symptoms, e.g. chest pain, breathing difficulty..." />
            <div className="mt-3 grid gap-3 sm:grid-cols-2"><input value={triage.duration} onChange={(event) => setTriage((current) => ({ ...current, duration: event.target.value }))} className="rounded-2xl border border-slate-200 px-4 py-3 text-sm outline-none" placeholder="Duration" /><select value={triage.severity} onChange={(event) => setTriage((current) => ({ ...current, severity: event.target.value }))} className="rounded-2xl border border-slate-200 px-4 py-3 text-sm outline-none"><option>mild</option><option>moderate</option><option>severe</option></select><input value={triage.age} onChange={(event) => setTriage((current) => ({ ...current, age: event.target.value }))} className="rounded-2xl border border-slate-200 px-4 py-3 text-sm outline-none" placeholder="Age" /><input value={triage.pregnancyStatus} onChange={(event) => setTriage((current) => ({ ...current, pregnancyStatus: event.target.value }))} className="rounded-2xl border border-slate-200 px-4 py-3 text-sm outline-none" placeholder="Pregnancy status if relevant" /></div>
            <button type="submit" disabled={loading} className="mt-4 w-full rounded-2xl bg-red-600 px-4 py-3 text-sm font-bold text-white hover:bg-red-700 disabled:bg-slate-300">Check red flags</button>
            {triageResult && <div className={`mt-4 rounded-2xl p-4 text-sm ${triageResult.emergencyRecommended ? 'bg-red-50 text-red-800' : 'bg-emerald-50 text-emerald-800'}`}><p className="font-black">{triageResult.emergencyRecommended ? 'Emergency warning' : 'No red flag detected'}</p><p className="mt-2 leading-6">{triageResult.recommendedAction}</p>{(triageResult.redFlags || []).length > 0 && <ul className="mt-2 list-disc pl-5">{triageResult.redFlags.map((flag) => <li key={flag.key}>{flag.label}</li>)}</ul>}</div>}
          </form>
        </aside>

        <section className="space-y-6">
          <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-lg shadow-slate-200/50">
            <div className="flex flex-wrap items-center justify-between gap-3"><div className="flex items-center gap-3"><FileText className="h-5 w-5 text-brand-700" /><div><h2 className="font-black text-slate-900">Health Passport timeline</h2><p className="text-sm text-slate-500">Longitudinal patient memory from visits, files, prescriptions, labs, triage, and care plans.</p></div></div>{loading && <Loader2 className="h-5 w-5 animate-spin text-brand-700" />}</div>
            {passport?.warnings?.length > 0 && <p className="mt-4 rounded-2xl bg-amber-50 p-3 text-xs font-semibold text-amber-700">Some tables are missing or not migrated yet: {passport.warnings.join(' | ')}</p>}
            <div className="mt-5 space-y-3">{timeline.length === 0 && <p className="rounded-2xl bg-slate-50 p-4 text-sm text-slate-500">No passport events yet. Add consent, triage, a care plan, or complete a consultation.</p>}{timeline.map((event) => <div key={`${event.type}-${event.id}`} className="rounded-2xl border border-slate-200 bg-slate-50 p-4"><p className="text-xs font-black uppercase tracking-[0.14em] text-brand-700">{event.type}</p><p className="mt-1 font-bold text-slate-900">{event.title}</p><p className="mt-1 text-sm leading-6 text-slate-600">{event.summary || 'No summary.'}</p><p className="mt-2 text-xs text-slate-400">{shortDate(event.at)}</p></div>)}</div>
          </div>
        </section>
      </div>
      )}

      {activeSection === 'records' && (
        <section className="mt-8 space-y-5">
            <div>
              <h2 className="text-2xl font-black text-slate-900">Health Passport record tables</h2>
              <p className="mt-1 text-sm leading-6 text-slate-500">Structured records behind the timeline. Each table can scroll horizontally on smaller screens.</p>
            </div>
            <PassportTable title="Health Passport events" rows={passportEvents} columns={[
              { label: 'Date', render: (row) => shortDate(row.event_at || row.created_at) },
              { label: 'Event', key: 'event_type' },
              { label: 'Title', key: 'title' },
              { label: 'Summary', key: 'summary' },
              { label: 'Source', render: (row) => [row.source_table, row.source_id].filter(Boolean).join(' · ') || '—' },
            ]} emptyText="No Passport events found." />
            <PassportTable title="Care-plan tasks" rows={carePlanTasks} columns={[
              { label: 'Task', render: (row) => row.title || row.task_type || 'Care task' },
              { label: 'Details', key: 'details' },
              { label: 'Due', render: (row) => shortDate(row.due_at) },
              { label: 'Completed', render: (row) => row.completed ? 'Yes' : 'No' },
              { label: 'Status', key: 'status' },
            ]} emptyText="No care-plan tasks found." />
            <PassportTable title="Medication orders" rows={medicineOrders} columns={[
              { label: 'Created', render: (row) => shortDate(row.created_at) },
              { label: 'Diagnosis', key: 'diagnosis' },
              { label: 'Items', render: (row) => (row.items || []).map((item) => [item.medicine_name, item.dose, item.route, item.frequency, item.duration].filter(Boolean).join(' · ')).join('\n') || 'Order items not returned' },
              { label: 'Status', key: 'status' },
            ]} emptyText="No structured medication orders have been recorded." />
            <PassportTable title="Legacy prescriptions" rows={prescriptionRows} columns={[
              { label: 'Issued', render: (row) => shortDate(row.issued_at || row.created_at) },
              { label: 'Doctor', key: 'doctor_name' },
              { label: 'Medication', render: (row) => row.medications || row.prescription_text || '—' },
              { label: 'Notes', key: 'notes' },
              { label: 'Status', key: 'status' },
            ]} emptyText="No legacy prescriptions found." />
            <PassportTable title="Lab results" rows={labRows} columns={[
              { label: 'Date', render: (row) => shortDate(row.created_at) },
              { label: 'Test', key: 'test_name' },
              { label: 'Result', render: (row) => row.result_text || row.result_value || '—' },
              { label: 'Unit / reference', render: (row) => [row.unit, row.reference_range].filter(Boolean).join(' · ') || '—' },
              { label: 'Flags', render: (row) => row.critical_flag ? 'CRITICAL' : row.abnormal_flag ? 'ABNORMAL' : '—' },
            ]} emptyText="No lab results found." />
            <PassportTable title="Appointments" rows={appointmentRows} columns={[
              { label: 'Scheduled', render: (row) => shortDate(row.scheduled_date || row.created_at) },
              { label: 'Doctor', render: (row) => row.doctor_name || row.doctor_id || '—' },
              { label: 'Specialty', key: 'doctor_specialty' },
              { label: 'Type', key: 'consultation_type' },
              { label: 'Duration', render: (row) => row.duration_minutes ? `${row.duration_minutes} min` : '—' },
              { label: 'Status', key: 'status' },
            ]} emptyText="No appointments found." />
            <PassportTable title="Vital measurements" rows={vitalRows} columns={[
              { label: 'Measured', render: (row) => shortDate(row.measured_at || row.created_at) },
              { label: 'Parameter', key: 'parameter_name' },
              { label: 'Value', key: 'parameter_value' },
              { label: 'Unit', key: 'unit' },
              { label: 'Source', key: 'source' },
            ]} emptyText="No vital measurements recorded." />
            <PassportTable title="Requested vital measurements" rows={vitalRequestRows} columns={[
              { label: 'Requested', render: (row) => shortDate(row.requested_at || row.created_at) },
              { label: 'Parameter', key: 'parameter_name' },
              { label: 'Instructions', key: 'instructions' },
              { label: 'Status', key: 'status' },
              { label: 'Completed', render: (row) => shortDate(row.completed_at) },
            ]} emptyText="No vital measurements have been requested." />
            <PassportTable title="Legacy clinical notes" rows={legacyClinicalNotes} columns={[
              { label: 'Date', render: (row) => shortDate(row.created_at) },
              { label: 'Diagnosis', key: 'diagnosis' },
              { label: 'Plan', key: 'plan' },
              { label: 'Follow-up', key: 'follow_up' },
              { label: 'Visibility', key: 'visibility' },
            ]} emptyText="No legacy clinical notes found." />
            <PassportTable title="Emergency requests" rows={emergencyRows} columns={[
              { label: 'Date', render: (row) => shortDate(row.created_at) },
              { label: 'Reason', key: 'reason' },
              { label: 'Status', key: 'status' },
            ]} emptyText="No emergency requests found." />
            <PassportTable title="Consultation and visit records" rows={passport?.consultations || []} columns={[
              { label: 'Date', render: (row) => shortDate(row.scheduled_date || row.created_at) },
              { label: 'Visit type', render: (row) => row.consultation_type || row.channel || 'Consultation' },
              { label: 'Doctor', render: (row) => row.doctor_name || row.doctor_id || '—' },
              { label: 'Status', key: 'status' },
              { label: 'Notes', render: (row) => row.notes || row.chief_complaint || '—' },
            ]} emptyText="No consultation records found." />
            <PassportTable title="Laboratory requests" rows={passport?.labOrders || []} columns={[
              { label: 'Date', render: (row) => shortDate(row.created_at) },
              { label: 'Test', render: (row) => row.test_name || (Array.isArray(row.tests) ? row.tests.map((item) => item.name || item.test_name || String(item)).join(', ') : '—') },
              { label: 'Specimen', key: 'specimen_type' },
              { label: 'Facility', key: 'facility_id' },
              { label: 'Priority', key: 'priority' },
              { label: 'Status', key: 'status' },
            ]} emptyText="No laboratory requests found." />
            <PassportTable title="Consultation summaries" rows={visitSummaries} columns={[
              { label: 'Date', render: (row) => shortDate(row.finalized_at || row.created_at) },
              { label: 'Diagnosis', key: 'diagnosis' },
              { label: 'Patient summary', key: 'patient_friendly_summary' },
              { label: 'Follow-up', key: 'follow_up_plan' },
              { label: 'Status', key: 'status' },
            ]} emptyText="No consultation summaries found." />
            <PassportTable title="Clinical SOAP notes" rows={clinicalNotes} columns={[
              { label: 'Date', render: (row) => shortDate(row.created_at) },
              { label: 'Diagnosis', key: 'diagnosis' },
              { label: 'Subjective', key: 'subjective' },
              { label: 'Objective', key: 'objective' },
              { label: 'Assessment', key: 'assessment' },
              { label: 'Plan / follow-up', render: (row) => [row.plan, row.follow_up].filter(Boolean).join('\n\n') || '—' },
            ]} emptyText="No clinical notes found." />
            <PassportTable title="Consent records" rows={consentRows} columns={[
              { label: 'Date', render: (row) => shortDate(row.created_at) },
              { label: 'Consent type', key: 'consent_type' },
              { label: 'Given', render: (row) => row.consent_given ? 'Yes' : 'No' },
              { label: 'Version', key: 'consent_version' },
              { label: 'Source', key: 'source' },
            ]} emptyText="No consent records found." />
            <PassportTable title="Consent history" rows={consentHistoryRows} columns={[
              { label: 'Date', render: (row) => shortDate(row.created_at) },
              { label: 'Consent type', key: 'consent_type' },
              { label: 'Status', key: 'consent_status' },
              { label: 'Version', key: 'version' },
              { label: 'Notes', key: 'notes' },
            ]} emptyText="No consent history events found." />
            <PassportTable title="Patient documents and health records" rows={documentRows} columns={[
              { label: 'Date', render: (row) => shortDate(row.created_at || row.uploaded_at) },
              { label: 'Document', render: (row) => row.file_name || row.name || row.record_type || 'Document' },
              { label: 'Type', render: (row) => row.file_type || row.mime_type || row.record_type || '—' },
              { label: 'Notes / result', render: (row) => row.notes || row.test_result || '—' },
            ]} emptyText="No patient files or health records found." />
            <PassportTable title="Emergency triage events" rows={passport?.triageEvents || []} columns={[
              { label: 'Date', render: (row) => shortDate(row.created_at) },
              { label: 'Symptoms', key: 'symptoms' },
              { label: 'Red flags', render: (row) => Array.isArray(row.red_flags) ? row.red_flags.map((flag) => flag.label || flag.key).join(', ') : '—' },
              { label: 'Recommended action', key: 'recommended_action' },
            ]} emptyText="No triage events found." />
            <PassportTable title="Facility activity" rows={[
              ...(passport?.queueEntries || []).map((row) => ({ ...row, _kind: 'Queue' })),
              ...(passport?.referrals || []).map((row) => ({ ...row, _kind: 'Referral' })),
              ...(passport?.pharmacyRecords || []).map((row) => ({ ...row, _kind: 'Pharmacy' })),
            ].sort((a, b) => new Date(b.created_at || b.dispensed_at || 0) - new Date(a.created_at || a.dispensed_at || 0))} columns={[
              { label: 'Type', key: '_kind' },
              { label: 'Date', render: (row) => shortDate(row.created_at || row.dispensed_at) },
              { label: 'Details', render: (row) => row.reason || row.medicine_name || row.specialty || row.queue_type || '—' },
              { label: 'Status', key: 'status' },
              { label: 'Urgency', key: 'urgency' },
            ]} emptyText="No PHC queue, referral, or pharmacy activity found." />
        </section>
      )}

      {activeSection === 'care' && (
        <section className="mt-8 space-y-6">
          <div className="grid gap-6 lg:grid-cols-2">
            {session.role === 'doctor' && <form onSubmit={submitCarePlan} className="rounded-3xl border border-slate-200 bg-white p-5 shadow-lg shadow-slate-200/50"><div className="flex items-start gap-3"><ClipboardCheck className="h-5 w-5 text-emerald-700" /><div><h2 className="font-black text-slate-900">Care plan builder</h2><p className="text-sm text-slate-500">Create follow-up instructions after a consultation.</p></div></div><input value={carePlan.title} onChange={(event) => setCarePlan((current) => ({ ...current, title: event.target.value }))} className="mt-4 w-full rounded-2xl border border-slate-200 px-4 py-3 text-sm outline-none" placeholder="Plan title" /><input value={carePlan.diagnosis} onChange={(event) => setCarePlan((current) => ({ ...current, diagnosis: event.target.value }))} className="mt-3 w-full rounded-2xl border border-slate-200 px-4 py-3 text-sm outline-none" placeholder="Diagnosis / issue" /><textarea value={carePlan.goals} onChange={(event) => setCarePlan((current) => ({ ...current, goals: event.target.value }))} rows={2} className="mt-3 w-full rounded-2xl border border-slate-200 px-4 py-3 text-sm outline-none resize-y" placeholder="Goals" /><textarea value={carePlan.instructions} onChange={(event) => setCarePlan((current) => ({ ...current, instructions: event.target.value }))} rows={3} className="mt-3 w-full rounded-2xl border border-slate-200 px-4 py-3 text-sm outline-none resize-y" placeholder="Instructions" /><textarea value={carePlan.redFlags} onChange={(event) => setCarePlan((current) => ({ ...current, redFlags: event.target.value }))} rows={2} className="mt-3 w-full rounded-2xl border border-slate-200 px-4 py-3 text-sm outline-none resize-y" placeholder="Danger signs" /><input type="datetime-local" value={carePlan.followUpDate} onChange={(event) => setCarePlan((current) => ({ ...current, followUpDate: event.target.value }))} className="mt-3 w-full rounded-2xl border border-slate-200 px-4 py-3 text-sm outline-none" /><button type="submit" disabled={!activePatientId || loading} className="mt-4 w-full rounded-2xl bg-emerald-700 px-4 py-3 text-sm font-bold text-white hover:bg-emerald-600 disabled:bg-slate-300">Save care plan</button></form>}
            <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-lg shadow-slate-200/50"><h2 className="font-black text-slate-900">Active care plans</h2><div className="mt-4 space-y-3">{carePlans.length === 0 && <p className="rounded-2xl bg-slate-50 p-4 text-sm text-slate-500">No care plans yet.</p>}{carePlans.map((plan) => <div key={plan.id} className="rounded-2xl bg-slate-50 p-4"><p className="font-bold text-slate-900">{plan.title || plan.plan_title || 'Care plan'}</p><p className="mt-1 text-sm text-slate-600">{plan.diagnosis || 'No diagnosis listed'}</p><p className="mt-2 text-xs font-bold uppercase text-slate-400">{plan.status}</p></div>)}</div></div>
          </div>

          {session.role === 'doctor' && (
            <section className="rounded-3xl border border-amber-200 bg-white p-5 shadow-lg shadow-slate-200/50">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-black text-slate-900">Phase 5 · AI draft review</h2>
                  <p className="mt-1 text-sm leading-6 text-slate-500">AI-generated summaries stay private until a doctor reviews them. Approval publishes the summary to the patient Health Passport; rejection or revision keeps it hidden.</p>
                </div>
                <span className="rounded-full bg-amber-50 px-3 py-2 text-xs font-bold text-amber-800">{(passport?.staffSummaries || []).filter((row) => row.status === 'pending_human_review').length} awaiting review</span>
              </div>
              <div className="mt-4 space-y-3">
                {(passport?.staffSummaries || []).length === 0 && <p className="rounded-2xl bg-slate-50 p-4 text-sm text-slate-500">No saved AI clinical drafts are associated with this patient.</p>}
                {(passport?.staffSummaries || []).map((row) => (
                  <article key={row.id} className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-bold text-slate-900">{row.summary_type || 'Clinical advisory'}</p>
                      <span className="rounded-full bg-white px-3 py-1 text-xs font-bold text-slate-600">{String(row.status || 'pending').replace(/_/g, ' ')}</span>
                    </div>
                    <p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-slate-700">{row.summary_text || 'No summary text.'}</p>
                    <p className="mt-2 text-xs text-slate-500">Created: {shortDate(row.created_at)} · AI source summary; verify against the full clinical record.</p>
                    {row.reviewer_note && <p className="mt-2 rounded-xl bg-white p-3 text-xs leading-5 text-slate-600">Review note: {row.reviewer_note}</p>}
                    {row.status === 'pending_human_review' && (
                      <div className="mt-3">
                        <textarea
                          value={aiReviewNotes[row.id] || ''}
                          onChange={(event) => setAiReviewNotes((current) => ({ ...current, [row.id]: event.target.value }))}
                          rows={2}
                          placeholder="Clinical review note (optional)"
                          className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-brand-400"
                        />
                        <div className="mt-2 flex flex-wrap gap-2">
                          <button type="button" onClick={() => void reviewAiSummary(row.id, 'approved')} disabled={Boolean(reviewingAiSummaryId)} className="rounded-xl bg-emerald-700 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-600 disabled:opacity-40">{reviewingAiSummaryId === row.id ? 'Saving…' : 'Approve for patient'}</button>
                          <button type="button" onClick={() => void reviewAiSummary(row.id, 'rejected')} disabled={Boolean(reviewingAiSummaryId)} className="rounded-xl border border-red-200 bg-white px-4 py-2 text-xs font-bold text-red-700 hover:bg-red-50 disabled:opacity-40">Reject / keep private</button>
                          <button type="button" onClick={() => void reviewAiSummary(row.id, 'needs_revision')} disabled={Boolean(reviewingAiSummaryId)} className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-40">Needs revision</button>
                        </div>
                      </div>
                    )}
                  </article>
                ))}
              </div>
            </section>
          )}

          {session.role === 'doctor' && <form onSubmit={submitNote} className="rounded-3xl border border-slate-200 bg-white p-5 shadow-lg shadow-slate-200/50"><div className="flex items-start gap-3"><ClipboardCheck className="h-5 w-5 text-violet-700" /><div><h2 className="font-black text-slate-900">Structured care note</h2><p className="text-sm text-slate-500">SOAP foundation for doctor documentation. Final status is a workflow state, not a digital signature.</p></div></div><div className="mt-4 grid gap-3 sm:grid-cols-3">{!patientIdOverride && <input value={note.patientId} onChange={(event) => setNote((current) => ({ ...current, patientId: event.target.value }))} className="rounded-2xl border border-slate-200 px-4 py-3 text-sm outline-none" placeholder="Patient ID" />}{!consultationIdOverride && <input value={note.consultationId} onChange={(event) => setNote((current) => ({ ...current, consultationId: event.target.value }))} className="rounded-2xl border border-slate-200 px-4 py-3 text-sm outline-none" placeholder="Consultation ID" />}<select value={note.status} onChange={(event) => setNote((current) => ({ ...current, status: event.target.value }))} className="rounded-2xl border border-slate-200 px-4 py-3 text-sm outline-none"><option>draft</option><option>final</option></select></div><div className="mt-3 grid gap-3 sm:grid-cols-2"><textarea value={note.subjective} onChange={(event) => setNote((current) => ({ ...current, subjective: event.target.value }))} rows={3} className="rounded-2xl border border-slate-200 px-4 py-3 text-sm outline-none resize-y" placeholder="Subjective" /><textarea value={note.objective} onChange={(event) => setNote((current) => ({ ...current, objective: event.target.value }))} rows={3} className="rounded-2xl border border-slate-200 px-4 py-3 text-sm outline-none resize-y" placeholder="Objective" /><textarea value={note.assessment} onChange={(event) => setNote((current) => ({ ...current, assessment: event.target.value }))} rows={3} className="rounded-2xl border border-slate-200 px-4 py-3 text-sm outline-none resize-y" placeholder="Assessment" /><textarea value={note.plan} onChange={(event) => setNote((current) => ({ ...current, plan: event.target.value }))} rows={3} className="rounded-2xl border border-slate-200 px-4 py-3 text-sm outline-none resize-y" placeholder="Plan" /></div><div className="mt-3 grid gap-3 sm:grid-cols-2"><input value={note.diagnosis} onChange={(event) => setNote((current) => ({ ...current, diagnosis: event.target.value }))} className="rounded-2xl border border-slate-200 px-4 py-3 text-sm outline-none" placeholder="Diagnosis" /><input value={note.followUp} onChange={(event) => setNote((current) => ({ ...current, followUp: event.target.value }))} className="rounded-2xl border border-slate-200 px-4 py-3 text-sm outline-none" placeholder="Follow-up" /></div><button type="submit" disabled={loading} className="mt-4 rounded-2xl bg-violet-700 px-5 py-3 text-sm font-bold text-white hover:bg-violet-600 disabled:bg-slate-300">Save care note</button></form>}
        </section>
      )}

      <section className="mt-8 rounded-3xl border border-slate-200 bg-white p-5 shadow-lg shadow-slate-200/50"><div className="flex items-start gap-3"><Stethoscope className="h-5 w-5 text-brand-700" /><div><h2 className="font-black text-slate-900">Safety rule</h2><p className="mt-1 text-sm leading-6 text-slate-600">This Health OS assists routing, memory, consent, and documentation. It does not replace a licensed clinician, and emergency symptoms should be handled through local emergency services immediately.</p></div></div></section>
    </main>
  )
}

export default AdvancedHealthOS
