#!/usr/bin/env node
// Is the committed build output the one the sources produce?
//
// `lib/` is tracked because DSH links a bundle directory and never runs a build: a clone
// without it yields a bundle whose `exports["."]` points at nothing, and the plugin simply
// does not appear. The cost of tracking it is drift — a source change that was never
// rebuilt, or a hand edit to the output. This step is what makes tracking it safe, so it
// runs after `build` in the gate: at that point `lib/` is exactly what the sources say, and
// any difference from the commit is a forgotten rebuild.
//
// Outside a git checkout (an unpacked copy, an installed package) there is nothing to
// compare against, so the check reports that and passes.
import { execFileSync } from 'node:child_process'

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

let inside = false
try {
  inside = git(['rev-parse', '--is-inside-work-tree']).trim() === 'true'
} catch {
  inside = false
}

if (!inside) {
  console.log('not a git checkout; nothing to compare')
  process.exit(0)
}

let changed
try {
  changed = git(['status', '--porcelain', '--', 'lib']).trim()
} catch (error) {
  console.log(`git could not report on lib/: ${error.message}`)
  process.exit(1)
}

if (changed === '') {
  console.log('committed build output matches the sources')
  process.exit(0)
}

console.log('the build output differs from the commit — commit the rebuilt lib/:')
for (const line of changed.split('\n').slice(0, 10)) console.log(`  ${line}`)
process.exit(1)
