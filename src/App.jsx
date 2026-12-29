import { Suspense, lazy, useEffect, useState } from 'react'
import Footer from './components/Footer'
import HumanoidAssistant from './components/ai/HumanoidAssistant'
import { ErrorProvider } from './components/ErrorHandler'
import { apiFetch } from './lib/apiFetch'
import './lib/i18n'

const LandingPageEnhanced = lazy(() => import('./pages/LandingPageEnhanced'))
const AdminDashboard = lazy(() => import('./pages/AdminDashboard'))
const PatientDashboard = lazy(() => import('./pages/PatientDashboard'))
const PlatformAdminDashboard = lazy(() => import('./pages/PlatformAdminDashboard'))
const SupportDashboard = lazy(() => import('./pages/SupportDashboard'))
const SupportStaffInbox = lazy(() => import('./pages/SupportStaffInbox'))
const RequestTracker = lazy(() => import('./pages/RequestTracker'))
const AdvancedHealthOS = lazy(() => import('./pages/AdvancedHealthOS'))
const ClinicalSafetyOS = lazy(() => import('./pages/ClinicalSafetyOS'))
const PopulationHealthOS = lazy(() => import('./pages/PopulationHealthOS'))
const FacilityPortal = lazy(() => import('./pages/FacilityPortal'))
const AuthCallback = lazy(() => import('./pages/AuthCallback'))
const PaymentSuccess = lazy(() => import('./pages/PaymentSuccess'))
const ResetPassword = lazy(() => import('./pages/ResetPassword'))
const DoctorAuth = lazy(() => import('./components/DoctorAuth'))
const TermsOfService = lazy(() => import('./pages/TermsOfService'))
const PrivacyPolicy = lazy(() => import('./pages/PrivacyPolicy'))
const Contact = lazy(() => import('./pages/Contact'))

function viewFromPath(pathname) {
  const path = String(pathname || '/')
  if (path === '/' || path === '') return 'landing'
  if (path.startsWith('/support/staff')) return 'support-staff'
  if (path.startsWith('/request-tracker')) return 'request-tracker'
  if (path.startsWith('/clinical-safety')) return 'clinical-safety'
  if (path.startsWith('/health-os')) return 'health-os'
  if (path.startsWith('/population-health')) return 'population-health'
  if (path.startsWith('/patient')) return 'patient'
  if (path.startsWith('/doctor/dashboard')) return 'admin'
  if (path.startsWith('/doctor')) return 'doctor-auth'
  if (path.startsWith('/facility')) return 'facility'
  if (path.startsWith('/platform-admin/support')) return 'platform-admin-support'
  if (path.startsWith('/platform-admin')) return 'platform-admin'
  if (path.startsWith('/auth/callback')) return 'auth-callback'
  if (path.startsWith('/payment-success')) return 'payment-success'
  if (path.startsWith('/reset-password')) return 'reset-password'
  if (path.startsWith('/terms')) return 'terms'
  if (path.startsWith('/privacy')) return 'privacy'
  if (path.startsWith('/contact')) return 'contact'
  return 'landing'
}

function pathFromView(view) {
  switch (view) {
    case 'patient': return '/patient'
    case 'doctor-auth': return '/doctor'
    case 'facility': return '/facility'
    case 'platform-admin-support': return '/platform-admin/support'
    case 'platform-admin': return '/platform-admin'
    case 'admin': return '/doctor/dashboard'
    case 'request-tracker': return '/request-tracker'
    case 'support-staff': return '/support/staff'
    case 'health-os': return '/health-os'
    case 'clinical-safety': return '/clinical-safety'
    case 'population-health': return '/population-health'
    case 'auth-callback': return '/auth/callback'
    case 'payment-success': return '/payment-success'
    case 'reset-password': return '/reset-password'
    case 'terms': return '/terms'
    case 'privacy': return '/privacy'
    case 'contact': return '/contact'
    case 'landing':
    default: return '/'
  }
}

function portalFromView(view) {
  if (view === 'platform-admin' || view === 'platform-admin-support' || view === 'health-os' || view === 'clinical-safety' || view === 'population-health') return ''
  if (view === 'patient' || view === 'payment-success') return 'patient'
  if (view === 'doctor-auth' || view === 'admin') return 'doctor'
  if (view === 'facility') return 'facility'
  return ''
}

function assistantPortalFromView(view, activePortal = '') {
  if (view === 'patient') return 'patient'
  if (view === 'admin') return 'doctor'
  if (view === 'facility') return 'facility'
  if (view === 'platform-admin' || view === 'platform-admin-support') return 'platform-admin'
  if (['health-os', 'clinical-safety', 'population-health'].includes(view)) return activePortal || ''
  return ''
}

function normalizeDoctorSession(authData) {
  const doctor = authData?.doctor && typeof authData.doctor === 'object' ? authData.doctor : authData
  if (!doctor?.id) return null
  return { type: authData?.type || 'login', ...doctor }
}

function isClinicalWorkspace(view) {
  return view === 'health-os' || view === 'clinical-safety' || view === 'population-health'
}

function isOpenWorkspace(view) {
  return view === 'platform-admin' || view === 'platform-admin-support' || view === 'support-staff' || isClinicalWorkspace(view)
}

function App() {
  const [currentView, setCurrentView] = useState(() => viewFromPath(window.location.pathname))
  const [authDoctor, setAuthDoctor] = useState(null)
  const [authAdmin, setAuthAdmin] = useState(null)
  const [activePortal, setActivePortal] = useState(() => {
    try {
      const pathPortal = portalFromView(viewFromPath(window.location.pathname))
      if (pathPortal) return pathPortal
      return window.localStorage.getItem('gd_active_portal') || ''
    } catch {
      return ''
    }
  })
  const [patientLogoutSignal, setPatientLogoutSignal] = useState(0)
  const [facilityLogoutSignal, setFacilityLogoutSignal] = useState(0)

  const setPortalSession = (portal) => {
    const nextPortal = portal || ''
    setActivePortal(nextPortal)
    try {
      if (nextPortal) window.localStorage.setItem('gd_active_portal', nextPortal)
      else window.localStorage.removeItem('gd_active_portal')
    } catch {
      // ignore
    }
  }

  const navigate = (view) => {
    const nextView = viewFromPath(pathFromView(view))
    const nextPortal = portalFromView(nextView)
    if (isOpenWorkspace(nextView)) {
      setCurrentView(nextView)
      try { window.history.pushState({ view: nextView }, '', pathFromView(nextView)) } catch { /* ignore */ }
      return
    }
    if (activePortal && nextPortal !== activePortal) return
    setCurrentView(nextView)
    try { window.history.pushState({ view: nextView }, '', pathFromView(nextView)) } catch { /* ignore */ }
  }

  useEffect(() => {
    const handler = () => {
      const nextView = viewFromPath(window.location.pathname)
      const nextPortal = portalFromView(nextView)
      if (isOpenWorkspace(nextView)) return setCurrentView(nextView)
      if (activePortal && nextPortal !== activePortal) {
        const fallbackView = activePortal === 'doctor' ? (authDoctor ? 'admin' : 'doctor-auth') : activePortal
        window.history.replaceState({ view: fallbackView }, '', pathFromView(fallbackView))
        setCurrentView(fallbackView)
        return
      }
      setCurrentView(nextView)
    }
    window.addEventListener('popstate', handler)
    return () => window.removeEventListener('popstate', handler)
  }, [activePortal, authDoctor])

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem('gd_doctor_session')
      if (!stored) return
      const parsed = JSON.parse(stored)
      if (parsed?.id && parsed?.session_proof) {
        setAuthDoctor({ type: 'login', ...parsed })
        setPortalSession('doctor')
        window.localStorage.removeItem('gd_patient_session')
        window.localStorage.removeItem('gd_facility_session_active')
        window.localStorage.removeItem('gd_pending_patient_profile')
      }
    } catch {
      window.localStorage.removeItem('gd_doctor_session')
    }
  }, [])

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem('gd_platform_admin_session')
      if (!stored) return
      const parsed = JSON.parse(stored)
      if (parsed?.type === 'admin-login' && (parsed?.admin?.email || parsed?.email)) setAuthAdmin(parsed)
    } catch {
      // ignore
    }
  }, [])

  useEffect(() => {
    if (!activePortal) return
    if (isOpenWorkspace(currentView)) return
    if (portalFromView(currentView) === activePortal) return
    const fallbackView = activePortal === 'doctor' ? (authDoctor ? 'admin' : 'doctor-auth') : activePortal
    setCurrentView(fallbackView)
    try { window.history.replaceState({ view: fallbackView }, '', pathFromView(fallbackView)) } catch { /* ignore */ }
  }, [activePortal, authDoctor, currentView])

  useEffect(() => {
    if (!authDoctor?.id) return
    if (activePortal !== 'doctor') setPortalSession('doctor')
    if (!['admin', 'doctor-auth', 'health-os', 'clinical-safety', 'population-health', 'support-staff'].includes(currentView)) {
      setCurrentView('admin')
      try { window.history.replaceState({ view: 'admin' }, '', '/doctor/dashboard') } catch { /* ignore */ }
    }
    try {
      window.localStorage.removeItem('gd_patient_session')
      window.localStorage.removeItem('gd_facility_session_active')
      window.localStorage.removeItem('gd_pending_patient_profile')
    } catch {
      // ignore
    }
  }, [authDoctor?.id, activePortal, currentView])

  useEffect(() => {
    if (!authDoctor?.id || currentView !== 'admin') return undefined
    const timer = window.setInterval(() => {
      void apiFetch(`/api/doctors/${encodeURIComponent(authDoctor.id)}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'x-session-proof': authDoctor.session_proof || '' },
        body: JSON.stringify({ isOnline: true }),
      }).catch(() => null)
    }, 60 * 1000)
    return () => window.clearInterval(timer)
  }, [authDoctor?.id, authDoctor?.session_proof, currentView])

  const handleAuth = (authData) => {
    if (authData.type === 'admin-login') {
      setAuthAdmin(authData)
      setAuthDoctor(null)
      setPortalSession('')
      setCurrentView('platform-admin')
      try { window.localStorage.setItem('gd_platform_admin_session', JSON.stringify(authData)) } catch { /* ignore */ }
      try { window.history.pushState({ view: 'platform-admin' }, '', '/platform-admin') } catch { /* ignore */ }
      return
    }
    if (authData.type === 'login' || authData.type === 'register') {
      const doctorSession = normalizeDoctorSession(authData)
      if (!doctorSession) return
      setAuthDoctor(doctorSession)
      setAuthAdmin(null)
      setPortalSession('doctor')
      setCurrentView('admin')
      try {
        window.localStorage.setItem('gd_doctor_session', JSON.stringify(doctorSession))
        window.localStorage.removeItem('gd_patient_session')
        window.localStorage.removeItem('gd_facility_session_active')
        window.localStorage.removeItem('gd_pending_patient_profile')
      } catch {
        // ignore
      }
      try { window.history.pushState({ view: 'admin' }, '', '/doctor/dashboard') } catch { /* ignore */ }
    }
  }

  const handleLogout = () => {
    if (authDoctor?.id) {
      void apiFetch(`/api/doctors/${encodeURIComponent(authDoctor.id)}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'x-session-proof': authDoctor.session_proof || '' },
        body: JSON.stringify({ isOnline: false }),
      }).catch(() => null)
    }
    setAuthDoctor(null)
    setAuthAdmin(null)
    setPatientLogoutSignal((value) => value + 1)
    setFacilityLogoutSignal((value) => value + 1)
    setPortalSession('')
    setCurrentView('landing')
    try {
      window.localStorage.removeItem('gd_doctor_session')
      window.localStorage.removeItem('gd_platform_admin_session')
      window.localStorage.removeItem('gd_patient_session')
      window.localStorage.removeItem('gd_facility_session_active')
      window.localStorage.removeItem('gd_pending_patient_profile')
      window.localStorage.removeItem('gd_pending_doctor_profile')
    } catch {
      // ignore
    }
    try { window.history.pushState({ view: 'landing' }, '', '/') } catch { /* ignore */ }
  }

  const assistantPortal = assistantPortalFromView(currentView, authAdmin ? 'platform-admin' : activePortal)

  return (
    <ErrorProvider>
      <div className="min-h-screen text-slate-900">
        <nav className="sticky top-4 z-40 mx-auto mt-4 flex max-w-7xl flex-wrap items-center justify-between gap-4 rounded-[1.6rem] border border-white/70 bg-white/80 px-5 py-3.5 shadow-[0_22px_50px_-34px_rgba(15,23,42,0.55)] backdrop-blur-xl sm:px-7">
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-sky-500 via-brand-600 to-emerald-500 p-[1.5px] shadow-[0_10px_24px_-12px_rgba(18,70,156,0.7)]">
              <img src="/logo.png" alt="GlobalDoc Connect logo" className="h-full w-full rounded-[0.9rem] object-cover" />
            </span>
            <span className="gradient-text text-lg font-black tracking-tight">GlobalDoc Connect</span>
          </div>
          <div className="flex flex-wrap items-center gap-4 text-sm text-slate-600">
            {authAdmin && <><button onClick={() => navigate('platform-admin')} className={`font-semibold ${currentView === 'platform-admin' ? 'text-brand-700' : 'text-slate-600 hover:text-brand-700'}`}>Platform Admin</button><button onClick={() => navigate('population-health')} className={`font-semibold ${currentView === 'population-health' ? 'text-brand-700' : 'text-slate-600 hover:text-brand-700'}`}>Population Health</button><button onClick={() => navigate('platform-admin-support')} className={`font-semibold ${currentView === 'platform-admin-support' ? 'text-brand-700' : 'text-slate-600 hover:text-brand-700'}`}>Patient Support</button></>}
            {!activePortal && !authAdmin && <><button onClick={() => navigate('landing')} className={`hover:text-brand-700 ${currentView === 'landing' ? 'text-brand-700' : ''}`}>Home</button><button onClick={() => navigate('patient')} className={`hover:text-brand-700 ${currentView === 'patient' ? 'text-brand-700' : ''}`}>Patient Portal</button><button onClick={() => navigate('doctor-auth')} className={`hover:text-brand-700 ${currentView === 'doctor-auth' ? 'text-brand-700' : ''}`}>Doctor Portal</button><button onClick={() => navigate('facility')} className={`hover:text-brand-700 ${currentView === 'facility' ? 'text-brand-700' : ''}`}>Facility Portal</button></>}
            {activePortal === 'patient' && <button onClick={() => navigate('patient')} className={`font-semibold ${currentView === 'patient' ? 'text-brand-700' : 'text-slate-600 hover:text-brand-700'}`}>Patient Portal</button>}
            {activePortal === 'doctor' && <button onClick={() => navigate(authDoctor ? 'admin' : 'doctor-auth')} className={`font-semibold ${currentView === 'admin' || currentView === 'doctor-auth' ? 'text-brand-700' : 'text-slate-600 hover:text-brand-700'}`}>Doctor Portal</button>}
            {activePortal === 'facility' && <button onClick={() => navigate('facility')} className="font-semibold text-brand-700">Facility Portal</button>}
            {activePortal === 'platform-admin' && <><button onClick={() => navigate('platform-admin')} className={`font-semibold ${currentView === 'platform-admin' ? 'text-brand-700' : 'text-slate-600 hover:text-brand-700'}`}>Platform Admin</button><button onClick={() => navigate('platform-admin-support')} className={`font-semibold ${currentView === 'platform-admin-support' ? 'text-brand-700' : 'text-slate-600 hover:text-brand-700'}`}>Patient Support</button></>}
            {(authDoctor || authAdmin || activePortal) && <button onClick={handleLogout} className="text-red-600 hover:text-red-700">Logout</button>}
          </div>
        </nav>

        <Suspense fallback={<div className="mx-auto mt-16 max-w-3xl rounded-3xl bg-white p-8 text-center text-sm font-semibold text-slate-600 shadow-lg">Loading workspace...</div>}>
          {currentView === 'landing' && <LandingPageEnhanced />}
          {currentView === 'request-tracker' && <RequestTracker />}
          {currentView === 'health-os' && <AdvancedHealthOS />}
          {currentView === 'clinical-safety' && <ClinicalSafetyOS />}
          {currentView === 'population-health' && <PopulationHealthOS adminSession={authAdmin} />}
          {currentView === 'patient' && <PatientDashboard logoutSignal={patientLogoutSignal} onSessionChange={setPortalSession} />}
          {currentView === 'doctor-auth' && <DoctorAuth onAuth={handleAuth} />}
          {currentView === 'admin' && <AdminDashboard doctor={authDoctor} onLogout={handleLogout} />}
          {currentView === 'platform-admin' && <PlatformAdminDashboard adminSession={authAdmin} onLogout={handleLogout} />}
          {currentView === 'platform-admin-support' && <SupportDashboard adminSession={authAdmin} />}
          {currentView === 'support-staff' && <SupportStaffInbox />}
          {currentView === 'facility' && <FacilityPortal logoutSignal={facilityLogoutSignal} onSessionChange={setPortalSession} />}
          {currentView === 'auth-callback' && <AuthCallback onNavigate={navigate} onDoctorAuth={handleAuth} onPatientNavigate={() => navigate('patient')} />}
          {currentView === 'payment-success' && <PaymentSuccess onNavigate={navigate} />}
          {currentView === 'reset-password' && <ResetPassword />}
          {currentView === 'terms' && <TermsOfService onNavigate={navigate} />}
          {currentView === 'privacy' && <PrivacyPolicy onNavigate={navigate} />}
          {currentView === 'contact' && <Contact onNavigate={navigate} />}
        </Suspense>

        {assistantPortal && <HumanoidAssistant portal={assistantPortal} />}
        {currentView === 'landing' && <Footer onNavigate={setCurrentView} />}
      </div>
    </ErrorProvider>
  )
}

export default App
