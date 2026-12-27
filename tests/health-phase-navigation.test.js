import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const phaseNavigation = readFileSync(new URL('../src/components/HealthPhaseNavigation.jsx', import.meta.url), 'utf8')
const healthPassport = readFileSync(new URL('../src/pages/AdvancedHealthOS.jsx', import.meta.url), 'utf8')
const clinicalSafety = readFileSync(new URL('../src/pages/ClinicalSafetyOS.jsx', import.meta.url), 'utf8')
const facilityPortal = readFileSync(new URL('../src/pages/FacilityPortal.jsx', import.meta.url), 'utf8')
const healthPassportTimeline = readFileSync(new URL('../src/components/HealthPassportTimeline.jsx', import.meta.url), 'utf8')

test('phase navigation links to the released Health Passport, Clinical Safety and Hospital/PHC workspaces', () => {
  assert.match(phaseNavigation, /href: '\/health-os'/)
  assert.match(phaseNavigation, /href: '\/clinical-safety'/)
  assert.match(phaseNavigation, /href: '\/facility'/)
  assert.match(phaseNavigation, /title: 'Population Health', href: '\/population-health'/)
  assert.doesNotMatch(phaseNavigation, /Workspace not released yet/)
  assert.match(phaseNavigation, /Clinical Intelligence/)
  assert.equal((phaseNavigation.match(/title: 'Population Health'/g) || []).length, 1)
})

test('Phase 1 separates overview, health records and care plans into selectable sections', () => {
  assert.match(healthPassport, /Health Passport sections/)
  assert.match(healthPassport, /activeSection === 'overview'/)
  assert.match(healthPassport, /activeSection === 'records'/)
  assert.match(healthPassport, /activeSection === 'care'/)
  assert.match(healthPassport, /<details className="overflow-hidden rounded-3xl/)
})

test('Phase 2 shows one clinical workflow at a time and has a separate records tab', () => {
  assert.match(clinicalSafety, /Clinical safety sections/)
  assert.match(clinicalSafety, /activeSection === 'medication'/)
  assert.match(clinicalSafety, /activeSection === 'labs'/)
  assert.match(clinicalSafety, /activeSection === 'consultation'/)
  assert.match(clinicalSafety, /activeSection === 'records'/)
})

test('Phase 3 facility portal exposes phase navigation and its own task tabs', () => {
  assert.match(facilityPortal, /HealthPhaseNavigation activePhase=\{3\}/)
  assert.match(facilityPortal, /setActiveTab\('consult'\)/)
  assert.match(facilityPortal, /setActiveTab\('redeem'\)/)
  assert.match(facilityPortal, /setActiveTab\('wallet'\)/)
})


test('Health Passport chronology is navigable, filterable and does not stack the full history vertically', () => {
  assert.match(healthPassportTimeline, /overflow-x-auto/)
  assert.match(healthPassportTimeline, /Filter clinical records by type/)
  assert.match(healthPassportTimeline, /Filter clinical records by year/)
  assert.match(healthPassportTimeline, /Search clinical timeline/)
  assert.match(healthPassportTimeline, /Selected entry/)
  assert.match(healthPassport, /HealthPassportTimeline events=\{timeline\}/)
  assert.doesNotMatch(phaseNavigation, /Phase 0[1-5]/)
})
