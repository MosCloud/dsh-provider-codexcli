/**
 * The thread bindings, kept across process restarts.
 *
 * A codex thread outlives this process, so the binding that names it should too: without
 * this, every plugin restart starts a second conversation in the Codex app and pays a
 * cold full-transcript turn. The file holds thread ids and two counters — never any
 * conversation content — and is replaced atomically so a reader sees either the old
 * record or the new one.
 *
 * @module dsh-provider-codexcli/bindings
 */

import { readFile, rename, writeFile } from 'node:fs/promises'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/** One session's binding as it is written to disk. */
export interface PersistedBinding {
  readonly threadId: string
  readonly sentUserMessages: number
  readonly awaitingFirstTurn: boolean
  readonly lastUsed: number
}

/** The whole record: session id to binding. */
export type PersistedBindings = Record<string, PersistedBinding>

/**
 * Format version.
 *
 * Without it a record written by an older build reads back as if it were current: the
 * shape check below only proves the fields are the right types, not that they still mean
 * the same thing. A version that does not match is treated as no record at all — the
 * same fallback a missing file gets.
 */
const FORMAT_VERSION = 1

/**
 * Where the record lives.
 *
 * Under the harness home rather than the codex home: this is plugin state, and the codex
 * directory belongs to the CLI.
 */
export function bindingsPath(): string {
  return process.env.DSH_CODEXCLI_BINDINGS ?? join(homedir(), '.dsh', 'codex-cli-bindings.json')
}

/** Bindings older than this are dropped: their sessions are long gone. */
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

/**
 * Read the record, dropping anything unusable.
 *
 * A missing, unreadable or malformed file is not an error: it means "no bindings", which
 * is exactly the behaviour this module did not exist for.
 * @param now - the moment to age entries against.
 * @returns bindings that are still worth restoring.
 */
export async function loadBindings(now = Date.now()): Promise<PersistedBindings> {
  let raw: string
  try {
    raw = await readFile(bindingsPath(), 'utf8')
  } catch {
    return {}
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return {}
  }
  if (parsed === null || typeof parsed !== 'object') return {}
  const record = parsed as { v?: unknown; bindings?: unknown }
  if (record.v !== FORMAT_VERSION) return {}
  if (record.bindings === null || typeof record.bindings !== 'object') return {}
  const out: Record<string, PersistedBinding> = {}
  for (const [sessionId, value] of Object.entries(record.bindings as Record<string, unknown>)) {
    const entry = value as Partial<PersistedBinding> | null
    if (entry === null || typeof entry !== 'object') continue
    if (typeof entry.threadId !== 'string' || entry.threadId.length === 0) continue
    const lastUsed = typeof entry.lastUsed === 'number' ? entry.lastUsed : 0
    if (now - lastUsed > MAX_AGE_MS) continue
    out[sessionId] = {
      threadId: entry.threadId,
      sentUserMessages: typeof entry.sentUserMessages === 'number' ? entry.sentUserMessages : 0,
      awaitingFirstTurn: entry.awaitingFirstTurn === true,
      lastUsed,
    }
  }
  return out
}

/**
 * Replace the record with `bindings`.
 *
 * Written to a sibling and renamed over the target, so a concurrent reader never sees a
 * half-written file. Two writers racing means the later one wins whole, which costs at
 * most the other's bindings — each of those then starts a fresh thread, the same
 * fallback a missing file gets.
 * @param bindings - the record to keep.
 */
export async function saveBindings(bindings: PersistedBindings): Promise<void> {
  const target = bindingsPath()
  try {
    mkdirSync(dirname(target), { recursive: true })
  } catch {
    return
  }
  const temp = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
  try {
    await writeFile(temp, `${JSON.stringify({ v: FORMAT_VERSION, bindings }, null, 2)}\n`, { mode: 0o600 })
    await rename(temp, target)
  } catch {
    // A record that cannot be written only costs a cold start next time.
  }
}
