/**
 * The Codex protocol evidence anchor.
 *
 * The generated directories are immutable evidence, so their version and digest
 * live in a manifest outside them. The digest covers sorted relative paths and
 * file contents, which also catches files being added to or removed from a tree.
 */
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, posix } from 'node:path'

export const ANCHOR_RELATIVE = 'probe/codex-schema.anchor.json'
export const ANCHOR_ALGORITHM =
  'sha256 over sorted files: relativePath + NUL + hex(sha256(file bytes)) + newline'
export const REQUIRED_ANCHOR_DIRECTORIES = [
  'probe/codex-schema',
  'probe/app-server-ts',
]

export function readCodexAnchor(root) {
  return JSON.parse(readFileSync(join(root, ANCHOR_RELATIVE), 'utf8'))
}

/** Return the deterministic file count and digest of one generated directory. */
export function digestDirectory(root, relativeDirectory) {
  const base = join(root, relativeDirectory)
  const files = []
  const walk = (absolute, relative) => {
    for (const name of readdirSync(absolute)) {
      const child = join(absolute, name)
      const childRelative = posix.join(relative, name)
      const stat = statSync(child)
      if (stat.isDirectory()) walk(child, childRelative)
      else if (stat.isFile()) files.push({ absolute: child, relative: childRelative })
    }
  }
  walk(base, '')
  files.sort((left, right) => left.relative < right.relative ? -1 : left.relative > right.relative ? 1 : 0)
  const hash = createHash('sha256')
  for (const file of files) {
    const contentHash = createHash('sha256').update(readFileSync(file.absolute)).digest('hex')
    hash.update(file.relative)
    hash.update('\0')
    hash.update(contentHash)
    hash.update('\n')
  }
  return { files: files.length, sha256: hash.digest('hex') }
}

/** Compare the recorded directories with the files currently in the checkout. */
export function checkCodexAnchor(root, anchor = readCodexAnchor(root)) {
  const problems = []
  if (anchor.algorithm !== ANCHOR_ALGORITHM) {
    problems.push(`unexpected digest algorithm ${JSON.stringify(anchor.algorithm)}`)
  }
  if (typeof anchor.codexVersion !== 'string' || !/^\d+\.\d+\.\d+$/.test(anchor.codexVersion)) {
    problems.push(`invalid anchored codexVersion ${JSON.stringify(anchor.codexVersion)}`)
  }
  const directories = anchor.directories
  if (directories === null || typeof directories !== 'object' || Array.isArray(directories)) {
    return [...problems, 'anchor has no directories mapping']
  }
  for (const required of REQUIRED_ANCHOR_DIRECTORIES) {
    if (!Object.hasOwn(directories, required)) problems.push(`${required}: missing from anchor`)
  }
  for (const [directory, expected] of Object.entries(directories)) {
    let actual
    try {
      actual = digestDirectory(root, directory)
    } catch (error) {
      problems.push(`${directory}: cannot digest (${error instanceof Error ? error.message : String(error)})`)
      continue
    }
    if (actual.files !== expected.files) {
      problems.push(`${directory}: expected ${expected.files} file(s), found ${actual.files}`)
    }
    if (actual.sha256 !== expected.sha256) {
      problems.push(`${directory}: digest ${actual.sha256} does not match anchor ${expected.sha256}`)
    }
  }
  if (Object.keys(directories).length === 0) problems.push('anchor records no directories')
  return problems
}
