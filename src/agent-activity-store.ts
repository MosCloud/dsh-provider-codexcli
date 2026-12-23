/** Durable plugin-owned activity summaries over DSH storageDomain. */
import { z } from 'zod'
import {
  defineDomain, domainTable, type Domain,
} from '@deepseek-ai/dsh-storage-domain'
import {
  ACTIVITY_MAX_TURN_BYTES,
  activityTurnBytes,
  createActivityTurn,
  finishActivityTurn,
  recoverActivityTurn,
  reduceActivityStep,
  type ActivityFinishInput,
  type ActivityStartInput,
  type ActivityStepInput,
  type ActivityTurnRecord,
  type ActivityTurnState,
  type AgentActivityView,
} from './agent-activity.ts'

const stepSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(['command', 'fileChange']),
  label: z.string(),
  state: z.enum(['running', 'completed', 'failed']),
  startedAt: z.number(),
  completedAt: z.number().optional(),
}).strict()

const turnSchema = z.object({
  version: z.literal(1),
  sessionId: z.string().min(1),
  turn: z.number().int().nonnegative(),
  codexThreadId: z.string().min(1),
  codexTurnId: z.string().min(1),
  state: z.enum(['running', 'completed', 'failed', 'interrupted', 'unknown']),
  startedAt: z.number(),
  completedAt: z.number().optional(),
  steps: z.array(stepSchema),
  omittedSteps: z.number().int().nonnegative(),
}).strict()

export const agentActivityDomain = defineDomain({
  name: 'codex_cli_agent_activity',
  version: 1,
  tables: {
    turns: domainTable(turnSchema),
  },
})

export type AgentActivityDomain = Domain<typeof agentActivityDomain>
type ActivityTable = AgentActivityDomain extends Domain<infer S>
  ? S extends { readonly tables: infer T } ? T : never
  : never
type DomainTableName = keyof ActivityTable

interface StoreLogger {
  warn(message: string): void
}

function keyOf(sessionId: string, turn: number): string {
  return `${sessionId}:${turn}`
}

/** In-memory view plus serialized writes over the closed-over domain handle. */
interface DeferredStep {
  event: { step: ActivityStepInput['step']; at: number }
  resolve(): void
  reject(error: unknown): void
}

interface OpenStepBatch {
  readonly key: string
  readonly sessionId: string
  readonly turn: number
  readonly codexThreadId: string
  readonly codexTurnId: string
  readonly steps: DeferredStep[]
}

function deferredStep(input: ActivityStepInput): DeferredStep {
  let resolve!: () => void
  let reject!: (error: unknown) => void
  const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej })
  return {
    event: { step: { ...input.step }, at: input.at },
    resolve,
    reject,
    ...({ promise } as object),
  }
}

/** In-memory view plus serialized writes over the closed-over domain handle. */
export class AgentActivityStore {
  private readonly table
  private readonly records = new Map<string, ActivityTurnRecord>()
  private readonly omittedSeen = new Map<string, Set<string>>()
  private chain: Promise<void> = Promise.resolve()
  private openBatch: OpenStepBatch | undefined
  private readonly sessionTails = new Map<string, Promise<void>>()

  constructor(private readonly domain: AgentActivityDomain, private readonly logger?: StoreLogger) {
    this.table = domain.table('turns' as DomainTableName) as {
      entries(): IterableIterator<[string, unknown]>
      put(key: string, value: ActivityTurnRecord): Promise<void>
    }
    for (const [key, value] of this.table.entries()) {
      const parsed = turnSchema.safeParse(value)
      if (parsed.success) this.records.set(key, recoverActivityTurn(parsed.data as ActivityTurnRecord, Date.now()))
      else this.logger?.warn(`codex-cli: ignored invalid activity summary for key ${key}`)
    }
  }

  private enqueue<T>(sessionId: string, task: () => Promise<T>): Promise<T> {
    const run = this.chain.then(task, task)
    const settled = run.then(() => undefined, () => undefined)
    this.chain = settled
    this.sessionTails.set(sessionId, settled)
    void settled.then(() => { if (this.sessionTails.get(sessionId) === settled) this.sessionTails.delete(sessionId) })
    return run
  }

  /** Seal the open batch and atomically capture this session's current tail promise. */
  captureReadBarrier(sessionId: string): Promise<void> {
    this.sealBatch()
    return this.sessionTails.get(sessionId) ?? Promise.resolve()
  }

  private sealBatch(): void {
    this.openBatch = undefined
  }

  /** Seal queued steps and wait for writes already scheduled before this call. */
  flush(): Promise<void> {
    this.sealBatch()
    return this.chain
  }

  private validated(record: ActivityTurnRecord): ActivityTurnRecord {
    const parsed = turnSchema.safeParse(record)
    if (!parsed.success) throw new Error('codex-cli: activity summary failed schema validation')
    if (activityTurnBytes(record) > ACTIVITY_MAX_TURN_BYTES) {
      throw new Error('codex-cli: activity summary exceeds per-turn byte budget')
    }
    return parsed.data as ActivityTurnRecord
  }

  private async put(key: string, record: ActivityTurnRecord): Promise<void> {
    const valid = this.validated(record)
    await this.table.put(key, valid)
    this.records.set(key, valid)
  }

  startTurn(input: ActivityStartInput): Promise<void> {
    this.sealBatch()
    return this.enqueue(input.sessionId, async () => {
      const key = keyOf(input.sessionId, input.turn)
      const existing = this.records.get(key)
      // A delayed start cannot resurrect a finished attempt or replace a
      // newer one. Distinct attempts in the same DSH turn keep the latest.
      if (existing !== undefined && (existing.startedAt > input.startedAt
        || (existing.codexTurnId === input.codexTurnId && existing.codexThreadId === input.codexThreadId))) return
      await this.put(key, createActivityTurn(input))
      this.omittedSeen.set(key, new Set())
    })
  }

  applyStep(input: ActivityStepInput): Promise<void> {
    let batch = this.openBatch
    if (batch === undefined || batch.codexThreadId !== input.codexThreadId || batch.codexTurnId !== input.codexTurnId
      || batch.sessionId !== input.sessionId || batch.turn !== input.turn) {
      const steps: DeferredStep[] = []
      const created: OpenStepBatch = {
        key: keyOf(input.sessionId, input.turn), sessionId: input.sessionId, turn: input.turn,
        codexThreadId: input.codexThreadId, codexTurnId: input.codexTurnId, steps,
      }
      batch = created
      this.openBatch = created
      const scheduled = this.enqueue(input.sessionId, async () => {
        if (this.openBatch === created) this.openBatch = undefined
        await this.executeBatch(created)
      })
      void scheduled.catch(() => { /* batch errors are delivered per-event; keep the queue healthy */ })
    }
    const deferred = deferredStep(input)
    batch.steps.push(deferred)
    return (deferred as unknown as { promise: Promise<void> }).promise
  }

  private async executeBatch(batch: OpenStepBatch): Promise<void> {
    const pending = new Set(batch.steps)
    const current = this.records.get(batch.key)
    if (current === undefined || current.state !== 'running'
      || current.codexThreadId !== batch.codexThreadId || current.codexTurnId !== batch.codexTurnId) {
      for (const item of pending) item.resolve()
      return
    }
    let working = current
    const committedSeen = this.omittedSeen.get(batch.key) ?? new Set<string>()
    let seen = new Set(committedSeen)
    for (const item of batch.steps) {
      try {
        const trialSeen = new Set(seen)
        const reduced = reduceActivityStep(working, item.event.step, item.event.at, trialSeen)
        if (reduced === working) continue
        const next = this.validated(reduced)
        working = next
        seen = trialSeen
      } catch (error) {
        pending.delete(item)
        item.reject(error)
      }
    }
    if (pending.size === 0) return
    if (working === current) {
      for (const item of pending) item.resolve()
      return
    }
    try {
      await this.table.put(batch.key, working)
      this.records.set(batch.key, working)
      this.omittedSeen.set(batch.key, seen)
      for (const item of pending) item.resolve()
    } catch (error) {
      // Publish nothing: neither records nor omittedSeen advances for this failed batch.
      for (const item of pending) item.reject(error)
    }
  }

  finishTurn(input: ActivityFinishInput): Promise<void> {
    this.sealBatch()
    return this.enqueue(input.sessionId, async () => {
      const key = keyOf(input.sessionId, input.turn)
      const existing = this.records.get(key)
      if (existing === undefined || existing.state !== 'running'
        || existing.codexThreadId !== input.codexThreadId || existing.codexTurnId !== input.codexTurnId) return
      await this.put(key, finishActivityTurn(existing, input.state, input.at))
      this.omittedSeen.delete(key)
    })
  }

  readTurn(sessionId: string, turn: number): AgentActivityView {
    const record = this.records.get(keyOf(sessionId, turn))
    return { available: true, turns: record ? [structuredClone(record)] : [] }
  }

  readSession(sessionId: string): AgentActivityView {
    this.sealBatch()
    const turns = [...this.records.values()]
      .filter(record => record.sessionId === sessionId)
      .sort((left, right) => left.turn - right.turn)
      .map(record => structuredClone(record))
    return { available: true, turns }
  }
}

export function emptyActivityView(): AgentActivityView {
  return { available: false, turns: [] }
}

export type { ActivityTurnState }
