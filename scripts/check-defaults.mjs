#!/usr/bin/env node
// Do the factory defaults in the bundle patch agree with the schema?
//
// They did not: the patch shipped idleRecycleMinutes: 10 / maxThreads: 8 while the schema
// and the documentation said 60 / 32. A reader installing the bundle therefore got the
// short window and the small pool — the two settings the thread-reuse work exists to widen
// — and nothing failed, because a patch value is a value, not a mistake.
//
// The schema is the single authority: this compares every numeric default the patch states
// against the default the schema declares for the same key.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const patch = readFileSync(join(root, 'cordis.patch.yml'), 'utf8')
const schema = readFileSync(join(root, 'src', 'index.ts'), 'utf8')

const failures = []
/** Every `key: <number>` a patch row states. */
for (const match of patch.matchAll(/^\s+([a-zA-Z][\w]*):\s*(\d+)\s*$/gm)) {
  const [, key, value] = match
  // The declaration chains validators (`z.number().min(1).default(60)`), so the pattern has
  // to allow anything between the type and the default rather than one call.
  const declared = schema.match(new RegExp(`^\\s*${key}:.*?\\.default\\((\\d+)\\)`, 'm'))
  if (declared === null) {
    // Skipping silently is what made the first version of this check pass on a wrong
    // patch: a key the schema does not declare numerically is a key nobody compared.
    failures.push(`${key}: the patch states a number the schema does not default`)
    continue
  }
  if (Number(value) !== Number(declared[1])) {
    failures.push(`${key}: patch says ${value}, the schema says ${declared[1]}`)
  } else {
    console.log(`${key}: ${value} (agrees with the schema)`)
  }
}

if (failures.length > 0) {
  console.log('the factory defaults disagree with the schema:')
  for (const line of failures) console.log(`  ${line}`)
  process.exit(1)
}
console.log('factory defaults match the schema')
