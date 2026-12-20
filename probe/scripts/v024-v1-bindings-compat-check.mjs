#!/usr/bin/env node
// Step 5: legacy v1 bindings compatibility + first-write original-byte preservation.
import { mkdir as fsMkdir, open as fsOpen, readFile as fsReadFile, rename as fsRename, rm as fsRm, stat as fsStat, writeFile as fsWriteFile, lstat as fsLstat, utimes as fsUtimes } from 'node:fs/promises'
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const storeSpec = process.env.V024_STORE_MODULE
const storeModule = storeSpec ? await import(pathToFileURL(storeSpec).href) : await import('../../lib/binding-store.js')
const { BindingStore } = storeModule
const { SessionCoordinator } = await import('../../lib/session-coordinator.js')
const { CodexChatAdapter } = await import('../../lib/adapter.js')

let failed = 0
const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const NOW = 1_800_000_000_000
const dir = mkdtempSync(join(tmpdir(), 'v024-v1-bindings-'))
const filePath = join(dir, 'bindings.json')
const backupPath = `${filePath}.legacy-v1.orig`
const digest = ch => ch.repeat(64)
const binding = (threadId, turnId, lastUsed = NOW) => ({ threadId, frontierMessageCount: 1, frontierDigest: digest('a'), lastAnswerDigest: digest('b'), lastTurnId: turnId, lastUsed })
const row4 = (threadId = 'old-thread', lastUsed = NOW - 500) => ({ threadId, sentUserMessages: 2, awaitingFirstTurn: false, lastUsed })
const row6 = (threadId = 'old-six', lastUsed = NOW - 400) => ({ ...row4(threadId, lastUsed), cwd: '', mode: 'workspace-write' })
const user = text => ({ role: 'user', content: [{ type: 'text', text }] })
const assistant = (text = 'ok') => ({ role: 'assistant', content: [{ type: 'text', text }] })
const writeRaw = async (content, mode = 0o600) => { await fsWriteFile(filePath, content, { mode }) }
const writeV1 = async rows => writeRaw(JSON.stringify({ v: 1, bindings: rows }))
const makeStore = (options = {}) => new BindingStore({ filePath, now: () => NOW, timeoutMs: options.timeoutMs ?? 800, ...options })
const reset = async () => { rmSync(filePath, { force: true }); rmSync(backupPath, { force: true, recursive: true }) }
const readBackup = () => fsReadFile(backupPath)
const readDoc = async () => JSON.parse(await fsReadFile(filePath, 'utf8'))
function logIo(events, overrides = {}) {
  return {
    readFile: (path, encoding) => fsReadFile(path, encoding),
    mkdir: (path, options) => fsMkdir(path, options),
    writeFile: async (path, data, options) => { events.push(`write:${path.endsWith('.tmp') ? 'target-temp' : 'other'}`); return await fsWriteFile(path, data, options) },
    rename: async (from, to) => { events.push('rename:target'); return await fsRename(from, to) },
    rm: (path, options) => fsRm(path, options),
    readFileBytes: async path => { events.push(`readbytes:${path === backupPath ? 'backup' : path === filePath ? 'source' : 'other'}`); return await fsReadFile(path) },
    lstat: async path => { events.push(`lstat:${path === backupPath ? 'backup' : 'other'}`); return await fsLstat(path) },
    openExclusive: async (path, mode) => {
      events.push('backup:open')
      const handle = await fsOpen(path, 'wx', mode)
      return {
        write: async data => { events.push('backup:write'); return await handle.write(data) },
        sync: async () => { events.push('backup:sync'); return await handle.sync() },
        close: async () => { events.push('backup:close'); return await handle.close() },
      }
    },
    ...overrides,
  }
}

try {
  // 1. Valid v1 forms: four/six/mixed, empty, expired-but-valid, lastUsed=0, cwd="".
  const validDocs = [
    ['four-field', { s4: row4() }],
    ['six-field', { s6: row6() }],
    ['mixed four/six', { s4: row4(), s6: row6() }],
    ['empty table', {}],
    ['expired valid row', { old: row4('old-expired', 0) }],
    ['lastUsed zero positive', { s0: row4('old-zero', 0) }],
  ]
  for (const [label, rows] of validDocs) {
    await reset(); await writeV1(rows); const before = await fsReadFile(filePath)
    const store = makeStore(); const loaded = await store.load()
    check(loaded.storeReadable && loaded.storeDiagnostic === 'legacy-v1-pending' && Object.keys(loaded.bindings).length === 0
      && loaded.placement === null && loaded.placementStatus === 'missing' && store.isReadable()
      && !existsSync(backupPath) && (await fsReadFile(filePath)).equals(before),
    `${label}: valid v1 loads readable/empty, no resume synthesis, zero writes/backup on load`, JSON.stringify(loaded))
    store.close()
  }

  // 2. Invalid v1 / bad JSON / invalid UTF-8 / unknown version / read error: whole table blocked, bytes untouched.
  const invalidCases = [
    ['bad row shape', JSON.stringify({ v: 1, bindings: { s: { threadId: 'x' } } })],
    ['half extension cwd only', JSON.stringify({ v: 1, bindings: { s: { ...row4(), cwd: '/tmp' } } })],
    ['half extension mode only', JSON.stringify({ v: 1, bindings: { s: { ...row4(), mode: 'read-only' } } })],
    ['unknown field', JSON.stringify({ v: 1, bindings: { s: { ...row4(), extra: 1 } } })],
    ['negative lastUsed', JSON.stringify({ v: 1, bindings: { s: { ...row4(), lastUsed: -1 } } })],
    ['fractional lastUsed', JSON.stringify({ v: 1, bindings: { s: { ...row4(), lastUsed: 1.5 } } })],
    ['unsafe lastUsed', JSON.stringify({ v: 1, bindings: { s: { ...row4(), lastUsed: 2 ** 53 } } })],
    ['expired bad row still blocks', JSON.stringify({ v: 1, bindings: { stale: { ...row4('old', 0), awaitingFirstTurn: 'yes' } } })],
    ['bad mode', JSON.stringify({ v: 1, bindings: { s: { ...row4(), cwd: '', mode: 'chat' } } })],
    ['extra top-level field', JSON.stringify({ v: 1, bindings: {}, placement: null })],
    ['bad JSON', '{not json'],
    ['v99', JSON.stringify({ v: 99, bindings: {} })],
  ]
  for (const [label, text] of invalidCases) {
    await reset(); await writeRaw(text)
    const store = makeStore(); const loaded = await store.load()
    const ack = await store.commitBinding({ sessionId: 's', binding: binding('new', 'turn') })
    check(!loaded.storeReadable && loaded.storeDiagnostic !== undefined && !store.isReadable() && !ack.ok
      && (await fsReadFile(filePath, 'utf8')) === text && !existsSync(backupPath),
    `${label}: storeReadable=false, specific diagnostic, writes refused, original bytes/backup untouched`, JSON.stringify({ loaded, ack }))
    store.close()
  }
  await reset(); await fsWriteFile(filePath, Buffer.from([0x7b, 0x22, 0x76, 0x22, 0x3a, 0x31, 0xff, 0x7d]))
  {
    const store = makeStore(); const loaded = await store.load()
    check(!loaded.storeReadable && loaded.storeDiagnostic === 'invalid-utf8', 'invalid UTF-8 is rejected by strict decode', JSON.stringify(loaded))
    store.close()
  }
  await reset()
  {
    const secret = 'OTHER-SESSION-\n-LEAK-π'
    const brokenRow = { threadId: 'old', sentUserMessages: -1, awaitingFirstTurn: false, lastUsed: NOW }
    await writeV1({ [secret]: brokenRow })
    const store = makeStore(); const loaded = await store.load(); const coordinator = new SessionCoordinator(store)
    const block = coordinator.persistenceBlock('unrelated-session')
    check(!loaded.storeReadable && loaded.storeDiagnostic?.includes('row-1') === true
      && block?.permanent === true && !String(block?.detail).includes('OTHER-SESSION') && !String(block?.detail).includes('LEAK')
      && !String(block?.detail).includes('\n') && !String(block?.detail).includes('/'),
    'invalid v1 row diagnostic is sanitized: fixed reason+row index, no raw session key/newline/path leaks to unrelated session', JSON.stringify({ loaded, block }))
    store.close()
  }
  await reset()
  {
    const store = makeStore({ io: { ...logIo([]), readFile: async () => { throw Object.assign(new Error('EIO'), { code: 'EIO' }) }, readFileBytes: async () => { throw Object.assign(new Error('EIO'), { code: 'EIO' }) } } })
    const loaded = await store.load()
    check(!loaded.storeReadable && loaded.storeDiagnostic?.startsWith('read_failed') === true && !(await store.commitBinding({ sessionId: 's', binding: binding('t', 'u') })).ok,
      'read failure yields readable=false and refuses writes', JSON.stringify(loaded))
    store.close()
  }

  // 3. First write: exact original bytes incl non-ASCII/CRLF/no trailing newline, backup before temp/rename, legacy rows dropped in v2.
  {
    await reset()
    const original = Buffer.from('{\r\n  "v": 1,\r\n  "bindings": {\r\n    "旧会话-α": { "threadId": "老线程-β", "sentUserMessages": 2, "awaitingFirstTurn": false, "lastUsed": 1800000000000, "cwd": "", "mode": "read-only" }\r\n  }\r\n}', 'utf8')
    await writeRaw(original)
    const events = []
    const store = makeStore({ io: logIo(events) })
    const loaded = await store.load()
    const ack = await store.commitBinding({ sessionId: 'fresh', binding: binding('thread-new', 'turn-new') })
    const doc = await readDoc(); const saved = await readBackup()
    check(loaded.storeReadable && ack.ok && saved.equals(original) && (statSync(backupPath).mode & 0o777) === 0o600,
      'first write preserves exact original bytes (CRLF/non-ASCII/no newline) in 0600 backup', JSON.stringify({ ack, savedBytes: saved.length, mode: (statSync(backupPath).mode & 0o777).toString(8) }))
    check(doc.v === 2 && Object.keys(doc.bindings).join(',') === 'fresh' && doc.bindings.fresh.threadId === 'thread-new' && !JSON.stringify(doc).includes('老线程'),
      'successful first replacement contains only the new active v2 binding, no legacy rows', JSON.stringify(Object.keys(doc.bindings)))
    const order = events.filter(e => ['backup:open', 'backup:write', 'backup:sync', 'backup:close', 'write:target-temp', 'rename:target'].includes(e))
    check(JSON.stringify(order) === JSON.stringify(['backup:open', 'backup:write', 'backup:sync', 'backup:close', 'write:target-temp', 'rename:target'])
      && store.isReadable() && store.getPersistenceDiagnostic() === 'migrated-v2',
    'write sequence is backup open/write/sync/close, temp write, then rename', JSON.stringify(order))
    store.close()
  }

  // 4. Journal-first write also goes through backup path.
  {
    await reset(); await writeV1({ old: row4() }); const original = await fsReadFile(filePath)
    const store = makeStore(); await store.load()
    const ack = await store.updateJournal({ journal: { add: { token: 'j1', kind: 'create', sectionName: 'DSH', startedAt: NOW } } })
    check(ack.ok && (await readBackup()).equals(original) && (await readDoc()).v === 2 && Object.keys((await readDoc()).bindings).length === 0,
      'first write through updateJournal (journal create) also backs up original bytes before v2 write', JSON.stringify({ ack }))
    store.close()
  }

  // 5. Valid same-byte backup reused; conflicting/truncated/symlink/permission/directory backups fail closed without overwrite.
  {
    await reset(); await writeV1({ old: row4() }); const original = await fsReadFile(filePath); await fsWriteFile(backupPath, original, { mode: 0o600 })
    const events = []; const store = makeStore({ io: logIo(events) }); await store.load()
    const ack = await store.commitBinding({ sessionId: 'fresh', binding: binding('thread-new', 'turn-new') })
    check(ack.ok && !events.includes('backup:open') && (await readBackup()).equals(original), 'existing trusted backup with identical bytes is reused without re-creation', JSON.stringify(events.filter(e => e.startsWith('backup'))))
    store.close()
  }
  for (const [label, mutate] of [
    ['different bytes', async () => fsWriteFile(backupPath, 'different backup', { mode: 0o600 })],
    ['truncated bytes', async () => { const b = await fsReadFile(filePath); await fsWriteFile(backupPath, b.subarray(0, 10), { mode: 0o600 }) }],
    ['loose permissions 0644', async () => { const b = await fsReadFile(filePath); await fsWriteFile(backupPath, b, { mode: 0o600 }); await import('node:fs/promises').then(fs => fs.chmod(backupPath, 0o644)) }],
    ['directory', async () => { await fsMkdir(backupPath, { recursive: true }) }],
    ['symlink', async () => { const target = join(dir, 'symlink-target'); await fsWriteFile(target, await fsReadFile(filePath), { mode: 0o600 }); await import('node:fs/promises').then(fs => fs.symlink(target, backupPath)) }],
  ]) {
    await reset(); await writeV1({ old: row4() }); await mutate(); const before = await fsReadFile(filePath)
    const backupBefore = await fsLstat(backupPath).catch(() => undefined)
    const backupBytes = backupBefore?.isFile() ? await fsReadFile(backupPath) : undefined
    const store = makeStore(); await store.load()
    const a = await store.commitBinding({ sessionId: 'A', binding: binding('thread-a', 'turn-a') })
    const b = await store.commitBinding({ sessionId: 'B', binding: binding('thread-b', 'turn-b') })
    const afterStat = await fsLstat(backupPath).catch(() => undefined)
    const afterBytes = afterStat?.isFile() ? await fsReadFile(backupPath) : undefined
    const sameType = afterStat !== undefined && backupBefore !== undefined
      && afterStat.isFile() === backupBefore.isFile() && afterStat.isSymbolicLink() === backupBefore.isSymbolicLink()
      && afterStat.isDirectory() === backupBefore.isDirectory()
    const sameBytesOrLink = backupBefore?.isSymbolicLink() ? true : afterBytes === undefined ? backupBefore?.isFile() !== true : Buffer.compare(afterBytes, backupBytes ?? Buffer.alloc(0)) === 0
    check(!a.ok && a.code === 'write_failed' && !b.ok && b.code === 'unavailable' && store.getMigrationFailure()?.includes('legacy v1 migration failed') === true
      && !store.isReadable() && !(await store.flush()).ok && (await fsReadFile(filePath)).equals(before) && sameType && sameBytesOrLink,
    `${label} backup: first write fails, second queued op is fenced unavailable, backup entry type/content and original v1 untouched`, JSON.stringify({ a, b, failure: store.getMigrationFailure(), sameType, sameBytesOrLink }))
    store.close()
  }

  // 6. Ordinary write failure after backup creation fences other queued session; new instance with same v1+backup recovers/reuses.
  {
    await reset(); await writeV1({ old: row4() }); const original = await fsReadFile(filePath)
    let targetWrites = 0
    const store = makeStore({ io: logIo([], { writeFile: async (path, data, opts) => {
      if (path === filePath) return await fsWriteFile(path, data, opts)
      targetWrites += 1
      if (targetWrites === 1) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
      return await fsWriteFile(path, data, opts)
    } }) })
    await store.load()
    const pA = store.commitBinding({ sessionId: 'A', binding: binding('thread-a', 'turn-a') })
    const pB = store.commitBinding({ sessionId: 'B', binding: binding('thread-b', 'turn-b') })
    const [a, b] = await Promise.all([pA, pB])
    check(!a.ok && a.code === 'write_failed' && !b.ok && b.code === 'unavailable' && targetWrites === 1
      && (await readBackup()).equals(original) && (await fsReadFile(filePath)).equals(original) && !store.isReadable(),
    'temporary write failure enters permanent migration fence; queued B never attempts replacement', JSON.stringify({ a, b, targetWrites }))
    const pLater = await store.commitBinding({ sessionId: 'C', binding: binding('thread-c', 'turn-c') })
    check(!pLater.ok && pLater.code === 'unavailable' && targetWrites === 1 && !store.isReadable(), 'later new session also refused in the same instance')
    const restarted = makeStore(); const reloaded = await restarted.load(); const events2 = []
    restarted.io = logIo(events2)
    const retry = await restarted.commitBinding({ sessionId: 'B', binding: binding('thread-b', 'turn-b') })
    check(reloaded.storeReadable && retry.ok && !events2.includes('backup:open') && (await readDoc()).bindings.B?.threadId === 'thread-b' && (await readBackup()).equals(original),
      'restarted store reloads original v1, reuses intact backup and can migrate on new explicit write', JSON.stringify({ retry, backupOpen: events2.includes('backup:open') }))
    store.close(); restarted.close()
  }

  // 7. First write rename explicit failure / unknown outcome / timeout late failure/success; source changed/disappeared; external v99 overwrite.
  for (const mode of ['rename-fail', 'rename-unknown']) {
    await reset(); await writeV1({ old: row4() }); const original = await fsReadFile(filePath)
    let targetWrites = 0; let renameCalls = 0; let renameAttempted = false
    const store = makeStore({ io: logIo([], {
      writeFile: async (path, data, opts) => { if (path !== filePath) targetWrites += 1; return await fsWriteFile(path, data, opts) },
      rename: async (from, to) => {
        renameCalls += 1; renameAttempted = true
        if (mode === 'rename-unknown') { await fsRename(from, to); throw Object.assign(new Error('rename reported EIO after apply'), { code: 'EIO' }) }
        throw Object.assign(new Error('rename rejected before commit'), { code: 'EIO' })
      },
      readFile: async (path, encoding) => { if (mode === 'rename-unknown' && renameAttempted) throw Object.assign(new Error('readback EIO'), { code: 'EIO' }); return await fsReadFile(path, encoding) },
      readFileBytes: async path => { if (mode === 'rename-unknown' && renameAttempted) throw Object.assign(new Error('readback EIO'), { code: 'EIO' }); return await fsReadFile(path) },
      lstat: async path => await fsLstat(path),
    }) })
    await store.load()
    const pA = store.commitBinding({ sessionId: 'A', binding: binding('thread-a', 'turn-a') })
    const pB = store.commitBinding({ sessionId: 'B', binding: binding('thread-b', 'turn-b') })
    const [a, b] = await Promise.all([pA, pB])
    if (mode === 'rename-unknown') {
      check(!a.ok && a.code === 'unknown' && !b.ok && b.code === 'unavailable' && renameCalls === 1 && targetWrites === 1 && !store.isReadable()
        && (await readBackup()).equals(original), 'unknown rename outcome fences both queued sessions and reports unknown', JSON.stringify({ a, b, renameCalls }))
    } else {
      check(!a.ok && a.code === 'write_failed' && !b.ok && b.code === 'unavailable' && renameCalls === 1 && targetWrites === 1 && !store.isReadable()
        && (await fsReadFile(filePath)).equals(original) && (await readBackup()).equals(original), 'clear rename failure fences migration and preserves original v1', JSON.stringify({ a, b }))
    }
    store.close()
  }

  // 7b. Bytewise rename reconciliation: valid U+FFFD replacement confirmed only by exact bytes; corrupted readback is unknown.
  {
    await reset(); await writeV1({ old: row4() }); const original = await fsReadFile(filePath)
    let renameCalls = 0
    const store = makeStore({ io: logIo([], {
      rename: async (from, to) => { renameCalls += 1; await fsRename(from, to); throw Object.assign(new Error('applied then EIO'), { code: 'EIO' }) },
    }) })
    await store.load()
    const ack = await store.commitBinding({ sessionId: 's-\uFFFD', binding: binding('thread-\uFFFD', 'turn-\uFFFD') })
    const reloaded = makeStore(); const loadedAgain = await reloaded.load()
    check(ack.ok && renameCalls === 1 && store.getPersistenceDiagnostic() === 'migrated-v2'
      && (await readBackup()).equals(original) && reloaded.isReadable() && loadedAgain.storeReadable,
      'rename applied then EIO with valid U+FFFD bytes is confirmed bytewise', JSON.stringify({ ack, loadedAgain }))
    reloaded.close(); store.close()
  }
  {
    await reset(); await writeV1({ old: row4() }); const original = await fsReadFile(filePath)
    const store = makeStore({ io: logIo([], {
      rename: async (from, to) => {
        await fsRename(from, to)
        // Replace the intended document with invalid UTF-8 at the same path before reporting EIO.
        await fsWriteFile(filePath, Buffer.from([0x7b, 0x22, 0xff, 0xfe, 0x22, 0x7d]))
        throw Object.assign(new Error('applied but corrupted readback'), { code: 'EIO' })
      },
    }) })
    await store.load()
    const ack = await store.commitBinding({ sessionId: 's-\uFFFD', binding: binding('thread-\uFFFD', 'turn-\uFFFD') })
    const reloaded = makeStore(); const loadedAgain = await reloaded.load()
    check(!ack.ok && ack.code === 'unknown' && !store.isReadable() && store.getMigrationFailure()?.includes('rename outcome unknown') === true
      && (await readBackup()).equals(original) && !loadedAgain.storeReadable && loadedAgain.storeDiagnostic === 'invalid-utf8',
    'rename error with corrupted invalid-UTF8 readback is unknown+fenced, never falsely migrated/success', JSON.stringify({ ack, failure: store.getMigrationFailure(), loadedAgain }))
    reloaded.close(); store.close()
  }
  for (const change of ['changed', 'deleted']) {
    await reset(); await writeV1({ old: row4() }); const original = await fsReadFile(filePath)
    const store = makeStore(); await store.load()
    if (change === 'changed') await writeRaw(JSON.stringify({ v: 99, bindings: {} })) // external v99 swap after load
    else rmSync(filePath, { force: true })
    const external = change === 'changed' ? await fsReadFile(filePath) : undefined
    const ack = await store.commitBinding({ sessionId: 'A', binding: binding('thread-a', 'turn-a') })
    check(!ack.ok && ack.code === 'write_failed' && !store.isReadable() && (await readBackup()).equals(original)
      && (external === undefined ? !existsSync(filePath) : (await fsReadFile(filePath)).equals(external)),
    `source ${change} before first rename rejects without overwrite and preserves loaded original backup`, JSON.stringify(ack))
    store.close()
  }

  // 8. Timeout path keeps late settlement semantics and permanent migration fence if late fails.
  {
    await reset(); await writeV1({ old: row4() }); const original = await fsReadFile(filePath)
    let releaseRename; let renameAttempted = false
    const gate = new Promise(resolve => { releaseRename = resolve })
    const store = makeStore({ timeoutMs: 80, io: logIo([], {
      rename: async (from, to) => { renameAttempted = true; await gate; await fsRename(from, to); throw Object.assign(new Error('late rename reported EIO after apply'), { code: 'EIO' }) },
      readFile: async (path, encoding) => { if (renameAttempted) throw Object.assign(new Error('late read EIO'), { code: 'EIO' }); return await fsReadFile(path, encoding) },
      readFileBytes: async path => { if (renameAttempted) throw Object.assign(new Error('late read EIO'), { code: 'EIO' }); return await fsReadFile(path) },
      lstat: async path => await fsLstat(path),
    }) })
    await store.load()
    const pA = store.commitBinding({ sessionId: 'A', binding: binding('thread-a', 'turn-a') })
    const a = await pA
    const pB = store.commitBinding({ sessionId: 'B', binding: binding('thread-b', 'turn-b') })
    const tempBlock = new SessionCoordinator(store).persistenceBlock('A')
    releaseRename()
    const b = await pB
    const permBlock = new SessionCoordinator(store).persistenceBlock('C')
    check(!a.ok && a.code === 'timeout' && !b.ok && b.code === 'unavailable' && (await readBackup()).equals(original),
      'timeout yields timeout ack and fences queued B after late settlement', JSON.stringify({ a, b, tempBlock, permBlock }))
    check(tempBlock?.permanent === false && tempBlock.detail === 'legacy-v1-pending' && permBlock?.permanent === true
      && permBlock.detail?.includes('rename outcome unknown') === true && !String(permBlock.detail).includes('/'),
    'coordinator distinguishes temporary timeout retry block from permanent sanitized migration fence', JSON.stringify({ tempBlock, permBlock }))
    await new Promise(resolve => setTimeout(resolve, 80))
    const late = await store.commitBinding({ sessionId: 'C', binding: binding('thread-c', 'turn-c') })
    const targetAfter = JSON.parse(await fsReadFile(filePath, 'utf8'))
    check(!store.isReadable() && !late.ok && late.code === 'unavailable' && store.getMigrationFailure() !== undefined
      && targetAfter.v === 2 && (await readBackup()).equals(original),
      'late unknown rename keeps permanent migration fence after settlement and never clears it; target may hold unconfirmed v2 but backup remains original', JSON.stringify({ late, failure: store.getMigrationFailure(), targetV: targetAfter.v }))
    store.close()
    const restarted = makeStore(); const reloaded = await restarted.load()
    check(reloaded.storeReadable && restarted.isReadable() && (await readBackup()).equals(original)
      && Object.keys(reloaded.bindings).length === 1,
      'a new store instance reloads the unconfirmed v2 document left by late rename and retains original v1 backup', JSON.stringify({ keys: Object.keys(reloaded.bindings), diag: reloaded.storeDiagnostic }))
    restarted.close()
  }

  // 8b. First migration timeout with late success: target/backup settle as v2; only timeout ack for A; new store reload sees both committed rows.
  {
    await reset(); await writeV1({ old: row4() }); const original = await fsReadFile(filePath)
    let releaseRename
    const gate = new Promise(resolve => { releaseRename = resolve })
    const store = makeStore({ timeoutMs: 60, io: logIo([], {
      rename: async (from, to) => { await gate; await fsRename(from, to) },
      lstat: async path => await fsLstat(path),
    }) })
    await store.load()
    const pA = store.commitBinding({ sessionId: 'A', binding: binding('thread-a', 'turn-a') })
    const a = await pA
    const pB = store.commitBinding({ sessionId: 'B', binding: binding('thread-b', 'turn-b') })
    releaseRename()
    const b = await pB
    await new Promise(resolve => setTimeout(resolve, 40))
    const reloaded = makeStore(); const loaded = await reloaded.load()
    check(!a.ok && a.code === 'timeout' && b.ok && b.sessionId === 'B' && loaded.storeReadable
      && loaded.bindings.A?.threadId === 'thread-a' && loaded.bindings.B?.threadId === 'thread-b'
      && (await readBackup()).equals(original),
    'late successful first migration settles v2, queued B succeeds after A, new store reloads both committed rows with original backup', JSON.stringify({ a, b, keys: Object.keys(loaded.bindings) }))
    reloaded.close(); store.close()
  }

  // 9. Missing and normal v2 remain untouched by legacy backup logic.
  {
    await reset(); const missing = makeStore(); const lm = await missing.load(); const am = await missing.commitBinding({ sessionId: 's', binding: binding('thread-s', 'turn-s') })
    check(lm.storeReadable && am.ok && !existsSync(backupPath), 'missing-file first write remains v2-only with no legacy backup')
    const v2 = makeStore(); const l2 = await v2.load(); const a2 = await v2.commitBinding({ sessionId: 's2', binding: binding('thread-2', 'turn-2') })
    check(l2.storeReadable && a2.ok && !existsSync(backupPath) && (await readDoc()).v === 2, 'normal v2 write keeps existing behavior and no legacy backup')
    missing.close(); v2.close()
  }

  // 10. Production adapter + SessionCoordinator: v1 old thread never resumed; first write new binding; concurrent second adapter shares same store.
  class FakeServer {
    constructor(prefix = 'new-thread') { this.running = true; this.handlers = new Set(); this.requests = []; this.threads = 0; this.turns = 0; this.prefix = prefix }
    onNotification(handler) { this.handlers.add(handler); return () => this.handlers.delete(handler) }
    emit(method, params) { for (const handler of [...this.handlers]) handler(method, params) }
    async stop() { this.running = false }
    async request(method, params) {
      this.requests.push({ method, params })
      if (method === 'thread/start') return { thread: { id: `${this.prefix}-${++this.threads}` } }
      if (method === 'thread/resume' || method === 'thread/delete' || method === 'thread/turns/list') throw new Error(`legacy RPC must not happen: ${method}`)
      if (method === 'turn/start') {
        this.turns += 1
        const turnId = `turn-${this.turns}`
        const threadId = params.threadId
        setTimeout(() => {
          this.emit('item/agentMessage/delta', { threadId, turnId, itemId: 'm1', delta: 'OK' })
          this.emit('item/completed', { threadId, turnId, completedAtMs: Date.now(), item: { type: 'agentMessage', id: 'm1', text: 'OK', phase: 'final_answer' } })
          this.emit('turn/completed', { threadId, turn: { id: turnId, status: 'completed', items: [] } })
        }, 0)
        return { turn: { id: turnId, status: 'inProgress', items: [] } }
      }
      throw new Error(`unexpected fake RPC ${method}`)
    }
  }
  const makeAdapter = (server, coordinator) => new CodexChatAdapter(
    { provider: 'codex-cli-work', displayName: 'probe', serviceTier: 'default', mode: 'chat' },
    () => server, {}, {
      cwd: () => '/tmp', idleRecycleMs: () => 600_000, maxThreads: () => 8, enabledModels: () => [],
      sessionSurface: () => ({ mode: 'read-only', cwd: '/tmp' }), ensureServer: async () => server,
      serverStopNotice: () => undefined, sessionCoordinator: coordinator, bindingsReady: async () => {},
    }, 2_000, { warn: () => {} },
  )
  const runTurn = async (adapter, sessionId, messages = [user('hello')]) => {
    let text = ''; let reason; let error
    try {
      for await (const chunk of adapter.stream({
        model: 'gpt-6.3-astra', reasoningEffort: 'low', sessionId,
        messages,
      })) {
        if (chunk.type === 'text-delta') text += chunk.text
        if (chunk.type === 'finish') reason = chunk.reason
      }
    } catch (caught) { error = caught }
    return { text, reason, error }
  }
  {
    await reset(); await writeV1({ 'legacy-session': row4('old-thread', NOW - 1000), 'legacy-six': row6('old-six', NOW - 2000) })
    const original = await fsReadFile(filePath)
    const store = makeStore({ timeoutMs: 1000 }); const loaded = await store.load(); const coordinator = new SessionCoordinator(store)
    const serverA = new FakeServer('work-a-thread'); const serverB = new FakeServer('work-b-thread')
    const adapterA = makeAdapter(serverA, coordinator); const adapterB = makeAdapter(serverB, coordinator)
    adapterA.importBindings(loaded.bindings); adapterB.importBindings(loaded.bindings)
    const [resultA, resultB] = await Promise.all([runTurn(adapterA, 'legacy-session'), runTurn(adapterB, 'legacy-six')])
    const doc = await readDoc()
    check(resultA.error === undefined && resultA.text === 'OK' && resultA.reason?.kind === 'stop'
      && resultB.error === undefined && resultB.text === 'OK' && resultB.reason?.kind === 'stop'
      && serverA.requests.some(r => r.method === 'thread/start') && serverB.requests.some(r => r.method === 'thread/start')
      && ![...serverA.requests, ...serverB.requests].some(r => ['thread/resume', 'thread/turns/list', 'thread/delete'].includes(r.method))
      && doc.v === 2 && doc.bindings['legacy-session']?.threadId === 'work-a-thread-1' && doc.bindings['legacy-six']?.threadId === 'work-b-thread-1'
      && Object.values(doc.bindings).every(b => b.threadId !== 'old-thread' && b.threadId !== 'old-six')
      && (await readBackup()).equals(original),
    'two real adapters share coordinator/store: legacy sessions start fresh threads (no old RPC), commit v2 bindings and preserve original backup', JSON.stringify({ requestsA: serverA.requests.map(r => r.method), requestsB: serverB.requests.map(r => r.method), keys: Object.keys(doc.bindings), stored: doc.bindings }))
    store.close()
  }
  {
    await reset(); await writeV1({ 'legacy-agent': row4('old-agent-thread', NOW - 1000) })
    const original = await fsReadFile(filePath)
    const store = makeStore({ timeoutMs: 1000 }); const loaded = await store.load(); const coordinator = new SessionCoordinator(store)
    const server = new FakeServer('agent-new-thread')
    const adapter = new CodexChatAdapter(
      { provider: 'codex-cli-agent', displayName: 'probe-agent', serviceTier: 'default', mode: 'agent' },
      () => server, {}, {
        cwd: () => '/tmp', idleRecycleMs: () => 600_000, maxThreads: () => 8, enabledModels: () => [],
        sessionSurface: () => ({ mode: 'read-only', cwd: '/tmp' }), sessionRole: () => 'subagent',
        ensureServer: async () => server, serverStopNotice: () => undefined, sessionCoordinator: coordinator, bindingsReady: async () => {},
      }, 2_000, { warn: () => {} },
    )
    adapter.importBindings(loaded.bindings)
    const result = await runTurn(adapter, 'legacy-agent', [user('q1'), assistant('ok'), user('q2')])
    const doc = await readDoc()
    const turnStart = server.requests.find(r => r.method === 'turn/start')
    const inputText = JSON.stringify(turnStart?.params?.input ?? [])
    check(result.error === undefined && result.text === 'OK' && result.reason?.kind === 'stop'
      && server.requests.some(r => r.method === 'thread/start')
      && !server.requests.some(r => ['thread/resume', 'thread/turns/list', 'thread/delete'].includes(r.method))
      && doc.v === 2 && doc.bindings['legacy-agent']?.threadId === 'agent-new-thread-1'
      && doc.bindings['legacy-agent']?.threadId !== 'old-agent-thread'
      && inputText.includes('q1') && inputText.includes('q2') && (await readBackup()).equals(original),
    'real Agent route adapter opens a fresh thread from full history for v1, no old RPC, commits distinct Agent thread and preserves backup', JSON.stringify({ requests: server.requests.map(r => r.method), stored: doc.bindings['legacy-agent'], input: inputText.slice(0, 260), result: { text: result.text, error: result.error?.message } }))
    store.close()
  }
} finally { rmSync(dir, { recursive: true, force: true }) }
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
