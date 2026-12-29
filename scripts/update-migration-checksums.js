import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDirectory = dirname(fileURLToPath(import.meta.url))
const repositoryRoot = resolve(scriptDirectory, '..')
const manifestPath = resolve(repositoryRoot, 'server/migration-manifest.json')
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, ''))

if (manifest.schemaVersion !== 1 || !Array.isArray(manifest.migrations) || manifest.migrations.length === 0) {
  throw new Error('Migration checksum manifest has an unsupported or empty format.')
}

for (const entry of manifest.migrations) {
  const source = readFileSync(resolve(repositoryRoot, entry.file), 'utf8').replace(/\r\n/g, '\n')
  entry.sha256 = createHash('sha256').update(source, 'utf8').digest('hex')
}

writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
console.log(`Updated ${manifest.migrations.length} migration checksums in server/migration-manifest.json`)
