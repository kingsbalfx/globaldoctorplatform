import { Activity, BrainCircuit, Building2, FileClock, ShieldCheck } from 'lucide-react'

const workspaceLinks = [
  { id: 1, title: 'Health Passport', href: '/health-os', detail: 'Longitudinal patient record', Icon: FileClock },
  { id: 2, title: 'Clinical Safety', href: '/clinical-safety', detail: 'Medication, diagnostics and review', Icon: ShieldCheck },
  { id: 3, title: 'Facility Operations', href: '/facility', detail: 'Hospital and primary care delivery', Icon: Building2 },
  { id: 4, title: 'Population Health', href: '/population-health', detail: 'Programmes, outreach and governance', Icon: Activity },
]

export default function HealthPhaseNavigation({ activePhase, sessionRole = '' }) {
  const canOpenAi = ['patient', 'doctor'].includes(sessionRole)
  const aiHref = sessionRole === 'doctor' ? '/doctor/dashboard?assistant=clinical' : '/patient?assistant=clinical'
  const links = [
    ...workspaceLinks,
    ...(canOpenAi ? [{ id: 5, title: 'Clinical Intelligence', href: aiHref, detail: 'AI-assisted review with clinician oversight', Icon: BrainCircuit }] : []),
  ]

  return (
    <nav aria-label="Clinical workspace" className="mt-6">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-[10px] font-extrabold uppercase tracking-[0.2em] text-slate-500">Clinical workspace</p>
        <p className="text-xs font-medium text-slate-400">Connected services · Role-based access</p>
      </div>
      <div className="flex gap-2 overflow-x-auto rounded-[1.65rem] border border-slate-200 bg-slate-50/80 p-2">
        {links.map(({ id, title, href, detail, Icon }) => {
          const active = activePhase === id
          return (
            <a
              key={id}
              href={href}
              aria-current={active ? 'page' : undefined}
              className={(active
                ? 'border-slate-900 bg-slate-900 text-white shadow-lg shadow-slate-900/10'
                : 'border-transparent bg-white text-slate-700 hover:border-slate-200 hover:bg-white hover:shadow-sm') +
                ' group flex min-w-[214px] flex-1 items-start gap-3 rounded-2xl border px-3.5 py-3 transition duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2'}
            >
              <span className={(active ? 'bg-white/10 text-cyan-200' : 'bg-slate-100 text-slate-600 group-hover:bg-brand-50 group-hover:text-brand-700') + ' flex h-10 w-10 shrink-0 items-center justify-center rounded-xl'}>
                <Icon className="h-[18px] w-[18px]" aria-hidden="true" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2">
                  <span className="truncate text-sm font-extrabold">{title}</span>
                  {active && <span className="rounded-full bg-white/10 px-2 py-0.5 text-[9px] font-extrabold uppercase tracking-wider text-cyan-100">Current</span>}
                </span>
                <span className={(active ? 'text-slate-300' : 'text-slate-500') + ' mt-1 block text-[11px] leading-4'}>{detail}</span>
              </span>
            </a>
          )
        })}
      </div>
    </nav>
  )
}
