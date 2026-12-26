import { useEffect, useMemo, useState } from 'react'
import { apiFetch } from '../lib/apiFetch'

function SupportStaffInbox() {
  const [staff, setStaff] = useState(null)
  const [tickets, setTickets] = useState([])
  const [selectedId, setSelectedId] = useState('')
  const [messages, setMessages] = useState([])
  const [reply, setReply] = useState('')
  const [status, setStatus] = useState('all')
  const [notes, setNotes] = useState('')
  const [loading, setLoading] = useState(true)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const selected = useMemo(() => tickets.find((ticket) => ticket.id === selectedId) || null, [tickets, selectedId])

  const loadTickets = async (nextStatus = status) => {
    setLoading(true)
    setError('')
    try {
      const query = nextStatus === 'all' ? '' : `&status=${encodeURIComponent(nextStatus)}`
      const response = await apiFetch(`/api/support/tickets?module=staff-tickets${query}`)
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || 'Could not load assigned requests.')
      setStaff({ email: data.staffEmail })
      setTickets(data.tickets || [])
      setSelectedId((current) => (data.tickets || []).some((ticket) => ticket.id === current) ? current : (data.tickets || [])[0]?.id || '')
    } catch (err) {
      setError(err.message || 'Could not load assigned requests.')
    } finally {
      setLoading(false)
    }
  }

  const loadMessages = async (caseId) => {
    if (!caseId) return setMessages([])
    try {
      const response = await apiFetch(`/api/support/messages?caseId=${encodeURIComponent(caseId)}&staff=1`)
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || 'Could not load case conversation.')
      setMessages(data.messages || [])
    } catch (err) {
      setError(err.message || 'Could not load case conversation.')
    }
  }

  useEffect(() => {
    let active = true
    const initialize = async () => {
      setLoading(true)
      const params = new URLSearchParams(window.location.search)
      const token = params.get('token')
      try {
        if (token) {
          const response = await apiFetch('/api/support/tickets?module=staff-session', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token }),
          })
          const data = await response.json().catch(() => ({}))
          if (!response.ok) throw new Error(data.error || 'Staff access link could not be verified.')
          window.history.replaceState({}, '', '/support/staff')
          if (active) setStaff(data.staff || null)
        } else {
          const response = await apiFetch('/api/support/tickets?module=staff-session')
          const data = await response.json().catch(() => ({}))
          if (!response.ok) throw new Error('Open the secure assignment link sent to your work email.')
          if (active) setStaff(data.staff || null)
        }
        if (active) await loadTickets('all')
      } catch (err) {
        if (active) setError(err.message || 'Staff sign-in failed.')
      } finally {
        if (active) setLoading(false)
      }
    }
    void initialize()
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!selectedId) {
      setMessages([])
      setNotes('')
      return
    }
    const ticket = tickets.find((item) => item.id === selectedId)
    setNotes(ticket?.notes || '')
    void loadMessages(selectedId)
  }, [selectedId])

  const sendReply = async (event) => {
    event.preventDefault()
    if (!selected || !reply.trim()) return
    setSending(true)
    setError('')
    setNotice('')
    try {
      const response = await apiFetch('/api/support/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ caseId: selected.id, message: reply.trim(), senderType: 'staff', emailUser: true }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || 'Reply could not be sent.')
      setReply('')
      setNotice(data.emailResult?.sent ? 'Reply saved and customer email sent.' : 'Reply saved. Customer email delivery is not configured.')
      await loadMessages(selected.id)
    } catch (err) {
      setError(err.message || 'Reply could not be sent.')
    } finally {
      setSending(false)
    }
  }

  const saveTicket = async () => {
    if (!selected) return
    setSending(true)
    setError('')
    setNotice('')
    try {
      const response = await apiFetch('/api/support/tickets?module=staff-tickets', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ caseId: selected.id, status: selected.status || 'open', notes }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || 'Case could not be updated.')
      setTickets((current) => current.map((item) => item.id === selected.id ? data.ticket : item))
      setNotice('Case updated.')
    } catch (err) {
      setError(err.message || 'Case could not be updated.')
    } finally {
      setSending(false)
    }
  }

  const logout = async () => {
    await apiFetch('/api/support/tickets?module=staff-session', { method: 'DELETE' }).catch(() => null)
    setStaff(null)
    setTickets([])
    setSelectedId('')
    setMessages([])
    setError('You have signed out. Reopen the assignment link from your work email to sign in again.')
  }

  return (
    <main className="mx-auto max-w-7xl px-4 py-8 sm:px-8">
      <section className="rounded-[2rem] bg-slate-950 p-7 text-white shadow-xl">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-black uppercase tracking-[0.2em] text-cyan-200">Secure assigned inbox</p>
            <h1 className="mt-3 text-3xl font-black">Support staff workspace</h1>
            <p className="mt-2 text-sm text-slate-300">{staff?.email || 'Verifying staff access…'}</p>
          </div>
          {staff?.email && <button type="button" onClick={logout} className="rounded-xl border border-white/20 px-4 py-2 text-sm font-bold text-white hover:bg-white/10">Sign out</button>}
        </div>
      </section>

      {error && <p className="mt-5 rounded-2xl bg-red-50 p-4 text-sm font-semibold text-red-700">{error}</p>}
      {notice && <p className="mt-5 rounded-2xl bg-emerald-50 p-4 text-sm font-semibold text-emerald-700">{notice}</p>}

      {staff?.email && (
        <div className="mt-6 grid gap-6 lg:grid-cols-[0.85fr_1.15fr]">
          <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex items-center justify-between gap-3">
              <h2 className="font-black text-slate-900">Assigned to me</h2>
              <button type="button" onClick={() => loadTickets(status)} className="rounded-xl bg-slate-100 px-3 py-2 text-xs font-bold text-slate-700">Refresh</button>
            </div>
            <select value={status} onChange={(event) => { setStatus(event.target.value); void loadTickets(event.target.value) }} className="mt-4 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm">
              <option value="all">All statuses</option><option value="assigned">Assigned</option><option value="open">Open</option><option value="new">New</option><option value="closed">Closed</option>
            </select>
            <div className="mt-4 space-y-3">
              {loading && <p className="rounded-2xl bg-slate-50 p-4 text-sm text-slate-500">Loading assigned requests…</p>}
              {!loading && tickets.length === 0 && <p className="rounded-2xl bg-slate-50 p-4 text-sm text-slate-500">No requests are currently assigned to this email.</p>}
              {tickets.map((ticket) => (
                <button key={ticket.id} type="button" onClick={() => setSelectedId(ticket.id)} className={`w-full rounded-2xl border p-4 text-left ${selectedId === ticket.id ? 'border-brand-300 bg-brand-50' : 'border-slate-200 bg-slate-50'}`}>
                  <p className="text-xs font-bold text-slate-500">{ticket.id}</p>
                  <p className="mt-1 font-bold text-slate-900">{ticket.subject || 'Support request'}</p>
                  <p className="mt-1 text-xs text-slate-600">{ticket.full_name} · {ticket.email}</p>
                  <span className="mt-2 inline-flex rounded-full bg-white px-2.5 py-1 text-xs font-bold text-brand-700">{ticket.status || 'new'}</span>
                </button>
              ))}
            </div>
          </section>

          <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
            {!selected ? <p className="text-sm text-slate-500">Choose an assigned request to review it.</p> : (
              <>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-xs font-bold text-slate-500">{selected.id}</p>
                    <h2 className="mt-1 text-2xl font-black text-slate-900">{selected.subject || 'Support request'}</h2>
                    <p className="mt-1 text-sm text-slate-600">{selected.full_name} · {selected.email}</p>
                  </div>
                  <select value={selected.status || 'assigned'} onChange={(event) => setTickets((current) => current.map((item) => item.id === selected.id ? { ...item, status: event.target.value } : item))} className="rounded-xl border border-slate-200 px-3 py-2 text-sm"><option>assigned</option><option>open</option><option>closed</option></select>
                </div>
                <div className="mt-4 whitespace-pre-wrap rounded-2xl bg-slate-50 p-4 text-sm leading-7 text-slate-700">{selected.complaint || 'No request details.'}</div>
                <div className="mt-4 space-y-2">
                  <p className="text-sm font-bold text-slate-900">Uploaded documents</p>
                  {(selected.support_files || []).length === 0 && <p className="text-sm text-slate-500">No attachments.</p>}
                  {(selected.support_files || []).map((file) => <div key={file.id} className="flex items-center justify-between gap-3 rounded-xl bg-slate-50 p-3 text-sm"><span className="truncate">{file.file_name}</span>{file.file_url && <a className="font-bold text-brand-700" href={file.file_url} target="_blank" rel="noreferrer">Open</a>}</div>)}
                </div>
                <label className="mt-4 block text-sm font-bold text-slate-700">Internal notes<textarea rows={4} value={notes} onChange={(event) => setNotes(event.target.value)} className="mt-2 w-full resize-y rounded-xl border border-slate-200 p-3" /></label>
                <button type="button" onClick={saveTicket} disabled={sending} className="mt-3 rounded-xl bg-slate-900 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">{sending ? 'Saving…' : 'Save case'}</button>
                <div className="mt-6 border-t border-slate-200 pt-5">
                  <h3 className="font-black text-slate-900">Conversation</h3>
                  <div className="mt-3 max-h-64 space-y-2 overflow-y-auto">
                    {messages.map((item) => <div key={item.id} className={`rounded-xl p-3 text-sm ${item.sender_type === 'staff' ? 'ml-8 bg-brand-50' : 'mr-8 bg-slate-50'}`}><p className="font-bold">{item.sender_type === 'staff' ? 'You' : 'Customer'}</p><p className="mt-1 whitespace-pre-wrap">{item.message}</p><p className="mt-1 text-[11px] text-slate-400">{item.created_at ? new Date(item.created_at).toLocaleString() : ''}</p></div>)}
                  </div>
                  <form onSubmit={sendReply} className="mt-4">
                    <textarea rows={4} value={reply} onChange={(event) => setReply(event.target.value)} className="w-full resize-y rounded-xl border border-slate-200 p-3" placeholder="Write a reply to the customer…" />
                    <button type="submit" disabled={sending || !reply.trim()} className="mt-3 rounded-xl bg-brand-700 px-4 py-3 text-sm font-bold text-white disabled:opacity-50">{sending ? 'Sending…' : 'Send reply'}</button>
                  </form>
                </div>
              </>
            )}
          </section>
        </div>
      )}
    </main>
  )
}

export default SupportStaffInbox
