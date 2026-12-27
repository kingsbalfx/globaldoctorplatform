import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const passportApi = readFileSync(new URL('../server/handlers/health/passport.js', import.meta.url), 'utf8')

test('Health Passport does not require optional patient_files.uploaded_at column', () => {
  const patientFilesSelect = passportApi.match(/\['patient_files',[^\n]+/)?.[0] || ''
  assert.match(patientFilesSelect, /created_at/)
  assert.doesNotMatch(patientFilesSelect, /uploaded_at/)
  assert.match(passportApi, /uploaded_at: file\.uploaded_at \|\| file\.created_at \|\| null/)
  assert.match(passportApi, /created_at: file\.created_at \|\| null/)
})
