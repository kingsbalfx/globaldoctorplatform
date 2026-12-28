import { useEffect, useMemo, useState } from 'react'
import { apiFetch } from '../lib/apiFetch'
import HealthPhaseNavigation from '../components/HealthPhaseNavigation'

function loadSession() {
  if (typeof window === 'undefined') return { role: '', user: null }
  try {
    const doctor = JSON.parse(window.localStorage.getItem('gd_doctor_session') || 'null')
    if (doctor?.id) return { role: 'doctor', user: doctor }
  } catch { /* ignore */ }
  try {
    const patient = JSON.parse(window.localStorage.getItem('gd_patient_session') || 'null')
    if (patient?.id) return { role: 'patient', user: patient }
  } catch { /* ignore */ }
  return { role: '', user: null }
}

function splitLines(value) {
  return String(value || '').split('\n').map((item) => item.trim()).filter(Boolean)
}

function shortDate(value) {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString()
}

const fieldClass = 'mt-3 w-full rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm leading-6 outline-none focus:border-brand-400'
const areaClass = `${fieldClass} min-h-[104px] resize-y`

function ClinicalSafetyOS({ sessionOverride = null, patientIdOverride = '', consultationIdOverride = '', embedded = false }) {
  const session = useMemo(() => sessionOverride || loadSession(), [sessionOverride])
  const [patientId, setPatientId] = useState(patientIdOverride || (session.role === 'patient' ? session.user.id : ''))
  const [loading, setLoading] = useState(false)
  const [recordsLoading, setRecordsLoading] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [output, setOutput] = useState(null)
  const [records, setRecords] = useState({ medicationOrders: [], labResults: [], summaries: [] })
  const [medicine, setMedicine] = useState({ name: '', productConceptId: '', dose: '', frequency: '', route: '', duration: '', quantity: '', instructions: '', allergies: '', allergyStatus: 'unknown', medicationReconciliationStatus: 'unknown', current: '', diagnosis: '', ageYears: '', weightKg: '', egfr: '', bodySurfaceAreaM2: '', pregnancyStatus: 'unknown', lactationStatus: 'unknown', conditions: '', status: 'draft' })
  const [drugSearchResults, setDrugSearchResults] = useState([])
  const [drugSearchLoading, setDrugSearchLoading] = useState(false)
  const [currentDrugQuery, setCurrentDrugQuery] = useState('')
  const [currentDrugResults, setCurrentDrugResults] = useState([])
  const [currentDrugSearchLoading, setCurrentDrugSearchLoading] = useState(false)
  const [currentMedicineSelections, setCurrentMedicineSelections] = useState([])
  const [lab, setLab] = useState({ testName: '', resultText: '', resultValue: '', unit: '', referenceRange: '', abnormalFlag: false, criticalFlag: false })
  const [summary, setSummary] = useState({ diagnosis: '', reasonForVisit: '', clinicalFindings: '', treatmentGiven: '', medicationSummary: '', labSummary: '', followUpPlan: '', redFlags: '', status: 'draft' })
  const [labAckNotes, setLabAckNotes] = useState({})
  const [activeSection, setActiveSection] = useState(session.role === 'patient' ? 'records' : 'medication')

  useEffect(() => {
    if (patientIdOverride) setPatientId(patientIdOverride)
  }, [patientIdOverride])

  const activePatientId = session.role === 'patient' ? session.user?.id || '' : (patientIdOverride || patientId.trim())
  const activeDoctorId = session.role === 'doctor' ? session.user?.id || '' : ''
  const actorHeaders = {
    'x-actor-type': session.role,
    'x-actor-id': session.user?.id || '',
    'x-session-proof': session.user?.session_proof || '',
  }

  async function refreshRecords() {
    if (!activePatientId) {
      setRecords({ medicationOrders: [], labResults: [], summaries: [] })
      return
    }
    setRecordsLoading(true)
    try {
      const query = `patientId=${encodeURIComponent(activePatientId)}`
      const results = await Promise.all([
        apiFetch(`/api/clinical/medication-orders?${query}`, { headers: actorHeaders }),
        apiFetch(`/api/clinical/medication-orders?module=lab_results&${query}`, { headers: actorHeaders }),
        apiFetch(`/api/clinical/medication-orders?module=summaries&${query}`, { headers: actorHeaders }),
      ])
      const payloads = await Promise.all(results.map((response) => response.json().catch(() => ({}))))
      const failed = results.findIndex((response) => !response.ok)
      if (failed >= 0) throw new Error(payloads[failed].error || 'Clinical records could not be loaded. Run the clinical safety database migration.')
      setRecords({
        medicationOrders: payloads[0].medicationOrders || [],
        labResults: payloads[1].labResults || [],
        summaries: payloads[2].summaries || [],
      })
    } catch (err) {
      setError(err.message || 'Clinical records could not be loaded.')
    } finally {
      setRecordsLoading(false)
    }
  }

  useEffect(() => {
    void refreshRecords()
    // Refresh when the patient identifier changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePatientId])

  async function runAction(label, body) {
    setLoading(true)
    setError('')
    setMessage('')
    setOutput(null)
    try {
      const response = await apiFetch('/api/clinical/medication-orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...actorHeaders },
        body: JSON.stringify(body),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        const migration = data.migrationRequired ? ` ${data.migrationRequired}` : ''
        throw new Error((data.error || `${label} could not be saved.`) + migration)
      }
      setMessage(`${label} saved successfully.`)
      setOutput(data)
      await refreshRecords()
    } catch (err) {
      setError(err.message || `${label} could not be saved.`)
    } finally {
      setLoading(false)
    }
  }

  async function searchDrugProducts(query, setResults, setSearchLoading) {
    const searchTerm = String(query || '').trim()
    if (searchTerm.length < 2) return setError('Enter at least two characters to search the licensed medicine directory.')
    setSearchLoading(true)
    setError('')
    try {
      const response = await apiFetch('/api/clinical/medication-safety?q=' + encodeURIComponent(searchTerm), { headers: actorHeaders })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || 'The licensed medicine directory is unavailable.')
      setResults(data.products || [])
    } catch (err) {
      setError(err.message || 'The licensed medicine directory is unavailable.')
    } finally {
      setSearchLoading(false)
    }
  }

  function saveMedicine(event) {
    event.preventDefault()
    const allergyEntries = splitLines(medicine.allergies)
    if (!activePatientId || !activeDoctorId || !medicine.name.trim() || !medicine.productConceptId) {
      return setError('Select the proposed medicine from the licensed DrugBank directory before saving.')
    }
    if (!['known', 'none_known'].includes(medicine.allergyStatus)) {
      return setError('Reconcile allergy history and select either known allergies or no known allergies.')
    }
    if (medicine.allergyStatus === 'known' && allergyEntries.length === 0) {
      return setError('Enter the known allergies before screening.')
    }
    if (medicine.allergyStatus === 'none_known' && allergyEntries.length > 0) {
      return setError('Clear the allergy list or change the allergy status to known allergies.')
    }
    if (!['reconciled', 'none_current'].includes(medicine.medicationReconciliationStatus)) {
      return setError('Reconcile the current medicine list before interaction screening.')
    }
    if (medicine.medicationReconciliationStatus === 'reconciled' && currentMedicineSelections.length === 0) {
      return setError('Add every current medicine, or confirm that there are no current medicines.')
    }
    if (medicine.medicationReconciliationStatus === 'none_current' && currentMedicineSelections.length > 0) {
      return setError('Remove current medicines or change the reconciliation status.')
    }
    return runAction('Medication order', {
      patientId: activePatientId,
      consultationId: consultationIdOverride || undefined,
      doctorId: activeDoctorId,
      diagnosis: medicine.diagnosis,
      patientAge: medicine.ageYears,
      pregnancyStatus: medicine.pregnancyStatus,
      allergyStatus: medicine.allergyStatus,
      allergies: allergyEntries,
      medicationReconciliationStatus: medicine.medicationReconciliationStatus,
      currentMedications: currentMedicineSelections.map((item) => item.name),
      currentMedicationProductConceptIds: currentMedicineSelections.map((item) => item.productConceptId),
      screeningContext: {
        ageYears: medicine.ageYears.trim() ? Number(medicine.ageYears) : null,
        weightKg: medicine.weightKg.trim() ? Number(medicine.weightKg) : null,
        egfr: medicine.egfr.trim() ? Number(medicine.egfr) : null,
        bodySurfaceAreaM2: medicine.bodySurfaceAreaM2.trim() ? Number(medicine.bodySurfaceAreaM2) : null,
        pregnancyStatus: medicine.pregnancyStatus,
        lactationStatus: medicine.lactationStatus,
        conditions: splitLines(medicine.conditions),
      },
      items: [{
        medicineName: medicine.name,
        drugBankProductConceptId: medicine.productConceptId,
        dose: medicine.dose,
        frequency: medicine.frequency,
        route: medicine.route,
        duration: medicine.duration,
        quantity: medicine.quantity,
        instructions: medicine.instructions,
      }],
      status: medicine.status,
    })
  }

  function addCurrentMedication(product) {
    if (!product?.productConceptId) return
    setCurrentMedicineSelections((current) => current.some((item) => item.productConceptId === product.productConceptId)
      ? current
      : [...current, { name: product.name, productConceptId: product.productConceptId }])
    setCurrentDrugQuery('')
  }

  function saveLab(event) {
    event.preventDefault()
    if (!activePatientId || !lab.testName.trim()) return setError('Patient ID and test name are required.')
    return runAction('Lab result', {
      module: 'lab_result',
      patientId: activePatientId,
      doctorId: activeDoctorId || undefined,
      testName: lab.testName,
      resultText: lab.resultText,
      resultValue: lab.resultValue,
      unit: lab.unit,
      referenceRange: lab.referenceRange,
      abnormalFlag: lab.abnormalFlag,
      criticalFlag: lab.criticalFlag,
      uploadedByType: session.role || 'facility',
      uploadedById: session.user?.id,
    })
  }

  function saveSummary(event) {
    event.preventDefault()
    if (!activePatientId || !activeDoctorId) return setError('Patient ID and Doctor ID are required.')
    return runAction('Visit summary', {
      module: 'consultation_summary',
      patientId: activePatientId,
      consultationId: consultationIdOverride || undefined,
      doctorId: activeDoctorId,
      diagnosis: summary.diagnosis,
      reasonForVisit: summary.reasonForVisit,
      clinicalFindings: summary.clinicalFindings,
      treatmentGiven: summary.treatmentGiven,
      medicationSummary: summary.medicationSummary,
      labSummary: summary.labSummary,
      followUpPlan: summary.followUpPlan,
      redFlags: summary.redFlags,
      status: summary.status,
    })
  }

  async function acknowledgeLabResult(item) {
    const acknowledgementNote = labAckNotes[item.id] || ''
    if (item.critical_flag && acknowledgementNote.trim().length < 10) {
      setError('For a critical result, enter a meaningful note confirming what you reviewed.')
      return
    }
    setLoading(true)
    setError('')
    setMessage('')
    try {
      const response = await apiFetch('/api/clinical/medication-orders', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...actorHeaders },
        body: JSON.stringify({
          patientId: activePatientId,
          labResultId: item.id,
          acknowledgementNote,
        }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || 'Lab acknowledgement could not be saved.')
      setMessage(data.message || 'Clinician acknowledgement recorded.')
      setLabAckNotes((current) => ({ ...current, [item.id]: '' }))
      await refreshRecords()
    } catch (err) {
      setError(err.message || 'Lab acknowledgement could not be saved.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <main className="mx-auto max-w-7xl px-4 py-8 sm:px-8">
      <section className={`rounded-[2rem] bg-slate-950 ${embedded ? 'p-5' : 'p-8'} text-white shadow-2xl shadow-slate-900/20`}>
        <p className="inline-flex rounded-full bg-white/10 px-4 py-2 text-xs font-black uppercase tracking-[0.22em] text-brand-50">CLINICAL RECORD · SAFETY CONTROLS</p>
        <h1 className={`${embedded ? 'mt-2 text-2xl' : 'mt-4 text-4xl'} font-black`}>Clinical Safety</h1>
        <p className="mt-3 max-w-3xl text-sm leading-7 text-slate-300">The clinical record for this patient: unsigned medication drafts, clinician-entered lab results, and visit summaries. Patients can review records; authorised doctors can add clinical entries.</p>
      </section>

      {error && <p className="mt-6 whitespace-pre-wrap rounded-2xl bg-red-50 px-4 py-3 text-sm font-bold text-red-700">{error}</p>}
      {message && <p className="mt-6 rounded-2xl bg-emerald-50 px-4 py-3 text-sm font-bold text-emerald-700">{message}</p>}

      {!embedded && <HealthPhaseNavigation activePhase={2} sessionRole={session.role} />}

      <section className="mt-8 rounded-3xl border border-slate-200 bg-white p-5 shadow-lg shadow-slate-200/50">
        <div className="grid gap-4 md:grid-cols-[1fr_auto] md:items-end">
          <div className="rounded-2xl bg-slate-50 p-4"><p className="text-xs font-bold uppercase text-slate-500">Selected patient</p><p className="mt-1 break-all text-sm font-semibold text-slate-800">{activePatientId || 'No patient selected'}</p><p className="mt-1 text-xs text-slate-500">{session.role === 'patient' ? 'Your own records' : patientIdOverride ? 'Patient selected from this consultation' : 'A linked patient record'}</p></div>
          <button type="button" onClick={refreshRecords} disabled={!activePatientId || recordsLoading} className="rounded-2xl bg-slate-900 px-5 py-3 text-sm font-bold text-white disabled:opacity-40">{recordsLoading ? 'Refreshing…' : 'Refresh records'}</button>
        </div>
        <div className="mt-4 grid grid-cols-3 gap-3">
          <div className="rounded-2xl bg-slate-50 p-4"><p className="text-xs font-bold uppercase text-slate-500">Medication orders</p><p className="mt-1 text-2xl font-black text-slate-900">{records.medicationOrders.length}</p></div>
          <div className="rounded-2xl bg-slate-50 p-4"><p className="text-xs font-bold uppercase text-slate-500">Lab results</p><p className="mt-1 text-2xl font-black text-slate-900">{records.labResults.length}</p></div>
          <div className="rounded-2xl bg-slate-50 p-4"><p className="text-xs font-bold uppercase text-slate-500">Visit summaries</p><p className="mt-1 text-2xl font-black text-slate-900">{records.summaries.length}</p></div>
        </div>
      </section>

      <nav aria-label="Clinical safety sections" className="mt-6 flex flex-wrap gap-2">
        {[
          ...(session.role === 'doctor' ? [
            { id: 'medication', label: 'Medication draft', count: records.medicationOrders.length },
            { id: 'labs', label: 'Lab results', count: records.labResults.length },
            { id: 'consultation', label: 'Consultation summary', count: records.summaries.length },
          ] : []),
          { id: 'records', label: 'Patient records', count: records.medicationOrders.length + records.labResults.length + records.summaries.length },
        ].map((section) => (
          <button
            key={section.id}
            type="button"
            aria-pressed={activeSection === section.id}
            onClick={() => setActiveSection(section.id)}
            className={`rounded-2xl border px-4 py-3 text-sm font-black transition ${activeSection === section.id ? 'border-brand-700 bg-brand-700 text-white shadow-md' : 'border-slate-200 bg-white text-slate-700 hover:border-brand-300 hover:bg-brand-50'}`}
          >
            {section.label} <span className="ml-1 text-xs opacity-75">({section.count})</span>
          </button>
        ))}
      </nav>

      <div className="mt-8 space-y-6">
        {session.role === 'doctor' && activeSection === 'medication' && (
        <form onSubmit={saveMedicine} className="min-w-0 rounded-3xl border border-slate-200 bg-white p-5 shadow-lg shadow-slate-200/50">
          <h2 className="text-xl font-black text-slate-900">Medication order and clinical screening</h2>
          <p className="mt-1 text-sm text-slate-500">A licensed drug-interaction check and configured dose-range screen are required before this draft can be saved. The result remains unsigned; this is not an e-prescription.</p>
          <label className="mt-4 block text-sm font-bold text-slate-700">Diagnosis / clinical indication<input value={medicine.diagnosis} onChange={(event) => setMedicine((current) => ({ ...current, diagnosis: event.target.value }))} className={fieldClass} /></label>
          <label className="mt-3 block text-sm font-bold text-slate-700">Proposed medicine name<input value={medicine.name} onChange={(event) => { setMedicine((current) => ({ ...current, name: event.target.value, productConceptId: '' })); setDrugSearchResults([]) }} className={fieldClass} /></label>
          <button type="button" onClick={() => void searchDrugProducts(medicine.name, setDrugSearchResults, setDrugSearchLoading)} disabled={drugSearchLoading || medicine.name.trim().length < 2} className="mt-2 rounded-xl border border-slate-300 px-4 py-2 text-sm font-bold text-slate-700 disabled:opacity-40">{drugSearchLoading ? 'Searching…' : 'Search licensed drug directory'}</button>
          {medicine.productConceptId && <p className="mt-2 rounded-xl bg-emerald-50 p-3 text-xs font-semibold text-emerald-800">Selected product: {medicine.name} · {medicine.productConceptId}</p>}
          {drugSearchResults.length > 0 && <div className="mt-3 space-y-2 rounded-2xl border border-slate-200 p-3">{drugSearchResults.map((product) => <div key={product.productConceptId} className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-50 p-3"><div><p className="text-sm font-bold text-slate-800">{product.name}</p><p className="text-xs text-slate-500">{[product.brand, product.route, product.form, product.strengths, product.productConceptId].filter(Boolean).join(' · ')}</p></div><button type="button" onClick={() => { setMedicine((current) => ({ ...current, name: product.name, productConceptId: product.productConceptId, route: current.route || product.route || '' })); setDrugSearchResults([]) }} className="rounded-lg bg-brand-700 px-3 py-2 text-xs font-bold text-white">Select medicine</button></div>)}</div>}

          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <label className="block text-sm font-bold text-slate-700">Dose and units<input value={medicine.dose} onChange={(event) => setMedicine((current) => ({ ...current, dose: event.target.value }))} className={fieldClass} placeholder="e.g. 500 mg" /></label>
            <label className="block text-sm font-bold text-slate-700">Route<input value={medicine.route} onChange={(event) => setMedicine((current) => ({ ...current, route: event.target.value }))} className={fieldClass} placeholder="Oral, topical, etc." /></label>
            <label className="block text-sm font-bold text-slate-700">Frequency<input value={medicine.frequency} onChange={(event) => setMedicine((current) => ({ ...current, frequency: event.target.value }))} className={fieldClass} placeholder="e.g. every 8 hours" /></label>
            <label className="block text-sm font-bold text-slate-700">Duration<input value={medicine.duration} onChange={(event) => setMedicine((current) => ({ ...current, duration: event.target.value }))} className={fieldClass} placeholder="e.g. 5 days or ongoing" /><span className="mt-1 block text-xs font-normal text-slate-500">Required for dose screening; enter “ongoing” for long-term treatment.</span></label>
            <label className="block text-sm font-bold text-slate-700">Quantity<input value={medicine.quantity} onChange={(event) => setMedicine((current) => ({ ...current, quantity: event.target.value }))} className={fieldClass} /></label>
          </div>
          <label className="mt-3 block text-sm font-bold text-slate-700">Instructions<textarea value={medicine.instructions} onChange={(event) => setMedicine((current) => ({ ...current, instructions: event.target.value }))} rows={3} className={areaClass} placeholder="Additional instructions…" /></label>
          <section className="mt-3 rounded-2xl border border-slate-200 p-4">
            <label className="block text-sm font-bold text-slate-700">Allergy history reconciliation
              <select value={medicine.allergyStatus} onChange={(event) => setMedicine((current) => ({ ...current, allergyStatus: event.target.value, allergies: event.target.value === 'none_known' ? '' : current.allergies }))} className={fieldClass}>
                <option value="unknown">Not yet reconciled</option>
                <option value="none_known">No known allergies (confirmed)</option>
                <option value="known">Known allergies</option>
              </select>
            </label>
            {medicine.allergyStatus === 'known' && <label className="mt-3 block text-sm font-bold text-slate-700">Known allergies (one per line)<textarea value={medicine.allergies} onChange={(event) => setMedicine((current) => ({ ...current, allergies: event.target.value }))} rows={3} className={areaClass} placeholder="Enter each confirmed allergy on a new line" /></label>}
            {medicine.allergyStatus === 'unknown' && <p className="mt-2 text-xs text-amber-700">Do not treat an unreconciled allergy history as “no known allergies”. Screening and draft saving stay blocked.</p>}
          </section>

          <section className="mt-4 rounded-2xl border border-slate-200 p-4">
            <h3 className="text-sm font-black text-slate-900">Current medication list for interaction screening</h3>
            <p className="mt-1 text-xs leading-5 text-slate-500">Choose a reconciled list or confirm none. If medicines are present, add every active product from the licensed directory.</p>
            <label className="mt-3 block text-sm font-bold text-slate-700">Medication reconciliation status
              <select value={medicine.medicationReconciliationStatus} onChange={(event) => setMedicine((current) => ({ ...current, medicationReconciliationStatus: event.target.value }))} className={fieldClass}>
                <option value="unknown">Not yet reconciled</option>
                <option value="reconciled">Current medicines reconciled (one or more)</option>
                <option value="none_current">No current medicines (confirmed)</option>
              </select>
            </label>
            {medicine.medicationReconciliationStatus === 'unknown' && <p className="mt-2 text-xs text-amber-700">An unknown or incomplete medication list cannot be screened as an empty list.</p>}
            {medicine.medicationReconciliationStatus === 'none_current' && <p className="mt-2 text-xs text-emerald-700">No active medicines confirmed. Continue only after checking with the patient.</p>}
            <div className="mt-3 flex flex-col gap-2 sm:flex-row">
              <input value={currentDrugQuery} onChange={(event) => setCurrentDrugQuery(event.target.value)} className={fieldClass + ' mt-0'} placeholder="Search current medicine" />
              <button type="button" onClick={() => void searchDrugProducts(currentDrugQuery, setCurrentDrugResults, setCurrentDrugSearchLoading)} disabled={currentDrugSearchLoading || currentDrugQuery.trim().length < 2} className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-bold text-slate-700 disabled:opacity-40">{currentDrugSearchLoading ? 'Searching…' : 'Search'}</button>
            </div>
            {currentDrugResults.length > 0 && <div className="mt-3 space-y-2">{currentDrugResults.map((product) => <div key={product.productConceptId} className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-50 p-3"><div><p className="text-sm font-bold text-slate-800">{product.name}</p><p className="text-xs text-slate-500">{[product.route, product.form, product.strengths, product.productConceptId].filter(Boolean).join(' · ')}</p></div><button type="button" onClick={() => addCurrentMedication(product)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700">Add current medicine</button></div>)}</div>}
            {currentMedicineSelections.length > 0 ? <div className="mt-3 space-y-2">{currentMedicineSelections.map((item) => <div key={item.productConceptId} className="flex items-center justify-between gap-2 rounded-xl bg-blue-50 p-3 text-sm"><span className="font-semibold text-blue-900">{item.name} · {item.productConceptId}</span><button type="button" onClick={() => setCurrentMedicineSelections((current) => current.filter((entry) => entry.productConceptId !== item.productConceptId))} className="text-xs font-bold text-red-700">Remove</button></div>)}</div> : <p className="mt-3 text-xs text-slate-500">No current medicines added. Confirm this with the patient before screening.</p>}
          </section>

          <section className="mt-4 rounded-2xl border border-slate-200 p-4">
            <h3 className="text-sm font-black text-slate-900">Patient-specific dose-screening context</h3>
            <p className="mt-1 text-xs leading-5 text-slate-500">Use current measured values. Age, weight and renal function must be entered or verified from the patient record.</p>
            <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <label className="block text-sm font-bold text-slate-700">Age (years)<input type="number" min="0" max="120" value={medicine.ageYears} onChange={(event) => setMedicine((current) => ({ ...current, ageYears: event.target.value }))} className={fieldClass} placeholder="Used if DOB is missing" /></label>
              <label className="block text-sm font-bold text-slate-700">Weight (kg)<input type="number" min="0" step="0.1" value={medicine.weightKg} onChange={(event) => setMedicine((current) => ({ ...current, weightKg: event.target.value }))} className={fieldClass} /></label>
              <label className="block text-sm font-bold text-slate-700">eGFR (mL/min/1.73m²)<input type="number" min="0" step="0.1" value={medicine.egfr} onChange={(event) => setMedicine((current) => ({ ...current, egfr: event.target.value }))} className={fieldClass} /></label>
              <label className="block text-sm font-bold text-slate-700">Body surface area (m², optional)<input type="number" min="0" step="0.01" value={medicine.bodySurfaceAreaM2} onChange={(event) => setMedicine((current) => ({ ...current, bodySurfaceAreaM2: event.target.value }))} className={fieldClass} /></label>
              <label className="block text-sm font-bold text-slate-700">Pregnancy status<select value={medicine.pregnancyStatus} onChange={(event) => setMedicine((current) => ({ ...current, pregnancyStatus: event.target.value }))} className={fieldClass}><option value="unknown">Unknown / not established</option><option value="not_pregnant">Not pregnant</option><option value="pregnant">Pregnant</option><option value="not_applicable">Not applicable</option></select><span className="mt-1 block text-xs font-normal text-slate-500">Confirm a value; unknown blocks screening.</span></label>
              <label className="block text-sm font-bold text-slate-700">Lactation status<select value={medicine.lactationStatus} onChange={(event) => setMedicine((current) => ({ ...current, lactationStatus: event.target.value }))} className={fieldClass}><option value="unknown">Unknown / not established</option><option value="lactating">Lactating</option><option value="not_lactating">Not lactating</option><option value="not_applicable">Not applicable</option></select><span className="mt-1 block text-xs font-normal text-slate-500">Confirm a value; unknown blocks screening.</span></label>
            </div>
            <label className="mt-3 block text-sm font-bold text-slate-700">Relevant medical conditions (one per line)<textarea value={medicine.conditions} onChange={(event) => setMedicine((current) => ({ ...current, conditions: event.target.value }))} rows={3} className={areaClass} placeholder="e.g. chronic kidney disease, heart failure…" /></label>
          </section>

          <p className="mt-3 rounded-2xl bg-amber-50 p-3 text-xs leading-5 text-amber-800">If either licensed provider is unavailable or returns an incomplete result, the order is not saved. All drafts remain unsigned; prescribing/signing is not enabled.</p>
          <button type="submit" disabled={loading || !activePatientId || !activeDoctorId || !medicine.productConceptId} className="mt-4 w-full rounded-2xl bg-brand-700 px-4 py-3 text-sm font-bold text-white hover:bg-brand-600 disabled:bg-slate-300">{loading ? 'Running clinical screening…' : 'Screen and save unsigned draft'}</button>
          {output?.clinicalMedicationSafety && <div className="mt-4 rounded-2xl border border-slate-200 p-4"><p className="text-sm font-black text-slate-900">Clinical screening result · {output.clinicalMedicationSafety.status}</p><p className="mt-1 text-xs text-slate-500">The result is a screening aid, not a treatment decision. {output.clinicalMedicationSafety.alertCount} alert(s) returned.</p>{output.clinicalMedicationSafety.alerts?.length ? <div className="mt-3 space-y-2">{output.clinicalMedicationSafety.alerts.map((alert, index) => <div key={index} className="rounded-xl bg-amber-50 p-3"><p className="text-sm font-bold text-amber-900">{alert.severity.toUpperCase()} · {alert.title}</p><p className="mt-1 text-sm text-amber-900">{alert.message}</p>{alert.management && <p className="mt-1 text-xs text-amber-800">Management: {alert.management}</p>}</div>)}</div> : <p className="mt-3 text-sm text-slate-600">The configured screening providers returned no alerts. A clinician must still review the result.</p>}</div>}
        </form>
        )}

        {session.role === 'doctor' && activeSection === 'labs' && (
        <form onSubmit={saveLab} className="min-w-0 rounded-3xl border border-slate-200 bg-white p-5 shadow-lg shadow-slate-200/50">
          <h2 className="text-xl font-black text-slate-900">Lab result workflow</h2>
          <p className="mt-1 text-sm text-slate-500">Stores typed result fields and abnormal/critical flags for clinician review.</p>
          <label className="mt-4 block text-sm font-bold text-slate-700">Test name<input value={lab.testName} onChange={(event) => setLab((current) => ({ ...current, testName: event.target.value }))} className={fieldClass} /></label>
          <label className="mt-3 block text-sm font-bold text-slate-700">Result details<textarea value={lab.resultText} onChange={(event) => setLab((current) => ({ ...current, resultText: event.target.value }))} rows={8} className={areaClass} placeholder="Enter result findings, one item per line if useful" /></label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-sm font-bold text-slate-700">Result value<input value={lab.resultValue} onChange={(event) => setLab((current) => ({ ...current, resultValue: event.target.value }))} className={fieldClass} /></label>
            <label className="text-sm font-bold text-slate-700">Unit<input value={lab.unit} onChange={(event) => setLab((current) => ({ ...current, unit: event.target.value }))} className={fieldClass} /></label>
          </div>
          <label className="mt-3 block text-sm font-bold text-slate-700">Reference range<input value={lab.referenceRange} onChange={(event) => setLab((current) => ({ ...current, referenceRange: event.target.value }))} className={fieldClass} /></label>
          <label className="mt-3 flex gap-2 rounded-2xl bg-amber-50 p-3 text-sm font-bold text-amber-700"><input type="checkbox" checked={lab.abnormalFlag} onChange={(event) => setLab((current) => ({ ...current, abnormalFlag: event.target.checked }))} /> Abnormal result</label>
          <label className="mt-3 flex gap-2 rounded-2xl bg-red-50 p-3 text-sm font-bold text-red-700"><input type="checkbox" checked={lab.criticalFlag} onChange={(event) => setLab((current) => ({ ...current, criticalFlag: event.target.checked }))} /> Critical result</label>
          <button type="submit" disabled={loading || !activePatientId} className="mt-4 w-full rounded-2xl bg-amber-600 px-4 py-3 text-sm font-bold text-white hover:bg-amber-700 disabled:bg-slate-300">{loading ? 'Saving…' : 'Save lab result'}</button>
        </form>
        )}

        {session.role === 'doctor' && activeSection === 'consultation' && (
        <form onSubmit={saveSummary} className="min-w-0 rounded-3xl border border-slate-200 bg-white p-5 shadow-lg shadow-slate-200/50">
          <h2 className="text-xl font-black text-slate-900">Consultation summary</h2>
          <p className="mt-1 text-sm text-slate-500">Record the clinician-approved summary, follow-up plan, and safety-net advice.</p>
          <label className="mt-4 block text-sm font-bold text-slate-700">Reason for visit<textarea value={summary.reasonForVisit} onChange={(event) => setSummary((current) => ({ ...current, reasonForVisit: event.target.value }))} rows={3} className={areaClass} /></label>
          <label className="mt-3 block text-sm font-bold text-slate-700">Clinical findings<textarea value={summary.clinicalFindings} onChange={(event) => setSummary((current) => ({ ...current, clinicalFindings: event.target.value }))} rows={5} className={areaClass} /></label>
          <label className="mt-3 block text-sm font-bold text-slate-700">Diagnosis / assessment<textarea value={summary.diagnosis} onChange={(event) => setSummary((current) => ({ ...current, diagnosis: event.target.value }))} rows={3} className={areaClass} /></label>
          <label className="mt-3 block text-sm font-bold text-slate-700">Treatment given<textarea value={summary.treatmentGiven} onChange={(event) => setSummary((current) => ({ ...current, treatmentGiven: event.target.value }))} rows={4} className={areaClass} /></label>
          <label className="mt-3 block text-sm font-bold text-slate-700">Medication summary<textarea value={summary.medicationSummary} onChange={(event) => setSummary((current) => ({ ...current, medicationSummary: event.target.value }))} rows={4} className={areaClass} /></label>
          <label className="mt-3 block text-sm font-bold text-slate-700">Lab summary<textarea value={summary.labSummary} onChange={(event) => setSummary((current) => ({ ...current, labSummary: event.target.value }))} rows={4} className={areaClass} /></label>
          <label className="mt-3 block text-sm font-bold text-slate-700">Follow-up plan<textarea value={summary.followUpPlan} onChange={(event) => setSummary((current) => ({ ...current, followUpPlan: event.target.value }))} rows={4} className={areaClass} /></label>
          <label className="mt-3 block text-sm font-bold text-slate-700">Warning signs<textarea value={summary.redFlags} onChange={(event) => setSummary((current) => ({ ...current, redFlags: event.target.value }))} rows={4} className={areaClass} /></label>
          <label className="mt-3 block text-sm font-bold text-slate-700">Status<select value={summary.status} onChange={(event) => setSummary((current) => ({ ...current, status: event.target.value }))} className={fieldClass}><option>draft</option><option>final</option></select></label>
          <button type="submit" disabled={loading || !activePatientId || !activeDoctorId} className="mt-4 w-full rounded-2xl bg-emerald-700 px-4 py-3 text-sm font-bold text-white hover:bg-emerald-600 disabled:bg-slate-300">{loading ? 'Saving…' : 'Save consultation summary'}</button>
        </form>
        )}
      </div>

      {activeSection === 'records' && (
      <section className="mt-8 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><h2 className="text-2xl font-black text-slate-900">Saved clinical records</h2><p className="mt-1 text-sm text-slate-500">These tables are loaded from the same patient record used by the Health Passport.</p></div>
          <button type="button" onClick={refreshRecords} disabled={!activePatientId || recordsLoading} className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-bold text-white disabled:opacity-40">{recordsLoading ? 'Loading…' : 'Reload tables'}</button>
        </div>

        <div className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
          <div className="border-b border-slate-200 p-5"><h3 className="font-black text-slate-900">Medication orders</h3></div>
          <div className="overflow-x-auto">
            <table className="min-w-[1000px] w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500"><tr><th className="p-4">Date</th><th className="p-4">Diagnosis</th><th className="p-4">Medicines / dose / route</th><th className="p-4">Frequency / duration</th><th className="p-4">Status</th><th className="p-4">Warnings</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {records.medicationOrders.map((order) => <tr key={order.id} className="align-top"><td className="p-4 whitespace-nowrap">{shortDate(order.created_at)}</td><td className="p-4 max-w-[220px] whitespace-pre-wrap">{order.diagnosis || '—'}</td><td className="p-4">{(order.items || []).map((item) => <div key={item.id} className="mb-2 whitespace-pre-wrap"><strong>{item.medicine_name}</strong><br />{[item.dose, item.route].filter(Boolean).join(' · ') || 'Dose/route not recorded'}</div>)}</td><td className="p-4">{(order.items || []).map((item) => <div key={item.id} className="mb-2 whitespace-pre-wrap">{[item.frequency, item.duration].filter(Boolean).join(' · ') || '—'}</div>)}</td><td className="p-4">{order.status || 'draft'}</td><td className="p-4 max-w-[280px] whitespace-pre-wrap">{(order.safetyChecks || []).map((check) => `${check.severity}: ${check.message}`).join('\n') || 'No warnings returned'}</td></tr>)}
                {records.medicationOrders.length === 0 && <tr><td colSpan={6} className="p-6 text-center text-slate-500">No medication orders found for this patient.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>

        <div className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
          <div className="border-b border-slate-200 p-5"><h3 className="font-black text-slate-900">Lab results</h3></div>
          <div className="overflow-x-auto">
            <table className="min-w-[1150px] w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500"><tr><th className="p-4">Date</th><th className="p-4">Test</th><th className="p-4">Result</th><th className="p-4">Value / unit</th><th className="p-4">Reference</th><th className="p-4">Flags</th><th className="p-4">Status</th><th className="p-4">Clinician review</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {records.labResults.map((item) => <tr key={item.id} className="align-top"><td className="p-4 whitespace-nowrap">{shortDate(item.created_at)}</td><td className="p-4">{item.test_name}</td><td className="p-4 max-w-[260px] whitespace-pre-wrap">{item.result_text || '—'}</td><td className="p-4">{[item.result_value, item.unit].filter(Boolean).join(' ') || '—'}</td><td className="p-4">{item.reference_range || '—'}</td><td className="p-4"><span className={item.critical_flag ? 'font-black text-red-700' : item.abnormal_flag ? 'font-bold text-amber-700' : ''}>{item.critical_flag ? 'CRITICAL' : item.abnormal_flag ? 'ABNORMAL' : '—'}</span></td><td className="p-4">{item.status || 'uploaded'}</td><td className="min-w-[230px] p-4">{item.doctor_acknowledged ? <span className="font-bold text-emerald-700">Reviewed {item.acknowledged_at ? shortDate(item.acknowledged_at) : ''}</span> : session.role === 'doctor' ? <div className="space-y-2">{item.critical_flag && <textarea value={labAckNotes[item.id] || ''} onChange={(event) => setLabAckNotes((current) => ({ ...current, [item.id]: event.target.value }))} rows={3} className={areaClass} placeholder="For critical results, document what you reviewed and the immediate plan." /> }<button type="button" onClick={() => void acknowledgeLabResult(item)} disabled={loading} className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-bold text-white disabled:opacity-50">Acknowledge reviewed</button><p className="text-[11px] leading-4 text-slate-500">Acknowledgement records review; it does not resolve the abnormality.</p></div> : <span className={item.critical_flag ? 'font-bold text-red-700' : 'text-slate-500'}>{item.critical_flag ? 'Awaiting clinician review' : 'Not acknowledged'}</span>}</td></tr>)}
                {records.labResults.length === 0 && <tr><td colSpan={8} className="p-6 text-center text-slate-500">No lab results found for this patient.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>

        <div className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
          <div className="border-b border-slate-200 p-5"><h3 className="font-black text-slate-900">Consultation summaries</h3></div>
          <div className="overflow-x-auto">
            <table className="min-w-[1000px] w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500"><tr><th className="p-4">Date</th><th className="p-4">Diagnosis</th><th className="p-4">Reason / findings</th><th className="p-4">Treatment / medication</th><th className="p-4">Lab / follow-up / warnings</th><th className="p-4">Status</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {records.summaries.map((item) => <tr key={item.id} className="align-top"><td className="p-4 whitespace-nowrap">{shortDate(item.finalized_at || item.created_at)}</td><td className="p-4 max-w-[200px] whitespace-pre-wrap">{item.diagnosis || '—'}</td><td className="p-4 max-w-[260px] whitespace-pre-wrap">{[item.reason_for_visit, item.clinical_findings].filter(Boolean).join('\n\n') || '—'}</td><td className="p-4 max-w-[260px] whitespace-pre-wrap">{[item.treatment_given, item.medication_summary].filter(Boolean).join('\n\n') || '—'}</td><td className="p-4 max-w-[300px] whitespace-pre-wrap">{[['Labs', item.lab_summary], ['Follow-up', item.follow_up_plan], ['Warning signs', item.red_flags]].filter((pair) => pair[1]).map((pair) => pair.join(': ')).join('\n\n') || '—'}</td><td className="p-4">{item.status || 'draft'}</td></tr>)}
                {records.summaries.length === 0 && <tr><td colSpan={6} className="p-6 text-center text-slate-500">No consultation summaries found for this patient.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      </section>
      )}

      {output && session.role === 'doctor' && <details className="mt-8 rounded-3xl bg-slate-950 p-5 text-xs text-slate-100"><summary className="cursor-pointer font-bold">Latest API response</summary><pre className="mt-4 overflow-auto whitespace-pre-wrap">{JSON.stringify(output, null, 2)}</pre></details>}
    </main>
  )
}

export default ClinicalSafetyOS
