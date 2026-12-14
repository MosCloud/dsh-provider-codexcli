#!/usr/bin/env node
// Do the two dictionaries hold the same keys, and is each value in the right language?
//
// A duplicate key inside one dictionary is invisible: the later value wins silently, so the
// file looked fine while the English panel printed Chinese. Nothing in the render smoke can
// see that — by the time it runs, the wrong value is simply the value.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const source = readFileSync(join(root, 'client.js'), 'utf8')

/** Slice out one `const <name> = { ... }` block by brace matching. */
function dictionary(name) {
  const start = source.indexOf(`const ${name} = {`)
  if (start < 0) throw new Error(`dictionary ${name} not found`)
  let depth = 0
  for (let i = source.indexOf('{', start); i < source.length; i += 1) {
    if (source[i] === '{') depth += 1
    else if (source[i] === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  throw new Error(`dictionary ${name} has no closing brace`)
}

/** Keys in declaration order, with duplicates preserved. */
function keysOf(block) {
  return [...block.matchAll(/^\s{6}([a-zA-Z][\w]*):/gm)].map(match => match[1])
}

const failures = []
const seen = {}
for (const name of ['zh', 'en']) {
  const keys = keysOf(dictionary(name))
  seen[name] = new Set(keys)
  const duplicates = keys.filter((key, index) => keys.indexOf(key) !== index)
  if (duplicates.length > 0) failures.push(`${name}: duplicate key(s) ${[...new Set(duplicates)].join(', ')}`)
  console.log(`${name}: ${keys.length} keys`)
}

for (const [a, b] of [['zh', 'en'], ['en', 'zh']]) {
  const missing = [...seen[a]].filter(key => !seen[b].has(key))
  if (missing.length > 0) failures.push(`${b} is missing: ${missing.join(', ')}`)
}

// A Chinese value in the English dictionary is the exact bug this file exists for.
const english = dictionary('en')
const cjk = [...english.matchAll(/^\s{6}([a-zA-Z][\w]*):\s*'([^']*)'/gm)]
  .filter(([, , value]) => /[\u4e00-\u9fff]/.test(value))
  .map(([, key]) => key)
if (cjk.length > 0) failures.push(`en holds CJK text for: ${cjk.join(', ')}`)

if (failures.length > 0) {
  console.log('locale dictionaries are inconsistent:')
  for (const line of failures) console.log(`  ${line}`)
  process.exit(1)
}
console.log('locale dictionaries agree')
