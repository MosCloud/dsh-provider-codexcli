#!/usr/bin/env node
// Move the threads this plugin started *before* grouping existed into the DSH group.
//
// Dry run by default: it prints what it would move and touches nothing. `--apply` does
// the move through the CLI's own RPC, so the store stays consistent.
//
// The filter is the client name this plugin reports (`codex_exec`), which is also what a
// non-interactive `codex exec` run reports — so the list is shown before anything moves,
// and `--originator` overrides it.
//
// Run: node scripts/file-existing-threads.mjs [--apply] [--section DSH] [--originator codex_exec]
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

const args = process.argv.slice(2)
const apply = args.includes('--apply')
const option = name => {
  const at = args.indexOf(`--${name}`)
  return at === -1 ? undefined : args[at + 1]
}
const sectionName = option('section') ?? 'DSH'
const originator = option('originator') ?? 'codex_exec'
const cwdFilter = option('cwd')
const home = process.env.CODEX_HOME ?? path.join(homedir(), '.codex')

/** The state database, whichever generation it is. */
function stateDb() {
  for (const name of ['state_5.sqlite', 'state_4.sqlite', 'state_3.sqlite']) {
    const candidate = path.join(home, name)
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

const db = stateDb()
if (db === undefined) {
  console.log(`no state database under ${home}; nothing to file`)
  process.exit(0)
}

// JSON, not `|`-separated: a title can contain the separator, and a shifted column is a
// silent way to move the wrong thread.
const query = `select id, coalesce(cwd, '-') as cwd, coalesce(thread_section_id, '-') as section,
       coalesce(title, '') as title
from threads
where originator = '${originator.replace(/'/g, "''")}' and archived = 0
${cwdFilter === undefined ? '' : `  and cwd like '${cwdFilter.replace(/'/g, "''")}%'`}
order by created_at;`
const raw = execFileSync('sqlite3', ['-json', db, query], { encoding: 'utf8' }).trim()
const threads = raw === '' ? [] : JSON.parse(raw)

if (threads.length === 0) {
  console.log(`no unarchived threads with originator "${originator}"${cwdFilter === undefined ? '' : ` under ${cwdFilter}`}`)
  process.exit(0)
}

console.log(`database : ${db}`)
console.log(`section  : ${sectionName}`)
console.log(`matched  : ${threads.length} thread(s) from "${originator}"${cwdFilter === undefined ? '' : ` under ${cwdFilter}`}, not archived\n`)
for (const thread of threads) {
  const where = thread.section === '-' ? 'unfiled' : `section ${String(thread.section).slice(0, 8)}`
  console.log(`  ${thread.id.slice(0, 8)}  ${where.padEnd(16)} ${thread.cwd.padEnd(40)} ${thread.title.slice(0, 40)}`)
}

if (!apply) {
  console.log('\nDry run. Re-run with --apply to move these threads into the group.')
  process.exit(0)
}

// The move goes through the CLI so its own store and indexes stay in step; writing the
// database directly would leave the app's caches disagreeing with it.
const { CodexAppServer } = await import('../lib/appserver.js')
const server = new CodexAppServer({
  bin: process.env.CODEX_BIN ?? 'codex',
  cwd: process.cwd(),
  clientVersion: '0.0.0-file-existing',
})
await server.start()
try {
  const listed = await server.request('threadSection/list', {})
  const existing = (listed?.data ?? []).find(entry => entry.name === sectionName)?.id
  const sectionId = existing ?? (await server.request('threadSection/create', { name: sectionName }))?.section?.id
  if (typeof sectionId !== 'string') {
    console.log('could not resolve the group; nothing moved')
    process.exitCode = 1
  } else {
    let moved = 0
    for (const thread of threads) {
      try {
        await server.request('thread/section/move', { threadId: thread.id, sectionId })
        moved += 1
      } catch (error) {
        console.log(`  skipped ${thread.id.slice(0, 8)}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    console.log(`\nmoved ${moved} of ${threads.length} thread(s) into "${sectionName}"`)
  }
} finally {
  await server.stop().catch(() => {})
}
