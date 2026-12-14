#!/usr/bin/env node
// What happens when a reader clears a text field?
//
// The panel said "blank uses codex from PATH", the schema accepted the blank string, and the
// runtime passed it straight to spawn — so following the hint produced ENOENT on every
// request while the panel reported the CLI as not answering. Both halves are checked here
// without a browser and without a child: the client turns a blank into `unset`, and the
// host never spawns an empty path.
//
// Run: node probe/scripts/i0-empty-config-check.mjs
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
let failures = 0
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
  if (!ok) failures += 1
}

const client = readFileSync(join(root, 'client.js'), 'utf8')
const host = readFileSync(join(root, 'src', 'index.ts'), 'utf8')

// The client: a blank text value must become `unset`, not a `set` carrying ''.
check(/const cleared = typeof next === 'string' && next\.trim\(\) === ''/.test(client),
  'the panel treats a blank field as cleared')
check(/\{ op: 'unset', path: \[key\] \}/.test(client),
  'and writes that as an unset op')

// The host: a blank configured path must fall through to the default, not be spawned.
const configured = host.match(/const configuredBin = \(\): string => (.+)$/m)?.[1] ?? ''
check(/trim\(\)\s*\|\|\s*'codex'/.test(configured),
  'the host falls back to PATH when the configured path is blank', configured.trim())

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`)
process.exitCode = failures === 0 ? 0 : 1
