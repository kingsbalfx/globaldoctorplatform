import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { readServerSource } from './serverSource.js'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const server = readServerSource()
const phcRoutes = read('../server/routes/facility-phc.js')
const phase3Sql = read('../server/phase3-hospital-phc.sql')
const phase3WorkflowSql = read('../server/phase3-phc-workflows.sql')
const vitalsSql = read('../server/consultation-vitals-phase3.sql')
const workspace = read('../src/components/FacilityPhcWorkspace.jsx')
const facilityPortal = read('../src/pages/FacilityPortal.jsx')

const vitalBlock = workspace.slice(workspace.indexOf('const VITAL_FIELDS'), workspace.indexOf('function fieldClass'))
const triageVitalKeys = [...vitalBlock.matchAll(/\['([a-z_]+)'/g)].map((match) => match[1])

test('PHC workspace routes are mounted and facility scoped', () => {
  assert.match(server, /registerFacilityPhcRoutes\(app, \{ supabase, generateId \}\)/)
  assert.match(phcRoutes, /import \{ actorSessionFromRequest \} from '\.\.\/auth\/actor-session-proof\.js'/)
  assert.match(phcRoutes, /actor\.actorType !== 'facility' \|\| actor\.actorId !== String\(facilityId \|\| ''\)/)
  assert.match(phcRoutes, /\[?'phc', 'private_clinic'\]?/, 'PHC workflows must stay limited to PHC and private clinic facilities')
  assert.match(phcRoutes, /facility\.is_active === false/)
  assert.match(phcRoutes, /const base = '\/api\/facilities\/:facilityId\/phc'/)
  for (const route of ['workspace', 'queue', 'queue/:entryId', 'referrals', 'pharmacy/dispense', 'labs', 'labs/:labId']) {
    assert.ok(phcRoutes.includes(`\`\${base}/${route}\``), `missing PHC route ${route}`)
  }
  assert.match(phcRoutes, /\.eq\('id', String\(patientId \|\| ''\)\)\.eq\('facility_id', String\(facilityId\)\)/)
})

test('PHC triage stays inside the facility boundary and requires a linked prescription and patient', () => {
  assert.match(phcRoutes, /if \(!patientResult\.patient\) return res\.status\(404\)\.json\(\{ error: 'Patient is not registered to this facility\.' \}\)/)
  assert.match(phcRoutes, /prescription\.patient_id !== patientResult\.patient\.id/)
  assert.match(phcRoutes, /Only active clinician prescriptions can be dispensed\./)
  assert.match(phcRoutes, /This prescription is assigned to another facility\./)
  assert.match(phcRoutes, /\.eq\('id', req\.params\.entryId\)\.eq\('facility_id', facilityId\)\.select\('\*'\)\.maybeSingle\(\)/)
  assert.match(phcRoutes, /\.eq\('id', req\.params\.labId\)\.eq\('facility_id', facilityId\)\.select\('\*'\)\.maybeSingle\(\)/)
  assert.match(phcRoutes, /idempotency_key/)
})

test('PHC triage vitals are mirrored into the live consultation vital stream', () => {
  assert.match(phcRoutes, /supabase\.rpc\('gd_save_consultation_vital', \{/)
  assert.match(phcRoutes, /p_source: 'facility_triage'/)
  assert.match(phcRoutes, /p_actor_type: 'facility',\s*\n\s*p_actor_id: facilityId,/)
  assert.match(phcRoutes, /p_metadata: \{ queueEntryId: entry\.id, facilityId, triage: true \}/)
  assert.match(phcRoutes, /String\(data\.patient_id \|\| ''\) !== String\(entry\?\.patient_id \|\| ''\)/)
  assert.match(phcRoutes, /String\(data\.facility_id \|\| ''\) !== facilityId/)
  assert.match(phcRoutes, /ACTIVE_CONSULTATION_STATUSES\.has\(String\(data\.status \|\| ''\)\.toLowerCase\(\)\)/)
  assert.match(phcRoutes, /consultation_id: consultationId \|\| null/)
  assert.match(phcRoutes, /const targetId = text\(consultationId, 180\) \|\| text\(entry\?\.consultation_id, 180\)/)
  assert.match(phcRoutes, /vital_ids: vitalsSync\.vitalIds/)
  assert.match(phcRoutes, /return res\.json\(\{ entry: record, vitalsSync \}\)/)
  assert.match(vitalsSql, /COALESCE\(p_actor_type, ''\) NOT IN \('patient', 'doctor', 'facility'\)/)
  assert.match(vitalsSql, /p_actor_type = 'facility' AND v_consultation\.facility_id IS NOT NULL AND p_actor_id = v_consultation\.facility_id/)
  assert.match(vitalsSql, /INSERT INTO public\.video_signals\(id, room_id, sender_id, sender_type, type, payload, created_at\)/)
})

test('every facility triage field the UI captures is understood by the consultation vital stream', () => {
  assert.deepEqual(triageVitalKeys, [
    'blood_pressure', 'heart_rate', 'temperature', 'oxygen_level',
    'respiratory_rate', 'glucose', 'weight', 'notes',
  ])
  for (const key of triageVitalKeys) {
    assert.match(vitalsSql, new RegExp(`'${key}'`), `consultation vital RPC must accept ${key}`)
    assert.match(phcRoutes, new RegExp(`\\['${key}', '`), `facility triage sync must read ${key}`)
    assert.match(phcRoutes, new RegExp(`'${key}'`), `facility triage normaliser must keep ${key}`)
  }
  assert.ok(phcRoutes.includes('const BLOOD_PRESSURE_PATTERN = /^[0-9]{2,3}\\/[0-9]{2,3}$/'), 'blood pressure format must match the RPC check')
  assert.ok(phcRoutes.includes('const NUMERIC_VITAL_PATTERN = /^[0-9]+(\\.[0-9]{1,2})?$/'), 'numeric vitals must match the RPC check')
  assert.match(phcRoutes, /if \(!triageVitalIsStorable\(name, value\)\) \{/)
  assert.match(phcRoutes, /vitalIds\[name\] = data\.vital\.id/)
  assert.match(phcRoutes, /delete vitalIds\[name\]/)
})

test('PHC workflow schema keeps the consultation link and triage audit columns', () => {
  for (const column of ['consultation_id', 'triage_notes', 'triage_completed_at', 'triage_by']) {
    assert.match(phase3WorkflowSql, new RegExp(`ADD COLUMN IF NOT EXISTS ${column}`), `phase3-phc-workflows.sql must add ${column}`)
  }
  assert.match(phase3WorkflowSql, /CREATE INDEX IF NOT EXISTS idx_facility_queue_consultation\s*\n\s*ON public\.facility_queue_entries\(facility_id, consultation_id, checked_in_at DESC\)/)
  assert.match(phase3WorkflowSql, /CREATE UNIQUE INDEX IF NOT EXISTS idx_pharmacy_dispense_idempotency\s*\n\s*ON public\.pharmacy_dispense_records\(facility_id, idempotency_key\)/)
  assert.match(phase3Sql, /CREATE TABLE IF NOT EXISTS facility_queue_entries/)
  assert.match(phase3Sql, /CREATE TABLE IF NOT EXISTS facility_referrals/)
  assert.match(phcRoutes, /updates\.triage_completed_at = updates\.updated_at/)
  assert.match(phcRoutes, /updates\.triage_by = facilityId/)
})

test('PHC workspace UI covers queue, triage, referral, dispensing and lab work for one facility', () => {
  assert.match(workspace, /\['queue', 'Patient queue and triage'\]/)
  assert.match(workspace, /\['referrals', 'Referrals'\]/)
  assert.match(workspace, /\['pharmacy', 'Pharmacy dispense'\]/)
  assert.match(workspace, /\['labs', 'Laboratory'\]/)
  assert.match(workspace, /const endpoint = `\/api\/facilities\/\$\{encodeURIComponent\(facilityId\)\}\/phc`/)
  assert.match(workspace, /'x-actor-type': 'facility'/)
  assert.match(workspace, /'x-actor-id': facilityId/)
  assert.match(workspace, /submit\('\/referrals', \{ patientId: selectedPatientId, toFacilityId: referralTarget/)
  assert.match(workspace, /submit\('\/pharmacy\/dispense'/)
  assert.match(workspace, /submit\('\/labs'/)
  assert.match(workspace, /updateLab\(item\.id, \{ status: 'reviewed' \}\)/)
})

test('PHC triage form links the open consultation and reports live vital sync results', () => {
  assert.match(workspace, /void updateQueue\(entry\.id, \{ status: 'triage', vitals: triageVitals, consultationId \}, 'Triage readings saved\.'\)/)
  assert.match(workspace, /void submit\('\/queue', \{ patientId: selectedPatientId, reason: queueReason, priority: queuePriority, consultationId \}/)
  assert.match(workspace, /function vitalsSyncMessage\(sync, fallback\)/)
  assert.match(workspace, /shared live with consultation \$\{sync\.consultationId\}/)
  assert.match(workspace, /setMessageType\(result\.vitalsSync\?\.skipped\?\.length \? 'warning' : 'success'\)/)
  assert.match(workspace, /Open a consultation with this patient to share triage readings with the doctor in real time\./)
  assert.match(workspace, /messageType === 'warning' \? 'bg-amber-50 text-amber-900'/)
})

test('facility portal exposes the PHC workflows tab to both PHC and private clinic accounts', () => {
  assert.match(facilityPortal, /const canConsult = facility\?\.type === 'phc' \|\| facility\?\.type === 'private_clinic'/)
  assert.match(facilityPortal, /\{canConsult && <button\s*\n\s*type="button"\s*\n\s*onClick=\{\(\) => setActiveTab\('phc'\)\}/)
  assert.match(facilityPortal, /\{activeTab === 'phc' && canConsult && \(/)
  assert.match(facilityPortal, /consultationId=\{consultation\?\.id \|\| ''\}/)
  assert.doesNotMatch(facilityPortal, /activeTab === 'phc' && facility\?\.type === 'phc'/)
})

