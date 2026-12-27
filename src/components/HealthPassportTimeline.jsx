import { useMemo, useState } from 'react'
import { CalendarDays, ChevronRight, Clock3, Search } from 'lucide-react'

const FILTERS = [
  { id: 'all', label: 'All activity' },
  { id: 'visits', label: 'Visits' },
  { id: 'medication', label: 'Medication' },
  { id: 'diagnostics', label: 'Diagnostics' },
  { id: 'care', label: 'Care & follow-up' },
  { id: 'other', label: 'Other records' },
]

const CATEGORY_STYLES = {
  visits: { label: 'Visit', dot: 'bg-sky-500', chip: 'bg-sky-50 text-sky-700' },
  medication: { label: 'Medication', dot: 'bg-violet-500', chip: 'bg-violet-50 text-violet-700' },
  diagnostics: { label: 'Diagnostic', dot: 'bg-amber-500', chip: 'bg-amber-50 text-amber-800' },
  care: { label: 'Care activity', dot: 'bg-emerald-500', chip: 'bg-emerald-50 text-emerald-700' },
  other: { label: 'Record', dot: 'bg-slate-400', chip: 'bg-slate-100 text-slate-700' },
}

function eventCategory(event) {
  const value = String((event.type || '') + ' ' + (event.event_type || '') + ' ' + (event.title || '')).toLowerCase()
  if (/medicat|prescri|pharma|drug/.test(value)) return 'medication'
  if (/lab|diagnos|test result|imaging|patholog|investigat/.test(value)) return 'diagnostics'
  if (/visit|consult|appointment|encounter/.test(value)) return 'visits'
  if (/care|follow.?up|triage|consent|task|referral|vital/.test(value)) return 'care'
  return 'other'
}

function readDate(event) {
  const value = event.at || event.event_at || event.created_at || event.updated_at
  const time = value ? new Date(value).getTime() : Number.NaN
  return Number.isFinite(time) ? time : null
}

function formatDate(value, includeTime = false) {
  if (!value) return 'Date unavailable'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'Date unavailable'
  const options = includeTime
    ? { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }
    : { day: '2-digit', month: 'short', year: 'numeric' }
  return new Intl.DateTimeFormat('en-GB', options).format(date)
}

export default function HealthPassportTimeline({ events = [], loading = false, warnings = [] }) {
  const [activeFilter, setActiveFilter] = useState('all')
  const [activeYear, setActiveYear] = useState('all')
  const [selectedKey, setSelectedKey] = useState('')
  const [search, setSearch] = useState('')

  const entries = useMemo(() => (Array.isArray(events) ? events : [])
    .map((event, index) => ({
      ...event,
      _key: String(event.type || event.event_type || 'record') + ':' + String(event.id || event.source_id || index) + ':' + index,
      _time: readDate(event),
      _category: eventCategory(event),
    }))
    .sort((a, b) => (b._time || 0) - (a._time || 0)), [events])

  const years = useMemo(() => [...new Set(entries.filter((event) => event._time).map((event) => new Date(event._time).getFullYear()))].sort((a, b) => b - a), [entries])
  const filtered = useMemo(() => entries.filter((event) => {
    const categoryMatch = activeFilter === 'all' || event._category === activeFilter
    const yearMatch = activeYear === 'all' || (event._time && String(new Date(event._time).getFullYear()) === activeYear)
    const query = search.trim().toLowerCase()
    const searchMatch = !query || [event.title, event.summary, event.type, event.event_type].some((part) => String(part || '').toLowerCase().includes(query))
    return categoryMatch && yearMatch && searchMatch
  }), [entries, activeFilter, activeYear, search])
  const selected = filtered.find((event) => event._key === selectedKey) || filtered[0] || null
  const latest = entries[0]
  const categoryCounts = useMemo(() => FILTERS.reduce((counts, filter) => {
    counts[filter.id] = filter.id === 'all' ? entries.length : entries.filter((event) => event._category === filter.id).length
    return counts
  }, {}), [entries])

  return (
    <section className="min-w-0 rounded-[1.75rem] border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
      <div className="flex flex-col justify-between gap-4 xl:flex-row xl:items-start">
        <div className="min-w-0">
          <p className="text-[10px] font-extrabold uppercase tracking-[0.2em] text-brand-700">Longitudinal patient record</p>
          <h2 className="mt-1 text-xl font-black tracking-tight text-slate-950 sm:text-2xl">Clinical chronology</h2>
          <p className="mt-1 max-w-2xl text-sm leading-6 text-slate-500">A connected view of visits, treatments, diagnostics and care activity, ordered by clinical time.</p>
        </div>
        <label className="relative block w-full xl:max-w-[260px]">
          <span className="sr-only">Search clinical timeline</span>
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Find a record…"
            className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2.5 pl-9 pr-3 text-sm outline-none transition focus:border-brand-400 focus:bg-white focus:ring-2 focus:ring-brand-100"
          />
        </label>
      </div>

      <div className="mt-5 grid grid-cols-3 gap-2 sm:gap-3">
        <div className="rounded-2xl bg-slate-50 p-3 sm:p-4">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Record entries</p>
          <p className="mt-1 text-xl font-black tabular-nums text-slate-950">{entries.length}</p>
        </div>
        <div className="rounded-2xl bg-slate-50 p-3 sm:p-4">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Years covered</p>
          <p className="mt-1 text-xl font-black tabular-nums text-slate-950">{years.length || '—'}</p>
        </div>
        <div className="rounded-2xl bg-slate-50 p-3 sm:p-4">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Latest activity</p>
          <p className="mt-1 truncate text-sm font-extrabold text-slate-950">{latest ? formatDate(latest.at || latest.event_at || latest.created_at) : '—'}</p>
        </div>
      </div>

      <div className="mt-5 space-y-3">
        <div className="flex gap-2 overflow-x-auto pb-1" role="group" aria-label="Filter clinical records by type">
          {FILTERS.filter((filter) => filter.id === 'all' || categoryCounts[filter.id] > 0).map((filter) => (
            <button
              key={filter.id}
              type="button"
              aria-pressed={activeFilter === filter.id}
              onClick={() => setActiveFilter(filter.id)}
              className={(activeFilter === filter.id
                ? 'border-slate-900 bg-slate-900 text-white'
                : 'border-slate-200 bg-white text-slate-600 hover:border-slate-400 hover:text-slate-900') +
                ' shrink-0 rounded-full border px-3 py-2 text-xs font-bold transition'}
            >
              {filter.label} <span className="ml-1 opacity-70">{categoryCounts[filter.id]}</span>
            </button>
          ))}
        </div>
        {years.length > 0 && (
          <div className="flex items-center gap-2 overflow-x-auto pb-1" role="group" aria-label="Filter clinical records by year">
            <CalendarDays className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
            <button type="button" aria-pressed={activeYear === 'all'} onClick={() => setActiveYear('all')} className={(activeYear === 'all' ? 'bg-brand-50 text-brand-800' : 'text-slate-500 hover:bg-slate-100') + ' shrink-0 rounded-lg px-3 py-1.5 text-xs font-bold'}>All years</button>
            {years.map((year) => (
              <button key={year} type="button" aria-pressed={activeYear === String(year)} onClick={() => setActiveYear(String(year))} className={(activeYear === String(year) ? 'bg-brand-50 text-brand-800' : 'text-slate-500 hover:bg-slate-100') + ' shrink-0 rounded-lg px-3 py-1.5 text-xs font-bold'}>{year}</button>
            ))}
          </div>
        )}
      </div>

      {warnings.length > 0 && (
        <p className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs leading-5 text-amber-800">
          Some record sources are not available yet. An administrator may need to complete the database setup.
        </p>
      )}

      <div className="mt-5 grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1.35fr)_minmax(270px,0.75fr)]">
        <section className="min-w-0 rounded-2xl border border-slate-200 bg-slate-50/80 p-3 sm:p-4" aria-label="Timeline entries">
          <div className="mb-3 flex items-center justify-between gap-3">
            <p className="text-xs font-extrabold uppercase tracking-wider text-slate-500">Chronological stream</p>
            <p className="text-[11px] font-medium text-slate-400">{filtered.length} shown · scroll horizontally</p>
          </div>
          {loading && entries.length === 0 ? (
            <div className="flex min-h-[230px] items-center justify-center text-sm font-semibold text-slate-500">Loading clinical history…</div>
          ) : filtered.length === 0 ? (
            <div className="flex min-h-[230px] items-center justify-center rounded-xl border border-dashed border-slate-300 bg-white px-5 text-center text-sm text-slate-500">
              {entries.length === 0 ? 'No Health Passport activity has been recorded yet.' : 'No records match the selected filters.'}
            </div>
          ) : (
            <div className="flex snap-x snap-mandatory gap-3 overflow-x-auto pb-2">
              {filtered.map((event) => {
                const style = CATEGORY_STYLES[event._category]
                const active = selected && selected._key === event._key
                return (
                  <button
                    key={event._key}
                    type="button"
                    aria-pressed={Boolean(active)}
                    onClick={() => setSelectedKey(event._key)}
                    className={(active
                      ? 'border-slate-900 shadow-md ring-1 ring-slate-900'
                      : 'border-slate-200 hover:border-slate-400 hover:shadow-sm') +
                      ' relative flex min-h-[190px] w-[255px] shrink-0 snap-start flex-col rounded-xl border bg-white p-4 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2'}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className={'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wide ' + style.chip}>
                        <span className={'h-1.5 w-1.5 rounded-full ' + style.dot} />
                        {style.label}
                      </span>
                      <time className="text-[10px] font-semibold text-slate-400">{formatDate(event.at || event.event_at || event.created_at)}</time>
                    </div>
                    <span className="mt-4 min-h-[40px] max-h-[60px] overflow-hidden text-sm font-extrabold leading-5 text-slate-900">{event.title || event.type || 'Clinical record'}</span>
                    <span className="mt-2 min-h-[55px] max-h-[60px] overflow-hidden text-xs leading-5 text-slate-500">{event.summary || 'No additional summary was provided.'}</span>
                    <span className="mt-auto flex items-center justify-between pt-4 text-[11px] font-bold text-brand-700">
                      {active ? 'Selected record' : 'View record'}
                      <ChevronRight className="h-4 w-4" aria-hidden="true" />
                    </span>
                  </button>
                )
              })}
            </div>
          )}
        </section>

        {selected ? (
          <aside className="flex min-w-0 flex-col rounded-2xl bg-slate-950 p-5 text-white shadow-lg shadow-slate-900/10">
            <div className="flex items-center justify-between gap-3">
              <span className="text-[10px] font-extrabold uppercase tracking-[0.2em] text-cyan-200">Selected entry</span>
              <Clock3 className="h-4 w-4 text-slate-400" aria-hidden="true" />
            </div>
            <span className={'mt-4 inline-flex w-fit rounded-full px-3 py-1 text-[10px] font-extrabold uppercase tracking-wide ' + CATEGORY_STYLES[selected._category].chip}>
              {CATEGORY_STYLES[selected._category].label}
            </span>
            <h3 className="mt-3 text-lg font-black leading-6">{selected.title || selected.type || 'Clinical record'}</h3>
            <p className="mt-3 text-sm leading-6 text-slate-300">{selected.summary || 'No additional summary was provided for this record.'}</p>
            <div className="mt-auto border-t border-white/10 pt-4">
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Recorded</p>
              <p className="mt-1 text-sm font-semibold text-white">{formatDate(selected.at || selected.event_at || selected.created_at, true)}</p>
              <p className="mt-2 break-all text-[10px] leading-4 text-slate-500">Record reference: {selected.id || selected.source_id || 'Not supplied'}</p>
            </div>
          </aside>
        ) : (
          <aside className="flex min-h-[240px] items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-white p-5 text-center text-sm text-slate-500">
            Select a timeline entry to review its details.
          </aside>
        )}
      </div>
    </section>
  )
}
