#!/usr/bin/env node
// Remove the threads a development run left behind, without touching real conversations.
//
// Deleting the store row alone is not enough: the CLI rebuilds its index from the rollout
// files under `$CODEX_HOME/sessions`, so a row without its file (or a file without its
// row) comes back on the next scan. Both go.
//
// The filter is deliberately narrow — probe directories, and probe-shaped titles under
// /private/tmp. Anything that looks like a conversation (`User: …`, a review prompt) is
// left alone even when it sits in a probe directory.
//
// Run: node scripts/purge-probe-threads.mjs [--apply] [--limit N]
import { execFileSync } from 'node:child_process'
import { existsSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

const args = process.argv.slice(2)
const apply = args.includes('--apply')
const limitAt = args.indexOf('--limit')
const limit = limitAt === -1 ? Infinity : Number(args[limitAt + 1])
const home = process.env.CODEX_HOME ?? path.join(homedir(), '.codex')

/** Directories only a probe ever used. */
const PROBE_DIRS = [
  '/private/tmp/dsh-hold-probe',
  '/private/tmp/dsh-review-longhold',
  '/Users/zbw/Developer/dsh-provider-codexcli/probe',
]

/** Titles a probe produced under /private/tmp, where real work also happens. */
const PROBE_TITLE = /^(say hi|hi|x|say OK|reply with exactly: PONG0?|Run the shell command|Echo "hello"|Call dsh_|Make exactly two tool calls|Remember the codeword|Say your word|Reply with the single word)/

/** A conversation, whatever directory it ran in. */
const CONVERSATION = /^(User: |你是独立)/

const db = path.join(home, 'state_5.sqlite')
if (!existsSync(db)) {
  console.log(`no state database under ${home}`)
  process.exit(0)
}

const raw = execFileSync('sqlite3', ['-json', db,
  `select id, coalesce(cwd,'-') as cwd, coalesce(title,'') as title,
          coalesce(rollout_path,'') as rollout
   from threads where originator = 'codex_exec' and archived = 0 order by created_at;`,
], { encoding: 'utf8' }).trim()
const rows = raw === '' ? [] : JSON.parse(raw)

const doomed = rows.filter(row => {
  if (CONVERSATION.test(row.title)) return false
  if (PROBE_DIRS.some(dir => row.cwd === dir || row.cwd.startsWith(`${dir}/`))) return true
  return row.cwd === '/private/tmp' && PROBE_TITLE.test(row.title)
}).slice(0, limit)

if (doomed.length === 0) {
  console.log('nothing matches the probe filter')
  process.exit(0)
}

console.log(`${apply ? 'removing' : 'would remove'} ${doomed.length} thread(s)\n`)
for (const row of doomed) {
  const file = row.rollout === '' ? undefined : row.rollout
  console.log(`  ${row.id.slice(0, 8)}  ${row.cwd.slice(0, 40).padEnd(40)} ${row.title.slice(0, 40)}`)
  if (!apply) continue
  // The file first: a row without a file is rebuilt from nothing, a file without a row is
  // rebuilt into one.
  if (file !== undefined && existsSync(file)) {
    unlinkSync(file)
  }
}

if (!apply) {
  console.log('\nDry run. Re-run with --apply to remove them.')
  process.exit(0)
}

const { CodexAppServer } = await import('../lib/appserver.js')
const server = new CodexAppServer({
  bin: process.env.CODEX_BIN ?? 'codex',
  cwd: process.cwd(),
  clientVersion: '0.0.0-purge',
})
await server.start()
let removed = 0
try {
  for (const row of doomed) {
    try {
      await server.request('thread/delete', { threadId: row.id })
      removed += 1
    } catch (error) {
      console.log(`  could not delete ${row.id.slice(0, 8)}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
} finally {
  await server.stop().catch(() => {})
}

// Verify against the store rather than the replies.
const left = execFileSync('sqlite3', [db,
  `select count(*) from threads where id in (${doomed.map(row => `'${row.id}'`).join(',')});`,
], { encoding: 'utf8' }).trim()
console.log(`\nremoved ${removed} of ${doomed.length}; rows left in the store: ${left}`)
process.exitCode = left === '0' ? 0 : 1
