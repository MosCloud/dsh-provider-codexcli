#!/usr/bin/env node
// Sync the client-visible plugin version from package.json.
//
// package.json is the single source of truth. The client bundle is shipped as a
// plain file, so this build-time step updates its one marked constant and is a
// no-op when the version already agrees. Verification does not run this script:
// a stale client is caught by the render smoke instead of being fixed silently.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const version = pkg.version
if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) {
  throw new Error(`package.json version is not a valid semver string: ${JSON.stringify(version)}`)
}

const target = join(root, 'client.js')
const source = readFileSync(target, 'utf8')
const marker = '// @sync package.json version'
const pattern = /const PLUGIN_VERSION = '([^']*)'/g
const matches = [...source.matchAll(pattern)]
if (matches.length !== 1) {
  throw new Error(`client.js must contain exactly one PLUGIN_VERSION constant (found ${matches.length})`)
}
if (!source.includes(marker)) {
  throw new Error(`client.js is missing the ${marker} marker next to PLUGIN_VERSION`)
}

const current = matches[0][1]
if (current === version) process.exit(0)
if (!source.includes(`${marker}\n    const PLUGIN_VERSION = '${current}'`)) {
  throw new Error('client.js PLUGIN_VERSION is not formatted as the marked sync target')
}
writeFileSync(target, source.replace(pattern, `const PLUGIN_VERSION = '${version}'`), 'utf8')
console.log(`client.js version synced to ${version}`)
