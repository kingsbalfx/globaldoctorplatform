import { Activity, BrainCircuit, Building2, ChevronRight, FileClock, ShieldCheck } from 'lucide-react'

const workspaceLinks = [
  { id: 1, title: 'Health Passport', href: '/health-os', detail: 'Longitudinal patient record', Icon: FileClock },
  { id: 2, title: 'Clinical Safety', href: '/clinical-safety', detail: 'Medication, diagnostics and review', Icon: ShieldCheck },
  { id: 3, title: 'Facility Operations', href: '/facility', detail: 'Hospital and primary care delivery', Icon: Building2 },
  { id: 4, title: 'Population Health', href: '/population-health', detail: 'Programmes, outreach and governance', Icon: Activity },
]

// Only surface the workspaces a session can actually open. App.jsx redirects an
// active portal away from routes it does not own, so listing every phase for every
// role produced buttons that bounced the user straight back.
const roleVisibility = {
  patient: [1, 2, 4, 5],
  doctor: [1, 2, 4, 5],
  facility: [3],
  admin: [1, 2, 3, 4],
}

const guestVisibility = [1, 2, 3, 4]

const roleLabels = {
  patient: 'Patient',
  doctor: 'Clinician',
  facility: 'Facility',
  admin: 'Administrator',
}

export default function HealthPhaseNavigation({ activePhase, sessionRole = '' }) {
  const role = String(sessionRole || '').toLowerCase()
  const canOpenAi = ['patient', 'doctor'].includes(role)
  const aiHref = role === 'doctor' ? '/doctor/dashboard?assistant=clinical' : '/patient?assistant=clinical'
  const visibleIds = roleVisibility[role] || guestVisibility
  const links = [
    ...workspaceLinks,
    ...(canOpenAi ? [{ id: 5, title: 'Clinical Intelligence', href: aiHref, detail: 'AI-assisted review with clinician oversight', Icon: BrainCircuit }] : []),
  ].filter((link) => visibleIds.includes(link.id))
  const accessLabel = role ? `${roleLabels[role] || 'Signed-in'} access` : 'Public preview'

  return (
    <nav aria-label="Clinical workspace" className="mt-8">
      <div className="relative overflow-hidden rounded-[1.75rem] border border-white/70 bg-white/80 p-2.5 shadow-[0_28px_70px_-48px_rgba(15,23,42,0.55)] backdrop-blur-xl">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              'radial-gradient(120% 150% at 4% 0%, rgba(14,165,233,0.10), transparent 55%), radial-gradient(90% 130% at 100% 0%, rgba(16,185,129,0.10), transparent 58%)',
          }}
        />
        <div className="relative flex flex-wrap items-center justify-between gap-3 px-2.5 pb-3 pt-1.5">
          <div className="flex items-center gap-2.5">
            <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-emerald-500 shadow-[0_0_0_4px_rgba(16,185,129,0.16)]" />
            <p className="text-[10px] font-extrabold uppercase tracking-[0.22em] text-slate-500">Clinical workspace</p>
          </div>
          <p className="inline-flex items-center gap-2 rounded-full border border-slate-200/80 bg-white/80 px-3 py-1 text-[11px] font-semibold text-slate-500">
            <ShieldCheck className="h-3.5 w-3.5 text-brand-600" aria-hidden="true" />
            {accessLabel}
            <span aria-hidden="true" className="text-slate-300">·</span>
            role-scoped
          </p>
        </div>
        <div className="relative flex gap-1.5 overflow-x-auto rounded-[1.35rem] bg-slate-100/80 p-1.5 ring-1 ring-inset ring-white/70">
          {links.map(({ id, title, href, detail, Icon }) => {
            const active = activePhase === id
            return (
              <a
                key={id}
                href={href}
                aria-current={active ? 'page' : undefined}
                className={(active
                  ? 'bg-gradient-to-br from-slate-900 via-slate-900 to-brand-800 text-white shadow-[0_18px_40px_-22px_rgba(15,23,42,0.8)] ring-1 ring-white/10'
                  : 'text-slate-600 ring-1 ring-transparent hover:bg-white hover:text-slate-900 hover:shadow-[0_12px_28px_-20px_rgba(15,23,42,0.6)] hover:ring-slate-200/80') +
                  ' group relative flex min-w-[196px] max-w-[320px] flex-1 items-center gap-3 rounded-[1.05rem] px-3 py-2.5 transition duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2'}
              >
                {active && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-4 -top-px h-px bg-gradient-to-r from-transparent via-cyan-200/80 to-transparent"
                  />
                )}
                <span
                  className={(active
                    ? 'bg-white/10 text-cyan-200 ring-1 ring-white/15'
                    : 'bg-white text-slate-500 ring-1 ring-slate-200/90 group-hover:text-brand-700 group-hover:ring-brand-200') +
                    ' flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition'}
                >
                  <Icon className="h-[17px] w-[17px]" aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="truncate text-[13px] font-extrabold tracking-tight">{title}</span>
                    {active && (
                      <span className="rounded-full bg-cyan-300/15 px-1.5 py-0.5 text-[9px] font-extrabold uppercase tracking-[0.14em] text-cyan-100">
                        Current
                      </span>
                    )}
                  </span>
                  <span className={(active ? 'text-slate-300' : 'text-slate-400') + ' mt-0.5 block truncate text-[11px] leading-4'}>
                    {detail}
                  </span>
                </span>
                <ChevronRight
                  aria-hidden="true"
                  className={(active ? 'text-cyan-200/80' : 'text-slate-300 opacity-0 group-hover:opacity-100') + ' h-4 w-4 shrink-0 transition'}
                />
              </a>
            )
          })}
        </div>
      </div>
    </nav>
  )
}
