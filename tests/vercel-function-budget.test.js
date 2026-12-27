import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const apiDirectory = fileURLToPath(new URL('../api/', import.meta.url))

function collectJavaScriptFiles(directory, prefix = '') {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const relativePath = prefix ? path.join(prefix, entry.name) : entry.name
    if (entry.isDirectory()) return collectJavaScriptFiles(path.join(directory, entry.name), relativePath)
    return entry.isFile() && entry.name.endsWith('.js') ? [relativePath.replaceAll(path.sep, '/')] : []
  }).sort()
}

test('Vercel exposes only the consolidated Express entry point as a serverless function', () => {
  assert.deepEqual(collectJavaScriptFiles(apiDirectory), ['index.js'])
})
