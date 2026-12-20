#!/usr/bin/env node
/** Read-only consistency gate for the generated probe index; --write is an explicit maintainer action. */
import { checkProbeIndex, writeProbeIndex } from './lib/probe-index.mjs'
const root = process.cwd()
if (process.argv.includes('--write')) { writeProbeIndex(root); console.log('probe index rewritten from single source'); process.exit(0) }
const result = checkProbeIndex(root)
if (!result.ok) { for (const error of result.errors) console.error(`FAIL: ${error}`); process.exitCode = 1 } else {
  console.log(`probe index ok: ${result.inventory.files.length} scripts, ${result.inventory.defaultFiles.length} default files, v023 ${result.inventory.v023.length}=${result.inventory.v023Default.length} default+${result.inventory.v023Independent.length} independent`)
}
