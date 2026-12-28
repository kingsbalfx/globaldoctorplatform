import { useEffect, useMemo, useState } from 'react'
import { apiFetch } from '../lib/apiFetch'
import HealthPhaseNavigation from '../components/HealthPhaseNavigation'

function loadSession(adminSession) {
  if (adminSession?.credentials?.email && adminSession?.credentials?.password) {
    return { role: 'admin', user: adminSession.admin || {}, credentials: adminSession.credentials }
  }
  if (typeof window === 'undefined') return { role: '', user: null, credentials: null }
  try {
    const admin = JSON.parse(window.localStorage.getItem('gd_platform_admin_session') || 'null')
    if (admin?.type === 'admin-login' && admin?.credentials?.email && admin?.credentials?.password) {
      return { role: 'admin', user: admin.admin || {}, credentials: admin.credentials }
    }
  } catch { /* ignore */ }
  try {
    const doctor = JSON.parse(window.localStorage.getItem('gd_doctor_session') || 'null')
    if (doctor?.id && doctor?.session_proof) return { role: 'doctor', user: doctor, credentials: null }
  } catch { /* ignore */ }
  try {
    const patient = JSON.parse(window.localStorage.getItem('gd_patient_session') || 'null')
    if (patient?.id && patient?.session_proof) return { role: 'patient', user: patient, credentials: null }
  } catch { /* ignore */ }
  return { role: '', user: null, credentials: null }
}

const emptyBoard = {
  programs: [], tasks: [], campaigns: [], stock: [], metrics: [], permissions: [],
  fileAccessEvents: [], dataRequests: [], consentHistory: [], securitySteps: [],
}

const tabsByRole = {
  patient: [
    ['overview', 'Overview'],
    ['my-data', 'My data rights'],
    ['campaigns', 'Health campaigns'],
    ['preferences', 'Messaging preferences'],
  ],
  doctor: [
    ['overview', 'Overview'],
    ['tasks', 'My assigned tasks'],
    ['programmes', 'Programmes'],
    ['resources', 'Resources & metrics'],
    ['campaigns', 'Health campaigns'],
    ['preferences', 'Messaging preferences'],
  ],
  admin: [
    ['overview', 'Overview'],
    ['programmes', 'Programmes'],
    ['tasks', 'Follow-up tasks'],
    ['campaigns', 'Campaigns'],
    ['stock', 'Facility stock'],
    ['metrics', 'Quality metrics'],
    ['governance', 'Data governance'],
  ],
}

function Field({ label, children, hint }) {
  return <label className="block text-sm font-semibold text-slate-700">{label}{children}{hint && <span className="mt-1 block text-xs font-normal leading-5 text-slate-500">{hint}</span>}</label>
}

function TextInput({ value, onChange, placeholder = '', type = 'text' }) {
  return <input type={type} value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} className="mt-2 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none focus:border-brand-400" />
}

function TextArea({ value, onChange, placeholder = '', rows = 3 }) {
  return <textarea value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} rows={rows} className="mt-2 w-full resize-y rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm leading-6 outline-none focus:border-brand-400" />
}

function Stat({ label, value, hint }) {
  return <div className="rounded-2xl border border-slate-200 bg-white p-4"><p className="text-xs font-bold uppercase tracking-wide text-slate-500">{label}</p><p className="mt-2 text-3xl font-black text-slate-900">{value}</p>{hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}</div>
}

function Empty({ children = 'No records yet.' }) {
  return <p className="rounded-2xl bg-slate-50 p-4 text-sm text-slate-500">{children}</p>
}

export default function PopulationHealthOS({ adminSession = null, sessionOverride = null }) {
  const session = useMemo(() => sessionOverride || loadSession(adminSession), [adminSession, sessionOverride])
  const [board, setBoard] = useState(emptyBoard)
  const [activeTab, setActiveTab] = useState('overview')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [warnings, setWarnings] = useState([])

  const [program, setProgram] = useState({ name: '', targetGroup: '', description: '', region: '', status: 'planned', startsAt: '', endsAt: '' })
  const [task, setTask] = useState({ title: '', programId: '', patientId: '', assignedTo: '', assignedFacility: '', taskType: 'follow_up', priority: 'normal', dueAt: '', details: '' })
  const [campaign, setCampaign] = useState({ title: '', message: '', languageName: 'English', targetAudience: 'general_public', deliveryChannels: ['in_app'], status: 'draft' })
  const [channelPreferences, setChannelPreferences] = useState({ sms: false, whatsapp: false, email: false })
  const [preferencesLoading, setPreferencesLoading] = useState(false)
  const [dispatchingCampaignId, setDispatchingCampaignId] = useState('')
  const [deliveryResults, setDeliveryResults] = useState({})
  const [stock, setStock] = useState({ facilityId: '', itemName: '', unit: 'units', quantityOnHand: '0', reorderThreshold: '0', expiresAt: '' })
  const [metric, setMetric] = useState({ metricName: '', metricKey: '', metricValue: '', metricUnit: '', region: '', facilityId: '', periodStart: '', periodEnd: '' })
  const [permission, setPermission] = useState({ roleName: 'doctor', permissionKey: '', permissionScope: 'global', allowed: true, description: '' })
  const [dataRequest, setDataRequest] = useState({ requestType: 'access', contact: '', notes: '' })
  const [reviewNotes, setReviewNotes] = useState({})

  const headers = useMemo(() => {
    if (session.role === 'admin' && session.credentials) {
      return {
        'Content-Type': 'application/json',
        'x-admin-email': session.credentials.email,
        'x-admin-password': session.credentials.password,
      }
    }
    if (['patient', 'doctor'].includes(session.role) && session.user?.id && session.user?.session_proof) {
      return {
        'Content-Type': 'application/json',
        'x-actor-type': session.role,
        'x-actor-id': session.user.id,
        'x-session-proof': session.user.session_proof,
      }
    }
    return null
  }, [session])

  async function loadBoard() {
    if (!headers) {
      setError('Sign in with a patient, doctor, or platform-admin account to access Population Health.')
      setBoard(emptyBoard)
      return
    }
    setLoading(true)
    setError('')
    try {
      const response = await apiFetch('/api/health/population', { headers })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || 'Population Health could not load.')
      setBoard({ ...emptyBoard, ...data })
      setWarnings(Array.isArray(data.warnings) ? data.warnings : [])
    } catch (err) {
      setError(err.message || 'Population Health could not load.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void loadBoard() }, [headers])

  async function loadChannelPreferences() {
    if (!headers || !['patient', 'doctor'].includes(session.role)) return
    setPreferencesLoading(true)
    try {
      const response = await apiFetch('/api/health/campaign-consent', { headers })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || 'Messaging preferences could not be loaded.')
      setChannelPreferences({
        sms: data.preferences?.sms === true,
        whatsapp: data.preferences?.whatsapp === true,
        email: data.preferences?.email === true,
      })
    } catch (err) {
      setError(err.message || 'Messaging preferences could not be loaded.')
    } finally {
      setPreferencesLoading(false)
    }
  }

  async function saveChannelPreference(channel, consentGiven) {
    if (!headers) return setError('Your session has expired. Sign in again.')
    setPreferencesLoading(true)
    setError('')
    setNotice('')
    try {
      const response = await apiFetch('/api/health/campaign-consent', {
        method: 'POST',
        headers,
        body: JSON.stringify({ channel, consentGiven }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || 'Messaging preference could not be saved.')
      setChannelPreferences((current) => ({ ...current, [channel]: consentGiven }))
      setNotice(data.message || 'Messaging preference updated.')
    } catch (err) {
      setError(err.message || 'Messaging preference could not be saved.')
    } finally {
      setPreferencesLoading(false)
    }
  }

  async function dispatchCampaign(row) {
    if (!headers || !row?.id) return
    const configured = Array.isArray(row.metadata?.deliveryChannels) ? row.metadata.deliveryChannels : String(row.channel || '').split(',')
    const channels = [...new Set(configured.filter((channel) => ['sms', 'whatsapp', 'email'].includes(channel)))]
    if (!channels.length) {
      setNotice('This campaign has no external delivery channels selected.')
      return
    }
    setDispatchingCampaignId(row.id)
    setError('')
    setNotice('')
    try {
      const response = await apiFetch('/api/health/campaign-delivery', {
        method: 'POST',
        headers,
        body: JSON.stringify({ campaignId: row.id, channels }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        const missing = Array.isArray(data.missingConfiguration) ? ' Missing settings: ' + data.missingConfiguration.join(', ') : ''
        throw new Error((data.error || 'Campaign dispatch failed.') + missing)
      }
      setDeliveryResults((current) => ({ ...current, [row.id]: data }))
      setNotice(data.message || 'Campaign dispatch processed.')
      await loadBoard()
    } catch (err) {
      setError(err.message || 'Campaign dispatch failed.')
    } finally {
      setDispatchingCampaignId('')
    }
  }

  useEffect(() => {
    if (['patient', 'doctor'].includes(session.role)) void loadChannelPreferences()
  }, [headers, session.role])

  async function saveAction(body, successMessage) {
    if (!headers) return setError('Your session has expired. Sign in again.')
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const response = await apiFetch('/api/health/population', {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || 'The Population Health action could not be saved.')
      setNotice(successMessage || data.message || 'Saved successfully.')
      await loadBoard()
      return data
    } catch (err) {
      setError(err.message || 'The Population Health action could not be saved.')
      return null
    } finally {
      setSaving(false)
    }
  }

  async function reviewRequest(id, status) {
    if (!headers) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const response = await apiFetch('/api/health/population', {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ module: 'data_request', id, status, notes: reviewNotes[id] || '' }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || 'The data request could not be updated.')
      setNotice('Data request status updated.')
      await loadBoard()
    } catch (err) {
      setError(err.message || 'The data request could not be updated.')
    } finally {
      setSaving(false)
    }
  }

  async function updateTask(taskId, status) {
    const result = await saveAction({ module: 'task_status', taskId, status }, 'Your assigned task has been updated.')
    if (result?.carePlanSyncWarning) {
      setNotice('')
      setError(`The follow-up task was updated, but the originating care-plan task could not be synchronised: ${result.carePlanSyncWarning}`)
    }
  }

  const roleLabel = session.role === 'admin' ? 'Platform administrator' : session.role === 'doctor' ? 'Healthcare professional' : session.role === 'patient' ? 'Patient' : 'Signed out'
  const taskOpenCount = board.tasks.filter((row) => !['completed', 'cancelled'].includes(String(row.status || '').toLowerCase())).length
  const reorderCount = board.stock.filter((row) => Number(row.quantity_on_hand) <= Number(row.reorder_threshold)).length

  return (
    <main className="mx-auto max-w-7xl px-4 py-8 sm:px-8">
      <section className="rounded-[2rem] bg-slate-950 p-7 text-white shadow-2xl shadow-slate-900/20">
        <p className="inline-flex rounded-full bg-white/10 px-4 py-2 text-xs font-black uppercase tracking-[0.2em] text-cyan-100">POPULATION HEALTH · GOVERNANCE</p>
        <h1 className="mt-3 text-3xl font-black sm:text-4xl">Population Health</h1>
        <p className="mt-3 max-w-3xl text-sm leading-7 text-slate-300">Connect individual care to accountable community programmes: follow-up tasks, public-health information, facility stock visibility, aggregate measures, and patient data rights. Each role receives a different view of the same governed workflows.</p>
        <div className="mt-5 flex flex-wrap items-center gap-2 text-xs font-semibold">
          <span className="rounded-full bg-white/10 px-3 py-2">Access: {roleLabel}</span>
          <span className="rounded-full bg-white/10 px-3 py-2">Shared patient identity</span>
          <span className="rounded-full bg-white/10 px-3 py-2">Server-authorised records</span>
        </div>
      </section>

      {error && <p role="alert" className="mt-5 whitespace-pre-wrap rounded-2xl bg-red-50 px-4 py-3 text-sm font-bold text-red-700">{error}</p>}
      {notice && <p className="mt-5 rounded-2xl bg-emerald-50 px-4 py-3 text-sm font-bold text-emerald-700">{notice}</p>}
      {warnings.length > 0 && <p className="mt-5 rounded-2xl bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-800">Some population-health data sources are unavailable: {warnings.join(' | ')}. Run the consolidated Supabase migration before testing this workspace.</p>}

      <HealthPhaseNavigation activePhase={4} sessionRole={session.role} />

      <div className="mt-6 flex flex-wrap gap-2">
        {(tabsByRole[session.role] || []).map(([id, label]) => (
          <button key={id} type="button" onClick={() => setActiveTab(id)} aria-pressed={activeTab === id} className={`rounded-xl border px-4 py-2.5 text-sm font-bold transition ${activeTab === id ? 'border-brand-700 bg-brand-700 text-white' : 'border-slate-200 bg-white text-slate-700 hover:border-brand-300'}`}>
            {label}
          </button>
        ))}
        <button type="button" onClick={loadBoard} disabled={loading} className="ml-auto rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-bold text-slate-700 disabled:opacity-50">{loading ? 'Refreshing…' : 'Refresh'}</button>
      </div>

      {session.role === 'patient' && activeTab === 'overview' && (
        <section className="mt-6 space-y-5">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Stat label="Data requests" value={board.dataRequests.length} hint="Access, export, correction or erasure requests" />
            <Stat label="Consent history" value={board.consentHistory.length} hint="Consent changes recorded for your account" />
            <Stat label="Record access events" value={board.fileAccessEvents.length} hint="Audited Health Passport access events" />
          </div>
          <div className="rounded-2xl border border-blue-200 bg-blue-50 p-5 text-sm leading-6 text-blue-950">
            Your Health Passport and Clinical Safety records remain in your patient portal. This workspace lets you review data-rights requests, consent history, and public-health information. Doctors do not get unrestricted access to your chart; each chart access must match an existing clinical relationship.
          </div>
        </section>
      )}

      {session.role === 'patient' && activeTab === 'my-data' && (
        <section className="mt-6 grid gap-5 lg:grid-cols-2">
          <form onSubmit={(event) => { event.preventDefault(); void saveAction({ module: 'data_request', ...dataRequest }, 'Your data-rights request has been submitted for review.') }} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="text-lg font-black text-slate-900">Submit a data-rights request</h2>
            <p className="mt-1 text-sm leading-6 text-slate-500">You can request access, export, correction or erasure review. This creates a request for staff review; it does not automatically delete or export records.</p>
            <Field label="Request type">
              <select value={dataRequest.requestType} onChange={(event) => setDataRequest((current) => ({ ...current, requestType: event.target.value }))} className="mt-2 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm">
                <option value="access">Access my data</option>
                <option value="export">Export my data</option>
                <option value="correction">Correct my data</option>
                <option value="erasure">Review erasure request</option>
              </select>
            </Field>
            <div className="mt-4"><Field label="Contact email or phone"><TextInput value={dataRequest.contact} onChange={(value) => setDataRequest((current) => ({ ...current, contact: value }))} placeholder="How staff can reach you" /></Field></div>
            <div className="mt-4"><Field label="Details"><TextArea value={dataRequest.notes} onChange={(value) => setDataRequest((current) => ({ ...current, notes: value }))} placeholder="Describe the records or correction requested" /></Field></div>
            <button type="submit" disabled={saving} className="mt-4 w-full rounded-xl bg-brand-700 px-4 py-3 text-sm font-bold text-white disabled:opacity-50">{saving ? 'Submitting…' : 'Submit request'}</button>
          </form>
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="text-lg font-black text-slate-900">Your requests</h2>
            <div className="mt-4 space-y-3">{board.dataRequests.length === 0 ? <Empty>No data-rights requests have been submitted.</Empty> : board.dataRequests.map((row) => <div key={row.id} className="rounded-xl bg-slate-50 p-4"><div className="flex flex-wrap items-center justify-between gap-2"><p className="font-bold text-slate-900">{row.request_type} · {row.request_code}</p><span className="rounded-full bg-white px-3 py-1 text-xs font-bold text-slate-600">{row.status}</span></div><p className="mt-2 text-xs text-slate-500">{row.notes || 'No extra details'}</p><p className="mt-2 text-xs text-slate-400">{row.created_at ? new Date(row.created_at).toLocaleString() : '—'}</p></div>)}</div>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-2">
            <h2 className="text-lg font-black text-slate-900">Recent record access</h2>
            <p className="mt-1 text-sm text-slate-500">A record is shown here when an access event is successfully logged.</p>
            <div className="mt-4 space-y-2">{board.fileAccessEvents.length === 0 ? <Empty>No recorded access events are available yet.</Empty> : board.fileAccessEvents.slice(0, 12).map((row) => <div key={row.id} className="flex flex-wrap justify-between gap-2 rounded-xl bg-slate-50 p-3 text-sm"><span className="font-semibold text-slate-800">{row.file_name || row.action_name || 'Record access'}</span><span className="text-slate-500">{row.actor_type || '—'} · {row.created_at ? new Date(row.created_at).toLocaleString() : '—'}</span></div>)}</div>
          </div>
        </section>
      )}

      {['patient', 'doctor'].includes(session.role) && activeTab === 'preferences' && (
        <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-lg font-black text-slate-900">External health campaign preferences</h2>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">Choose separately whether GlobalDoc may send general health information and service updates through each channel. This does not authorize sharing your clinical record or diagnosis through marketing messages. You can withdraw consent at any time; withdrawal stops future campaign sends on that channel.</p>
          <p className="mt-2 text-xs text-slate-500">All channels are off until you actively turn them on. Your choice is stored with a versioned consent record.</p>
          <div className="mt-5 grid gap-3 md:grid-cols-3">
            {[
              { id: 'sms', label: 'SMS text messages', detail: 'Sent to the mobile number in your profile.' },
              { id: 'whatsapp', label: 'WhatsApp messages', detail: 'Requires a working WhatsApp number and approved template.' },
              { id: 'email', label: 'Email messages', detail: 'Sent to the email address in your profile.' },
            ].filter((channel) => session.role === 'patient' || channel.id === 'email').map((channel) => (
              <label key={channel.id} className="flex cursor-pointer gap-3 rounded-xl border border-slate-200 p-4">
                <input type="checkbox" checked={channelPreferences[channel.id] === true} disabled={preferencesLoading} onChange={(event) => void saveChannelPreference(channel.id, event.target.checked)} className="mt-1 h-4 w-4" />
                <span><span className="block text-sm font-bold text-slate-800">{channel.label}</span><span className="mt-1 block text-xs leading-5 text-slate-500">{channel.detail}</span><span className={channelPreferences[channel.id] ? 'mt-2 block text-xs font-bold text-emerald-700' : 'mt-2 block text-xs font-bold text-slate-500'}>{channelPreferences[channel.id] ? 'Opted in' : 'Not opted in'}</span></span>
              </label>
            ))}
          </div>
          <p className="mt-4 text-xs text-slate-500">{preferencesLoading ? 'Updating preferences…' : 'No preference is required to use the patient or doctor portal. In-app public information remains available independently.'}</p>
        </section>
      )}

      {session.role === 'patient' && activeTab === 'campaigns' && (
        <section className="mt-6 space-y-3">
          {board.campaigns.length === 0 ? <Empty>No active public-health information is published yet.</Empty> : board.campaigns.map((row) => <article key={row.id} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-lg font-black text-slate-900">{row.title}</h2><span className="text-xs font-bold text-brand-700">{row.language_name || 'English'}</span></div><p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-slate-700">{row.message}</p><p className="mt-3 text-xs text-slate-400">Audience: {row.target_audience} · {row.published_at ? new Date(row.published_at).toLocaleString() : 'Published campaign'}</p></article>)}
        </section>
      )}

      {session.role === 'doctor' && activeTab === 'overview' && (
        <section className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="Assigned tasks" value={board.tasks.length} hint="Tasks assigned to your signed-in doctor account" />
          <Stat label="Open tasks" value={taskOpenCount} />
          <Stat label="Active programmes" value={board.programs.length} />
          <Stat label="Items at reorder threshold" value={reorderCount} hint="Facility stock visibility; not a dispensing record" />
        </section>
      )}

      {session.role === 'doctor' && activeTab === 'tasks' && (
        <section className="mt-6 space-y-3">
          {board.tasks.length === 0 ? <Empty>No population-health follow-up tasks are assigned to your account.</Empty> : board.tasks.map((row) => <article key={row.id} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-xs font-bold uppercase tracking-wide text-brand-700">{row.task_type} · {row.priority}</p><h2 className="mt-1 text-lg font-black text-slate-900">{row.title}</h2><p className="mt-2 text-sm leading-6 text-slate-600">{row.details || 'No additional details.'}</p><p className="mt-2 text-xs text-slate-500">Patient: {row.patient_id || 'General task'} · Due: {row.due_at ? new Date(row.due_at).toLocaleString() : 'Not set'}</p></div><span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-bold text-slate-700">{row.status}</span></div><div className="mt-4 flex flex-wrap gap-2">{['in_progress', 'completed', 'blocked'].map((status) => <button key={status} type="button" onClick={() => void updateTask(row.id, status)} disabled={saving || row.status === status} className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-bold text-slate-700 hover:border-brand-300 disabled:opacity-40">{status.replace('_', ' ')}</button>)}</div></article>)}
        </section>
      )}

      {session.role === 'doctor' && activeTab === 'programmes' && (
        <section className="mt-6 space-y-3">
          {board.programs.length === 0 ? <Empty>No active programmes are assigned for visibility.</Empty> : board.programs.map((row) => <article key={row.id} className="rounded-2xl border border-slate-200 bg-white p-5"><h2 className="font-black text-slate-900">{row.name}</h2><p className="mt-2 text-sm text-slate-600">{row.description || row.target_group || 'Population-health programme'}</p><p className="mt-2 text-xs text-slate-500">{row.region || 'All regions'} · {row.status}</p></article>)}
        </section>
      )}

      {session.role === 'doctor' && activeTab === 'resources' && (
        <section className="mt-6 grid gap-5 lg:grid-cols-2">
          <div className="rounded-2xl border border-slate-200 bg-white p-5"><h2 className="font-black text-slate-900">Facility stock snapshot</h2><div className="mt-4 space-y-2">{board.stock.length === 0 ? <Empty>No stock snapshot available.</Empty> : board.stock.map((row) => <div key={row.id} className="flex justify-between gap-3 rounded-xl bg-slate-50 p-3 text-sm"><span>{row.item_name} · {row.facility_id || 'Facility not set'}</span><strong className={Number(row.quantity_on_hand) <= Number(row.reorder_threshold) ? 'text-red-700' : 'text-slate-800'}>{row.quantity_on_hand} {row.unit}</strong></div>)}</div></div>
          <div className="rounded-2xl border border-slate-200 bg-white p-5"><h2 className="font-black text-slate-900">Aggregate quality metrics</h2><div className="mt-4 space-y-2">{board.metrics.length === 0 ? <Empty>No quality metrics are recorded yet.</Empty> : board.metrics.map((row) => <div key={row.id} className="rounded-xl bg-slate-50 p-3"><p className="font-bold text-slate-800">{row.metric_name}</p><p className="mt-1 text-sm text-slate-600">{row.metric_value} {row.metric_unit || ''}</p><p className="mt-1 text-xs text-slate-400">{row.region || row.facility_id || 'Aggregate metric'}</p></div>)}</div></div>
        </section>
      )}

      {session.role === 'doctor' && activeTab === 'campaigns' && (
        <section className="mt-6 space-y-3">
          {board.campaigns.length === 0 ? <Empty>No active public-health information is available.</Empty> : board.campaigns.map((row) => <article key={row.id} className="rounded-2xl border border-slate-200 bg-white p-5"><h2 className="font-black text-slate-900">{row.title}</h2><p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-slate-700">{row.message}</p></article>)}
        </section>
      )}

      {session.role === 'admin' && activeTab === 'overview' && (
        <section className="mt-6 space-y-5">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label="Programmes" value={board.programs.length} />
            <Stat label="Follow-up tasks" value={board.tasks.length} />
            <Stat label="Active campaigns" value={board.campaigns.filter((row) => row.status === 'active').length} />
            <Stat label="Stock reorder alerts" value={reorderCount} />
          </div>
          <div className="rounded-2xl border border-amber-200 bg-amber-50 p-5 text-sm leading-6 text-amber-950">
            This is an operations workspace, not a national surveillance engine. Metrics are entered manually as aggregate measures; no automated epidemiology, case definitions, outbreak detection or reporting feed is wired.
          </div>
        </section>
      )}

      {session.role === 'admin' && activeTab === 'programmes' && (
        <section className="mt-6 grid gap-5 lg:grid-cols-2">
          <form onSubmit={(event) => { event.preventDefault(); void saveAction({ module: 'program', ...program }, 'Population programme saved.') }} className="rounded-2xl border border-slate-200 bg-white p-5">
            <h2 className="text-lg font-black text-slate-900">Create programme</h2>
            <div className="mt-4 space-y-3">
              <Field label="Programme name"><TextInput value={program.name} onChange={(value) => setProgram((current) => ({ ...current, name: value }))} placeholder="e.g. Maternal follow-up" /></Field>
              <Field label="Target group"><TextInput value={program.targetGroup} onChange={(value) => setProgram((current) => ({ ...current, targetGroup: value }))} placeholder="e.g. Pregnant women" /></Field>
              <Field label="Region"><TextInput value={program.region} onChange={(value) => setProgram((current) => ({ ...current, region: value }))} placeholder="State, LGA or catchment area" /></Field>
              <Field label="Description"><TextArea value={program.description} onChange={(value) => setProgram((current) => ({ ...current, description: value }))} placeholder="Programme objective and operating model" /></Field>
              <Field label="Status"><select value={program.status} onChange={(event) => setProgram((current) => ({ ...current, status: event.target.value }))} className="mt-2 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm"><option value="planned">Planned</option><option value="active">Active</option><option value="paused">Paused</option><option value="completed">Completed</option></select></Field>
            </div>
            <button type="submit" disabled={saving || !program.name.trim()} className="mt-4 w-full rounded-xl bg-brand-700 px-4 py-3 text-sm font-bold text-white disabled:opacity-50">Save programme</button>
          </form>
          <div className="space-y-3">{board.programs.length === 0 ? <Empty>No programmes are registered.</Empty> : board.programs.map((row) => <article key={row.id} className="rounded-2xl border border-slate-200 bg-white p-4"><div className="flex justify-between gap-2"><h3 className="font-bold text-slate-900">{row.name}</h3><span className="text-xs font-bold text-brand-700">{row.status}</span></div><p className="mt-2 text-sm text-slate-600">{row.description || row.target_group}</p><p className="mt-2 text-xs text-slate-400">{row.program_code} · {row.region}</p></article>)}</div>
        </section>
      )}

      {session.role === 'admin' && activeTab === 'tasks' && (
        <section className="mt-6 grid gap-5 lg:grid-cols-2">
          <form onSubmit={(event) => { event.preventDefault(); void saveAction({ module: 'task', ...task }, 'Follow-up task created.') }} className="rounded-2xl border border-slate-200 bg-white p-5">
            <h2 className="text-lg font-black text-slate-900">Create follow-up task</h2>
            <div className="mt-4 space-y-3">
              <Field label="Task title"><TextInput value={task.title} onChange={(value) => setTask((current) => ({ ...current, title: value }))} /></Field>
              <Field label="Linked programme"><select value={task.programId} onChange={(event) => setTask((current) => ({ ...current, programId: event.target.value }))} className="mt-2 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm"><option value="">No programme</option>{board.programs.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select></Field>
              <Field label="Patient ID (optional)"><TextInput value={task.patientId} onChange={(value) => setTask((current) => ({ ...current, patientId: value }))} placeholder="Link to patient record" /></Field>
              <Field label="Assign to doctor ID"><TextInput value={task.assignedTo} onChange={(value) => setTask((current) => ({ ...current, assignedTo: value }))} placeholder="Existing doctor account ID" /></Field>
              <Field label="Facility ID"><TextInput value={task.assignedFacility} onChange={(value) => setTask((current) => ({ ...current, assignedFacility: value }))} /></Field>
              <Field label="Details"><TextArea value={task.details} onChange={(value) => setTask((current) => ({ ...current, details: value }))} /></Field>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Priority"><select value={task.priority} onChange={(event) => setTask((current) => ({ ...current, priority: event.target.value }))} className="mt-2 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm"><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option><option value="urgent">Urgent</option></select></Field>
                <Field label="Due date"><TextInput type="datetime-local" value={task.dueAt} onChange={(value) => setTask((current) => ({ ...current, dueAt: value }))} /></Field>
              </div>
            </div>
            <button type="submit" disabled={saving || !task.title.trim()} className="mt-4 w-full rounded-xl bg-brand-700 px-4 py-3 text-sm font-bold text-white disabled:opacity-50">Assign task</button>
          </form>
          <div className="space-y-3">{board.tasks.length === 0 ? <Empty>No follow-up tasks created yet.</Empty> : board.tasks.map((row) => <article key={row.id} className="rounded-2xl border border-slate-200 bg-white p-4"><div className="flex justify-between gap-3"><h3 className="font-bold text-slate-900">{row.title}</h3><span className="text-xs font-bold text-slate-500">{row.status}</span></div><p className="mt-2 text-sm text-slate-600">{row.details}</p><p className="mt-2 text-xs text-slate-400">Patient: {row.patient_id || '—'} · Doctor: {row.assigned_to || 'Unassigned'} · {row.priority}</p></article>)}</div>
        </section>
      )}

      {session.role === 'admin' && activeTab === 'campaigns' && (
        <section className="mt-6 grid gap-5 lg:grid-cols-2">
          <form onSubmit={(event) => { event.preventDefault(); void saveAction({ module: 'campaign', ...campaign }, 'Campaign configuration saved. External delivery is queued only when requested and recipients have consented.') }} className="rounded-2xl border border-slate-200 bg-white p-5">
            <h2 className="text-lg font-black text-slate-900">Create health campaign</h2>
            <p className="mt-1 text-sm leading-6 text-slate-500">Only send general public-health content. Do not include diagnoses, patient identifiers, medication details or other health-record information. External channels require provider credentials and recipient opt-in.</p>
            <div className="mt-4 space-y-3">
              <Field label="Title"><TextInput value={campaign.title} onChange={(value) => setCampaign((current) => ({ ...current, title: value }))} /></Field>
              <Field label="Message"><TextArea value={campaign.message} onChange={(value) => setCampaign((current) => ({ ...current, message: value }))} rows={5} /></Field>
              <Field label="Language"><TextInput value={campaign.languageName} onChange={(value) => setCampaign((current) => ({ ...current, languageName: value }))} /></Field>
              <Field label="Target audience"><select value={campaign.targetAudience} onChange={(event) => setCampaign((current) => ({ ...current, targetAudience: event.target.value }))} className="mt-2 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm"><option value="general_public">Patients and doctors who opted in</option><option value="patients">Patients who opted in</option><option value="doctors">Doctors who opted in</option></select></Field>
              <fieldset className="rounded-xl border border-slate-200 p-3">
                <legend className="px-1 text-sm font-bold text-slate-700">Delivery channels</legend>
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  {[
                    { id: 'in_app', label: 'In-app campaign' },
                    { id: 'sms', label: 'SMS (Termii)' },
                    { id: 'whatsapp', label: 'WhatsApp template (Termii)' },
                    { id: 'email', label: 'Email (SMTP)' },
                  ].map((channel) => (
                    <label key={channel.id} className="flex items-center gap-2 rounded-lg bg-slate-50 p-3 text-sm font-semibold text-slate-700">
                      <input type="checkbox" checked={campaign.deliveryChannels.includes(channel.id)} onChange={(event) => setCampaign((current) => ({ ...current, deliveryChannels: event.target.checked ? [...current.deliveryChannels, channel.id] : current.deliveryChannels.filter((value) => value !== channel.id) }))} />
                      {channel.label}
                    </label>
                  ))}
                </div>
              </fieldset>
              <Field label="Status"><select value={campaign.status} onChange={(event) => setCampaign((current) => ({ ...current, status: event.target.value }))} className="mt-2 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm"><option value="draft">Save as draft</option><option value="active">Publish campaign</option></select></Field>
            </div>
            <button type="submit" disabled={saving || !campaign.title.trim() || !campaign.message.trim() || campaign.deliveryChannels.length === 0} className="mt-4 w-full rounded-xl bg-brand-700 px-4 py-3 text-sm font-bold text-white disabled:opacity-50">Save campaign configuration</button>
          </form>
          <div className="space-y-3">
            {board.campaigns.length === 0 ? <Empty>No campaign messages created yet.</Empty> : board.campaigns.map((row) => {
              const channels = Array.isArray(row.metadata?.deliveryChannels) ? row.metadata.deliveryChannels : String(row.channel || '').split(',')
              const hasExternal = channels.some((channel) => ['sms', 'whatsapp', 'email'].includes(channel))
              const result = deliveryResults[row.id]
              return <article key={row.id} className="rounded-2xl border border-slate-200 bg-white p-4">
                <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-bold text-slate-900">{row.title}</h3><span className="text-xs font-bold text-slate-500">{row.status}</span></div>
                <p className="mt-2 whitespace-pre-wrap text-sm text-slate-600">{row.message}</p>
                <p className="mt-2 text-xs text-slate-400">{row.language_name} · {row.target_audience} · Channels: {channels.join(', ')}</p>
                {hasExternal && <button type="button" onClick={() => void dispatchCampaign(row)} disabled={dispatchingCampaignId === row.id || row.status !== 'active'} className="mt-3 rounded-lg bg-brand-700 px-4 py-2 text-xs font-bold text-white disabled:opacity-40">{dispatchingCampaignId === row.id ? 'Dispatching…' : 'Dispatch external channels'}</button>}
                {result && <p className="mt-2 rounded-lg bg-slate-50 p-3 text-xs leading-5 text-slate-700">Last batch: {result.sent} accepted · {result.failed} failed · {result.skipped} skipped · {result.pending} queued. “Sent” means provider acceptance, not confirmed delivery.</p>}
              </article>
            })}
          </div>
        </section>
      )}

      {session.role === 'admin' && activeTab === 'stock' && (
        <section className="mt-6 grid gap-5 lg:grid-cols-2">
          <form onSubmit={(event) => { event.preventDefault(); void saveAction({ module: 'stock', ...stock, quantityOnHand: Number(stock.quantityOnHand), reorderThreshold: Number(stock.reorderThreshold) }, 'Stock count saved.') }} className="rounded-2xl border border-slate-200 bg-white p-5">
            <h2 className="text-lg font-black text-slate-900">Update stock snapshot</h2>
            <p className="mt-1 text-sm text-slate-500">This is a stock-count and reorder-threshold register, not a purchase-order or dispensing system.</p>
            <div className="mt-4 space-y-3">
              <Field label="Facility ID"><TextInput value={stock.facilityId} onChange={(value) => setStock((current) => ({ ...current, facilityId: value }))} /></Field>
              <Field label="Item name"><TextInput value={stock.itemName} onChange={(value) => setStock((current) => ({ ...current, itemName: value }))} /></Field>
              <Field label="Unit"><TextInput value={stock.unit} onChange={(value) => setStock((current) => ({ ...current, unit: value }))} /></Field>
              <div className="grid gap-3 sm:grid-cols-2"><Field label="Quantity on hand"><TextInput type="number" value={stock.quantityOnHand} onChange={(value) => setStock((current) => ({ ...current, quantityOnHand: value }))} /></Field><Field label="Reorder threshold"><TextInput type="number" value={stock.reorderThreshold} onChange={(value) => setStock((current) => ({ ...current, reorderThreshold: value }))} /></Field></div>
              <Field label="Expiry date"><TextInput type="date" value={stock.expiresAt} onChange={(value) => setStock((current) => ({ ...current, expiresAt: value }))} /></Field>
            </div>
            <button type="submit" disabled={saving || !stock.itemName.trim()} className="mt-4 w-full rounded-xl bg-brand-700 px-4 py-3 text-sm font-bold text-white disabled:opacity-50">Save stock count</button>
          </form>
          <div className="space-y-3">{board.stock.length === 0 ? <Empty>No stock has been recorded.</Empty> : board.stock.map((row) => <article key={row.id} className="rounded-2xl border border-slate-200 bg-white p-4"><div className="flex justify-between gap-2"><h3 className="font-bold text-slate-900">{row.item_name}</h3><span className={Number(row.quantity_on_hand) <= Number(row.reorder_threshold) ? 'text-xs font-black text-red-700' : 'text-xs font-bold text-emerald-700'}>{Number(row.quantity_on_hand) <= Number(row.reorder_threshold) ? 'REORDER' : 'AVAILABLE'}</span></div><p className="mt-2 text-sm text-slate-600">{row.quantity_on_hand} {row.unit} · Threshold {row.reorder_threshold} · {row.facility_id || 'No facility'}</p></article>)}</div>
        </section>
      )}

      {session.role === 'admin' && activeTab === 'metrics' && (
        <section className="mt-6 grid gap-5 lg:grid-cols-2">
          <form onSubmit={(event) => { event.preventDefault(); void saveAction({ module: 'metric', ...metric, metricValue: Number(metric.metricValue) }, 'Aggregate metric saved.') }} className="rounded-2xl border border-slate-200 bg-white p-5">
            <h2 className="text-lg font-black text-slate-900">Record an aggregate metric</h2>
            <p className="mt-1 text-sm text-slate-500">Do not enter names, phone numbers, patient IDs or other directly identifying information in aggregate metric fields.</p>
            <div className="mt-4 space-y-3">
              <Field label="Metric name"><TextInput value={metric.metricName} onChange={(value) => setMetric((current) => ({ ...current, metricName: value }))} /></Field>
              <Field label="Metric key"><TextInput value={metric.metricKey} onChange={(value) => setMetric((current) => ({ ...current, metricKey: value }))} placeholder="Optional stable key" /></Field>
              <div className="grid gap-3 sm:grid-cols-2"><Field label="Value"><TextInput type="number" value={metric.metricValue} onChange={(value) => setMetric((current) => ({ ...current, metricValue: value }))} /></Field><Field label="Unit"><TextInput value={metric.metricUnit} onChange={(value) => setMetric((current) => ({ ...current, metricUnit: value }))} /></Field></div>
              <Field label="Region"><TextInput value={metric.region} onChange={(value) => setMetric((current) => ({ ...current, region: value }))} /></Field>
              <Field label="Facility ID (optional)"><TextInput value={metric.facilityId} onChange={(value) => setMetric((current) => ({ ...current, facilityId: value }))} /></Field>
            </div>
            <button type="submit" disabled={saving || !metric.metricName.trim() || metric.metricValue === ''} className="mt-4 w-full rounded-xl bg-brand-700 px-4 py-3 text-sm font-bold text-white disabled:opacity-50">Save metric</button>
          </form>
          <div className="space-y-3">{board.metrics.length === 0 ? <Empty>No aggregate metrics recorded.</Empty> : board.metrics.map((row) => <article key={row.id} className="rounded-2xl border border-slate-200 bg-white p-4"><h3 className="font-bold text-slate-900">{row.metric_name}</h3><p className="mt-2 text-2xl font-black text-slate-900">{row.metric_value} {row.metric_unit || ''}</p><p className="mt-1 text-xs text-slate-500">{row.region || row.facility_id || 'All regions'}</p></article>)}</div>
        </section>
      )}

      {session.role === 'admin' && activeTab === 'governance' && (
        <section className="mt-6 space-y-5">
          <div className="grid gap-5 lg:grid-cols-2">
            <form onSubmit={(event) => { event.preventDefault(); void saveAction({ module: 'permission', ...permission }, 'Permission catalogue entry saved.') }} className="rounded-2xl border border-slate-200 bg-white p-5">
              <h2 className="text-lg font-black text-slate-900">Permission catalogue</h2>
              <p className="mt-1 text-sm text-slate-500">Catalogue entries are stored for governance. The platform has not yet switched every route to a central permission-policy engine.</p>
              <div className="mt-4 space-y-3">
                <Field label="Role"><TextInput value={permission.roleName} onChange={(value) => setPermission((current) => ({ ...current, roleName: value }))} /></Field>
                <Field label="Permission key"><TextInput value={permission.permissionKey} onChange={(value) => setPermission((current) => ({ ...current, permissionKey: value }))} placeholder="e.g. patient.chart.read" /></Field>
                <Field label="Scope"><TextInput value={permission.permissionScope} onChange={(value) => setPermission((current) => ({ ...current, permissionScope: value }))} /></Field>
                <label className="flex items-center gap-2 text-sm font-semibold text-slate-700"><input type="checkbox" checked={permission.allowed} onChange={(event) => setPermission((current) => ({ ...current, allowed: event.target.checked }))} /> Allowed in catalogue</label>
                <Field label="Description"><TextArea value={permission.description} onChange={(value) => setPermission((current) => ({ ...current, description: value }))} /></Field>
              </div>
              <button type="submit" disabled={saving || !permission.permissionKey.trim()} className="mt-4 w-full rounded-xl bg-brand-700 px-4 py-3 text-sm font-bold text-white disabled:opacity-50">Save permission entry</button>
            </form>
            <div className="rounded-2xl border border-amber-200 bg-amber-50 p-5 text-sm leading-6 text-amber-950">
              <h2 className="font-black">Security controls that remain unfinished</h2>
              <p className="mt-2">Admin MFA challenge and verification are not implemented. This page records audit rows and access events; it does not enforce multi-factor authentication. Do not treat this as a security certification.</p>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5">
            <h2 className="text-lg font-black text-slate-900">Patient data requests</h2>
            <div className="mt-4 space-y-3">{board.dataRequests.length === 0 ? <Empty>No patient data requests are waiting.</Empty> : board.dataRequests.map((row) => <article key={row.id} className="rounded-xl bg-slate-50 p-4"><div className="flex flex-wrap items-center justify-between gap-2"><div><p className="font-bold text-slate-900">{row.request_type} · {row.request_code}</p><p className="mt-1 text-xs text-slate-500">Patient {row.patient_id || row.patient_code || '—'} · {row.status}</p></div><div className="flex flex-wrap gap-2">{[['in_review','Start review'],['completed','Mark completed'],['rejected','Reject']].map(([status,label]) => <button key={status} type="button" onClick={() => void reviewRequest(row.id,status)} disabled={saving} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-700 disabled:opacity-50">{label}</button>)}</div></div><textarea value={reviewNotes[row.id] || ''} onChange={(event) => setReviewNotes((current) => ({ ...current, [row.id]: event.target.value }))} rows={2} placeholder="Review note or response" className="mt-3 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm" /></article>)}</div>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-5">
            <h2 className="text-lg font-black text-slate-900">Consent and access audit trail</h2>
            <p className="mt-1 text-sm text-slate-500">Latest recorded events; access visibility depends on successful server audit writes.</p>
            <div className="mt-4 grid gap-5 lg:grid-cols-2">
              <div><h3 className="font-bold text-slate-800">Consent history ({board.consentHistory.length})</h3><div className="mt-2 space-y-2">{board.consentHistory.slice(0,10).map((row) => <p key={row.id} className="rounded-lg bg-slate-50 p-3 text-xs text-slate-600">{row.patient_id} · {row.consent_type} · {row.consent_status}</p>)}</div></div>
              <div><h3 className="font-bold text-slate-800">Record access ({board.fileAccessEvents.length})</h3><div className="mt-2 space-y-2">{board.fileAccessEvents.slice(0,10).map((row) => <p key={row.id} className="rounded-lg bg-slate-50 p-3 text-xs text-slate-600">{row.actor_type}:{row.actor_id} → {row.patient_id} · {row.action_name}</p>)}</div></div>
            </div>
            <p className="mt-4 text-xs text-slate-500">MFA audit records: {board.securitySteps.length}. This is an audit register only, not proof that MFA is enforced.</p>
          </div>
        </section>
      )}

      {session.role === 'admin' && activeTab === 'tasks' && <p className="sr-only">Manage programme tasks.</p>}
      {session.role === 'doctor' && activeTab === 'overview' && <p className="mt-5 text-sm text-slate-500">Use My assigned tasks to update only the work assigned to your signed-in account.</p>}
      {session.role === 'patient' && activeTab === 'overview' && <p className="mt-5 text-sm text-slate-500">Choose My data rights to request access, export, correction or erasure review.</p>}

      {!session.role && <div className="mt-6 rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-600">Sign in to a patient, doctor or platform-admin account. Population Health does not accept anonymous patient identifiers.</div>}
      <p className="mt-8 text-xs leading-5 text-slate-400">Population health operations are connected to persistent Supabase tables through the authenticated server API. Public-health campaign delivery, automatic outbreak detection and direct record export/erasure execution are not implemented.</p>
    </main>
  )
}
