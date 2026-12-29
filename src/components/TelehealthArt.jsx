import { Activity, Globe2, HeartPulse, LockKeyhole, ShieldCheck, Sparkles, Stethoscope, Video } from 'lucide-react'

const themeMap = {
  landing: {
    bg: 'from-sky-900 via-teal-800 to-slate-950',
    soft: 'from-sky-50 via-white to-emerald-50',
    line: '#38bdf8',
    accent: '#34d399',
    warm: '#fbbf24',
    title: 'Global telehealth, human care',
    body: 'A polished care journey for patients, doctors, and facilities with secure video, records, language access, and live clinical documents.',
  },
  patient: {
    bg: 'from-emerald-800 via-teal-800 to-sky-900',
    soft: 'from-emerald-50 via-white to-sky-50',
    line: '#10b981',
    accent: '#0284c7',
    warm: '#a78bfa',
    title: 'Your care space',
    body: 'Friendly booking, video, vitals, files, prescriptions, labs, and reminders in one calm dashboard.',
  },
  doctor: {
    bg: 'from-sky-900 via-indigo-900 to-slate-950',
    soft: 'from-sky-50 via-white to-indigo-50',
    line: '#60a5fa',
    accent: '#14b8a6',
    warm: '#f59e0b',
    title: 'Clinical command center',
    body: 'Review patients, keep video open, request vitals, chat, prescribe, order labs, and refer across specialties.',
  },
  facility: {
    bg: 'from-teal-900 via-emerald-800 to-slate-950',
    soft: 'from-teal-50 via-white to-emerald-50',
    line: '#2dd4bf',
    accent: '#22c55e',
    warm: '#38bdf8',
    title: 'Facility-assisted care',
    body: 'Create patients, find online doctors, start consultations, and keep documents visible for local care teams.',
  },
  admin: {
    bg: 'from-slate-950 via-sky-900 to-teal-900',
    soft: 'from-slate-50 via-white to-sky-50',
    line: '#0ea5e9',
    accent: '#14b8a6',
    warm: '#f97316',
    title: 'Governance and trust',
    body: 'Manage approvals, announcements, facilities, audit trails, and community communication with clarity.',
  },
}

function getTheme(theme) {
  return themeMap[theme] || themeMap.landing
}

// Palette per clinical workspace phase. Gradient classes are written out in full
// so Tailwind keeps them during the JIT scan.
const heroTones = {
  sky: { bg: 'from-slate-950 via-slate-900 to-sky-900', a: '#38bdf8', b: '#818cf8' },
  indigo: { bg: 'from-slate-950 via-indigo-950 to-slate-900', a: '#818cf8', b: '#22d3ee' },
  emerald: { bg: 'from-slate-950 via-emerald-950 to-teal-900', a: '#34d399', b: '#38bdf8' },
  teal: { bg: 'from-slate-950 via-teal-950 to-sky-900', a: '#2dd4bf', b: '#60a5fa' },
}

function HeroBackdrop({ tone = 'sky' }) {
  const t = heroTones[tone] || heroTones.sky
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 1200 400"
      preserveAspectRatio="xMidYMid slice"
      className="pointer-events-none absolute inset-0 h-full w-full"
    >
      <defs>
        <pattern id={`gdh-grid-${tone}`} width="64" height="64" patternUnits="userSpaceOnUse">
          <path d="M64 0H0V64" fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="1" />
        </pattern>
        <radialGradient id={`gdh-glow-${tone}`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={t.a} stopOpacity="0.55" />
          <stop offset="100%" stopColor={t.a} stopOpacity="0" />
        </radialGradient>
        <linearGradient id={`gdh-line-${tone}`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor={t.a} stopOpacity="0" />
          <stop offset="45%" stopColor={t.a} stopOpacity="0.85" />
          <stop offset="100%" stopColor={t.b} stopOpacity="0.95" />
        </linearGradient>
      </defs>
      <rect width="1200" height="400" fill={`url(#gdh-grid-${tone})`} />
      <circle cx="1010" cy="40" r="300" fill={`url(#gdh-glow-${tone})`} opacity="0.55" />
      <circle cx="120" cy="380" r="250" fill={`url(#gdh-glow-${tone})`} opacity="0.22" />
      <g stroke="rgba(255,255,255,0.16)" fill="none" className="float-slow">
        <circle cx="1036" cy="104" r="112" strokeDasharray="4 12" />
        <circle cx="1036" cy="104" r="182" strokeDasharray="2 16" opacity="0.7" />
      </g>
      <path
        d="M-20 322 C160 322 220 260 330 278 C430 294 470 352 596 352 C700 352 744 252 860 234 C980 216 1060 152 1220 134"
        fill="none"
        stroke={`url(#gdh-line-${tone})`}
        strokeWidth="2"
        opacity="0.55"
      />
      <g fill={t.a}>
        <circle cx="330" cy="278" r="4" opacity="0.8" />
        <circle cx="596" cy="352" r="4" opacity="0.55" />
        <circle cx="860" cy="234" r="5" opacity="0.8" />
        <circle cx="1036" cy="104" r="6" opacity="0.9" />
      </g>
    </svg>
  )
}

export function WorkspaceHeroArt({ eyebrow, title, body, chips = [], tone = 'sky', embedded = false, className = '' }) {
  const t = heroTones[tone] || heroTones.sky
  return (
    <section
      className={`relative isolate overflow-hidden rounded-[2rem] bg-gradient-to-br ${t.bg} text-white ring-1 ring-white/10 shadow-[0_36px_90px_-48px_rgba(2,6,23,0.9)] ${
        embedded ? 'p-6' : 'p-8 sm:p-10'
      } ${className}`}
    >
      <HeroBackdrop tone={tone} />
      <div className="relative max-w-3xl">
        <span className="inline-flex items-center gap-2 rounded-full bg-white/10 px-3.5 py-1.5 text-[10px] font-black uppercase tracking-[0.22em] text-cyan-100 ring-1 ring-white/15">
          {eyebrow}
        </span>
        <h1 className={`${embedded ? 'mt-3 text-2xl' : 'mt-5 text-[2rem] leading-[1.1] sm:text-[2.6rem]'} font-black tracking-tight`}>
          {title}
        </h1>
        <p className={`${embedded ? 'mt-2 text-sm leading-6' : 'mt-4 text-sm leading-7 sm:text-[15px]'} max-w-2xl text-slate-300`}>
          {body}
        </p>
        {chips.length > 0 && (
          <div className="mt-6 flex flex-wrap items-center gap-2">
            {chips.map((chip) => (
              <span
                key={chip}
                className="inline-flex items-center gap-2 rounded-full bg-white/10 px-3 py-1.5 text-[11px] font-semibold text-slate-200 ring-1 ring-white/10"
              >
                <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: t.a }} aria-hidden="true" />
                {chip}
              </span>
            ))}
          </div>
        )}
      </div>
    </section>
  )
}

function SoftBackdrop({ theme = 'patient' }) {
  const t = getTheme(theme)
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 1200 400"
      preserveAspectRatio="xMidYMid slice"
      className="pointer-events-none absolute inset-0 h-full w-full opacity-70"
    >
      <defs>
        <radialGradient id={`gds-glow-${theme}`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={t.line} stopOpacity="0.35" />
          <stop offset="100%" stopColor={t.line} stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle cx="180" cy="20" r="240" fill={`url(#gds-glow-${theme})`} />
      <circle cx="1060" cy="360" r="280" fill={`url(#gds-glow-${theme})`} opacity="0.7" />
      <path
        d="M0 300 C180 300 240 236 360 258 C470 278 520 340 660 340 C780 340 840 230 980 208 C1090 190 1150 150 1200 140"
        fill="none"
        stroke={t.line}
        strokeWidth="1.5"
        strokeDasharray="6 10"
        opacity="0.35"
      />
    </svg>
  )
}

function NetworkIllustration({ theme = 'landing', compact = false }) {
  const t = getTheme(theme)
  return (
    <svg viewBox="0 0 620 420" role="img" aria-label="Secure international telehealth network" className="h-full w-full">
      <defs>
        <linearGradient id={`gd-${theme}-screen`} x1="0" x2="1" y1="0" y2="1">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.98" />
          <stop offset="100%" stopColor="#e0f2fe" stopOpacity="0.92" />
        </linearGradient>
        <linearGradient id={`gd-${theme}-line`} x1="0" x2="1">
          <stop offset="0%" stopColor={t.line} />
          <stop offset="100%" stopColor={t.accent} />
        </linearGradient>
      </defs>

      <rect x="50" y="62" width="520" height="296" rx="34" fill="rgba(255,255,255,0.12)" stroke="rgba(255,255,255,0.22)" />
      <path d="M112 282 C188 188 258 338 330 222 C394 120 448 265 526 168" fill="none" stroke={`url(#gd-${theme}-line)`} strokeWidth="8" strokeLinecap="round" opacity="0.9" />
      <path d="M116 286 L176 232 L230 276 L286 210 L350 246 L414 166 L506 198" fill="none" stroke="rgba(255,255,255,0.5)" strokeWidth="2" strokeDasharray="8 10" />

      <g transform="translate(92 88)">
        <rect width="178" height="122" rx="24" fill={`url(#gd-${theme}-screen)`} />
        <circle cx="58" cy="50" r="25" fill="#dbeafe" />
        <path d="M38 92 C49 66 69 66 80 92" fill="#bfdbfe" />
        <rect x="98" y="34" width="52" height="10" rx="5" fill="#0f172a" opacity="0.78" />
        <rect x="98" y="54" width="38" height="9" rx="4.5" fill={t.line} opacity="0.9" />
        <rect x="30" y="92" width="118" height="10" rx="5" fill="#cbd5e1" opacity="0.72" />
      </g>

      <g transform="translate(354 90)">
        <rect width="170" height="134" rx="26" fill="#ffffff" opacity="0.95" />
        <rect x="26" y="24" width="118" height="18" rx="9" fill="#e0f2fe" />
        <path d="M42 82 H128" stroke={t.accent} strokeWidth="8" strokeLinecap="round" />
        <path d="M84 40 V74 M54 70 H114" stroke="#0f766e" strokeWidth="10" strokeLinecap="round" />
        <rect x="32" y="100" width="106" height="12" rx="6" fill="#cbd5e1" opacity="0.7" />
      </g>

      <g transform="translate(210 240)">
        <rect width="210" height="86" rx="24" fill="#ffffff" opacity="0.96" />
        <circle cx="50" cy="43" r="24" fill="#dcfce7" />
        <path d="M39 44 L48 53 L63 32" fill="none" stroke="#047857" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
        <rect x="88" y="27" width="82" height="11" rx="5.5" fill="#0f172a" opacity="0.8" />
        <rect x="88" y="49" width="62" height="10" rx="5" fill={t.warm} opacity="0.95" />
      </g>

      {[72, 520, 120, 520, 520].map((x, index) => {
        const y = [254, 244, 360, 118, 330][index]
        return <circle key={`${x}-${y}`} cx={x} cy={y} r={compact ? 7 : 11} fill={index % 2 ? t.accent : t.line} opacity="0.88" />
      })}
    </svg>
  )
}

export function TelehealthHeroArt({ theme = 'landing', className = '' }) {
  const t = getTheme(theme)
  return (
    <div className={`relative overflow-hidden rounded-3xl bg-gradient-to-br ${t.bg} p-5 text-white shadow-xl ring-1 ring-white/10 ${className}`}>
      <div className="grid gap-5 lg:grid-cols-[1fr_1.1fr] lg:items-center">
        <div className="space-y-4">
          <span className="inline-flex items-center gap-2 rounded-full bg-white/12 px-3 py-1.5 text-xs font-bold text-white ring-1 ring-white/20">
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            Secure care network
          </span>
          <div>
            <h2 className="text-2xl font-bold tracking-normal text-white">{t.title}</h2>
            <p className="mt-2 text-sm leading-6 text-white/78">{t.body}</p>
          </div>
          <div className="grid gap-2 sm:grid-cols-3">
            {[
              ['Video', Video],
              ['Records', LockKeyhole],
              ['Vitals', Activity],
            ].map(([label, Icon]) => (
              <span key={label} className="inline-flex items-center gap-2 rounded-2xl bg-white/10 px-3 py-2 text-xs font-semibold text-white ring-1 ring-white/15">
                <Icon className="h-4 w-4" aria-hidden="true" />
                {label}
              </span>
            ))}
          </div>
        </div>
        <div className="min-h-[230px]">
          <NetworkIllustration theme={theme} />
        </div>
      </div>
    </div>
  )
}

export function PortalArtBanner({ theme = 'patient', title, body, className = '' }) {
  const t = getTheme(theme)
  return (
    <div
      className={`relative isolate overflow-hidden rounded-[2rem] border border-white/70 bg-gradient-to-br ${t.soft} p-6 shadow-[0_26px_70px_-46px_rgba(15,23,42,0.5)] sm:p-7 ${className}`}
    >
      <SoftBackdrop theme={theme} />
      <div className="relative flex flex-col gap-5 md:flex-row md:items-center md:justify-between">
        <div className="max-w-2xl">
          <span className="inline-flex items-center gap-2 rounded-full bg-white/90 px-3 py-1.5 text-[10px] font-black uppercase tracking-[0.18em] text-slate-600 ring-1 ring-slate-200/80">
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            Care experience
          </span>
          <h2 className="mt-3 text-2xl font-bold tracking-tight text-slate-950 sm:text-[1.7rem]">{title || t.title}</h2>
          <p className="mt-2 max-w-xl text-sm leading-6 text-slate-600">{body || t.body}</p>
        </div>
        <div className="h-36 min-w-[230px] md:w-80">
          <NetworkIllustration theme={theme} compact />
        </div>
      </div>
    </div>
  )
}

export function LandingAdArt() {
  const items = [
    { icon: Globe2, title: 'International access', body: 'Search doctors by specialty, language, location, and availability.' },
    { icon: Stethoscope, title: 'Clinical continuity', body: 'Prescriptions, labs, vitals, notes, and files stay connected to the visit.' },
    { icon: HeartPulse, title: 'Patient-friendly care', body: 'Clear dashboards, live prompts, and downloadable documents for every patient.' },
  ]
  return (
    <section className="relative isolate mt-14 overflow-hidden rounded-[2rem] bg-gradient-to-br from-slate-950 via-slate-900 to-sky-900 p-6 text-white ring-1 ring-white/10 shadow-[0_36px_90px_-48px_rgba(2,6,23,0.9)] sm:p-8">
      <HeroBackdrop tone="sky" />
      <div className="relative grid gap-8 lg:grid-cols-[0.9fr_1.1fr] lg:items-center">
        <div>
          <p className="text-sm font-black uppercase tracking-normal text-sky-200">GlobalDoc telehealth program</p>
          <h2 className="mt-3 text-3xl font-bold tracking-normal text-white">Elegant digital care for patients, doctors, and facilities.</h2>
          <p className="mt-3 text-sm leading-7 text-slate-300">
            Built around secure video, human-readable records, facility-assisted access, and specialist referral pathways.
          </p>
        </div>
        <div className="grid gap-3 md:grid-cols-3">
          {items.map(({ icon: Icon, title, body }) => (
            <div key={title} className="rounded-3xl bg-white/8 p-5 ring-1 ring-white/10">
              <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-sky-400/15 text-sky-200 ring-1 ring-sky-300/20">
                <Icon className="h-5 w-5" aria-hidden="true" />
              </span>
              <h3 className="mt-4 text-base font-bold text-white">{title}</h3>
              <p className="mt-2 text-xs leading-6 text-slate-300">{body}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}
