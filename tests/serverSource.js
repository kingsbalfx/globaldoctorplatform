import { readdirSync, readFileSync } from 'node:fs'

// server/index.js is the Express entry point that only wires domain modules
// together, so source-level assertions read the entry file plus every route and
// auth module it mounts.
export function readServerSource() {
  const serverRoot = new URL('../server/', import.meta.url)
  const parts = [readFileSync(new URL('index.js', serverRoot), 'utf8')]
  for (const directory of ['routes', 'auth']) {
    const folder = new URL(`${directory}/`, serverRoot)
    for (const file of readdirSync(folder).filter((name) => name.endsWith('.js')).sort()) {
      parts.push(readFileSync(new URL(file, folder), 'utf8'))
    }
  }
  return parts.join('\n')
}
