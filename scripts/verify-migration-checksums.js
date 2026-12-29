import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDirectory = dirname(fileURLToPath(import.meta.url))
const repositoryRoot = resolve(scriptDirectory, '..')
const manifestPath = resolve(repositoryRoot, 'server/migration-manifest.json')
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, ''))

if (manifest.schemaVersion !== 1 || !Array.isArray(manifest.migrations) || manifest.migrations.length === 0) {
  throw new Error('Migration checksum manifest has an unsupported or empty format.')
}

const ids = new Set()
let hasMismatch = false
for (const entry of manifest.migrations) {
  if (!entry || typeof entry.id !== 'string' || typeof entry.file !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256 || '')) {
    console.error('Invalid migration checksum entry:', entry)
    hasMismatch = true
    continue
  }
  if (ids.has(entry.id)) {
    console.error(`Duplicate migration ID: ${entry.id}`)
    hasMismatch = true
    continue
  }
  ids.add(entry.id)

  const filePath = resolve(repositoryRoot, entry.file)
  try {
    const source = readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n')
    const actual = createHash('sha256').update(source, 'utf8').digest('hex')
    if (actual !== entry.sha256) {
      console.error(`${entry.id}: checksum mismatch for ${entry.file}`)
      hasMismatch = true
    } else {
      console.log(`${entry.id}: verified`)
    }
  } catch (error) {
    console.error(`${entry.id}: cannot read ${entry.file}: ${error.message}`)
    hasMismatch = true
  }
}

if (hasMismatch) process.exitCode = 1
