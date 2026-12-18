#!/usr/bin/env node
// Verify-only gate: the embedded browser runtime is current and has one intact region.
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { embedRuntime } from './embed-client-runtime.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const path = join(root, 'client.js')
const current = readFileSync(path, 'utf8')
const starts = current.match(/^    \/\* @generated v023-settings-runtime:start \*\/$/gm) ?? []
const ends = current.match(/^    \/\* @generated v023-settings-runtime:end \*\/$/gm) ?? []
if (starts.length !== 1 || ends.length !== 1) {
  console.error(`FAIL: expected exactly one generated runtime region, found start=${starts.length} end=${ends.length}`)
  process.exitCode = 1
} else {
  const expected = embedRuntime(current)
  if (expected !== current) {
    console.error('FAIL: embedded settings runtime differs from current TS sources; run npm run build and commit client.js')
    process.exitCode = 1
  } else console.log('embedded settings runtime matches current TS sources (one region)')
}
