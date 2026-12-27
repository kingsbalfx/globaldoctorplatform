const phaseLinks = [
  { id: 1, title: 'Health Passport', href: '/health-os', detail: 'Patient history and consent' },
  { id: 2, title: 'Clinical Safety', href: '/clinical-safety', detail: 'Medicines, labs and notes' },
  { id: 3, title: 'Hospital / PHC', href: '/facility', detail: 'Facility operations' },
]

export default function HealthPhaseNavigation({ activePhase, sessionRole = '' }) {
  const canOpenAi = ['patient', 'doctor'].includes(sessionRole)
  const aiHref = sessionRole === 'doctor' ? '/doctor/dashboard' : '/patient'

  return (
    <nav aria-label="Health platform phases" className="mt-6">
      <div className="flex gap-2 overflow-x-auto pb-2">
        {phaseLinks.map((phase) => (
          <a
            key={phase.id}
            href={phase.href}
            aria-current={activePhase === phase.id ? 'page' : undefined}
            className={`min-w-[190px] shrink-0 rounded-2xl border px-4 py-3 transition ${activePhase === phase.id ? 'border-brand-700 bg-brand-700 text-white shadow-md' : 'border-slate-200 bg-white text-slate-700 hover:border-brand-300 hover:bg-brand-50'}`}
          >
            <span className="block text-[10px] font-black uppercase tracking-[0.16em] opacity-75">Phase 0{phase.id}</span>
            <span className="mt-1 block text-sm font-black">{phase.title}</span>
            <span className="mt-1 block text-xs opacity-75">{phase.detail}</span>
          </a>
        ))}
        <span aria-disabled="true" className="min-w-[190px] shrink-0 rounded-2xl border border-dashed border-slate-300 bg-slate-50 px-4 py-3 text-slate-500">
          <span className="block text-[10px] font-black uppercase tracking-[0.16em]">Phase 04</span>
          <span className="mt-1 block text-sm font-black">Population Health</span>
          <span className="mt-1 block text-xs">Workspace not released yet</span>
        </span>
        <a
          href={canOpenAi ? aiHref : undefined}
          aria-disabled={!canOpenAi}
          className={`min-w-[190px] shrink-0 rounded-2xl border px-4 py-3 transition ${canOpenAi ? 'border-slate-200 bg-white text-slate-700 hover:border-brand-300 hover:bg-brand-50' : 'cursor-not-allowed border-dashed border-slate-300 bg-slate-50 text-slate-400'}`}
          onClick={(event) => { if (!canOpenAi) event.preventDefault() }}
        >
          <span className="block text-[10px] font-black uppercase tracking-[0.16em] opacity-75">Phase 05</span>
          <span className="mt-1 block text-sm font-black">Advanced AI</span>
          <span className="mt-1 block text-xs opacity-75">{canOpenAi ? 'Open your patient / doctor portal' : 'Sign in to open AI assistant'}</span>
        </a>
      </div>
    </nav>
  )
}
