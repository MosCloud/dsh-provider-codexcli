/**
 * Pure answer selection for agent-mode Codex turns.
 *
 * Native-tool turns may stream progress (commentary), partial answers and a
 * terminal answer as separate agentMessage items. DSH must receive only the
 * selected final answer; this module owns that deterministic choice and keeps
 * no protocol, RPC or mutable module state.
 *
 * @module dsh-provider-codexcli/agent-answer
 */

export type AgentMessagePhase = 'commentary' | 'partial_answer' | 'final_answer'

export type AgentAnswerTerminalView = 'full' | 'partial' | 'notLoaded'

export interface AgentAnswerSnapshotItem {
  readonly id: string
  readonly text: string
  readonly phase: AgentMessagePhase | undefined
}

interface CompletedAnswer {
  readonly order: number
  readonly text: string
  readonly phase: AgentMessagePhase | undefined
}

const PHASE_RANK: Record<AgentMessagePhase, number> = {
  commentary: 1,
  partial_answer: 2,
  final_answer: 3,
}

/** Collects per-item text and selects the terminal answer after a completed turn. */
export class AgentAnswerCollector {
  private readonly deltas = new Map<string, string>()
  private readonly startedPhase = new Map<string, AgentMessagePhase | undefined>()
  private readonly completedText = new Map<string, string>()
  private readonly completedEmpty = new Map<string, boolean>()
  private readonly completedExplicitPhase = new Map<string, boolean>()
  private readonly completed = new Map<string, CompletedAnswer>()
  private order = 0
  private fullSnapshotSeen = false
  private conflict: string | undefined

  /** Non-empty when authoritative answer evidence contradicted itself. */
  get conflictReason(): string | undefined {
    return this.conflict
  }

  private markConflict(itemId: string, detail: string): void {
    if (this.conflict === undefined) this.conflict = `answer evidence conflict for item ${JSON.stringify(itemId)} (${detail})`
  }

  private fallbackText(itemId: string, raw: string, phase: AgentMessagePhase | undefined): string {
    if (raw.length > 0) return raw
    return phase === 'commentary' ? '' : (this.deltas.get(itemId) ?? '')
  }

  /** Record an item-start phase so later completed frames without a phase keep its meaning. */
  noteStarted(itemId: string, phase: AgentMessagePhase | undefined): void {
    if (itemId.length === 0) return
    const prior = this.startedPhase.get(itemId)
    if (!this.startedPhase.has(itemId) || (prior === undefined && phase !== undefined)) this.startedPhase.set(itemId, phase)
    const completed = this.completed.get(itemId)
    if (completed !== undefined && phase !== undefined && this.completedExplicitPhase.get(itemId) !== true && completed.phase === undefined) {
      const raw = this.completedText.get(itemId) ?? ''
      this.completed.set(itemId, { ...completed, phase, text: this.fallbackText(itemId, raw, phase) })
    }
  }

  /** Accumulate a delta until that item has a completed snapshot. */
  noteDelta(itemId: string, delta: string): void {
    if (itemId.length === 0 || delta.length === 0 || this.completed.has(itemId)) return
    this.deltas.set(itemId, (this.deltas.get(itemId) ?? '') + delta)
  }

  private mergeCompleted(itemId: string, text: string, explicitPhase: AgentMessagePhase | undefined, explicit: boolean): void {
    if (itemId.length === 0) return
    const existing = this.completed.get(itemId)
    const effectivePhase = explicitPhase ?? existing?.phase ?? this.startedPhase.get(itemId)
    if (existing === undefined) {
      const order = ++this.order
      this.completedText.set(itemId, text)
      this.completedEmpty.set(itemId, text.length === 0)
      this.completedExplicitPhase.set(itemId, explicit)
      this.completed.set(itemId, { order, text: this.fallbackText(itemId, text, effectivePhase), phase: effectivePhase })
      return
    }

    const oldPhase = existing.phase
    let nextPhase: AgentMessagePhase | undefined = oldPhase
    if (effectivePhase !== undefined) {
      if (oldPhase === undefined) nextPhase = effectivePhase
      else if (effectivePhase === oldPhase) nextPhase = oldPhase
      else if (PHASE_RANK[effectivePhase] > PHASE_RANK[oldPhase]) nextPhase = effectivePhase
      else {
        // Lower-priority phases (commentary/partial) never replace a final answer.
        return
      }
    }

    const oldRaw = this.completedText.get(itemId) ?? ''
    let nextRaw = oldRaw
    if (text !== oldRaw) {
      if (text.length === 0 && oldRaw.length > 0) {
        this.markConflict(itemId, 'non-empty text was replaced by an empty completion')
        return
      }
      if (oldRaw.length === 0) nextRaw = text
      else if (text.startsWith(oldRaw)) nextRaw = text
      else if (oldRaw.startsWith(text)) nextRaw = oldRaw
      else {
        this.markConflict(itemId, 'incompatible completed text')
        return
      }
    }

    this.completedText.set(itemId, nextRaw)
    this.completedEmpty.set(itemId, nextRaw.length === 0)
    if (explicit) this.completedExplicitPhase.set(itemId, true)
    this.completed.set(itemId, {
      order: existing.order,
      text: this.fallbackText(itemId, nextRaw, nextPhase),
      phase: nextPhase,
    })
  }

  /**
   * Record the authoritative completed text. Identical replays are idempotent;
   * prefix extensions complete the recorded text; lower-priority phases never
   * replace a final answer; unexplained contradictions are marked as conflict.
   */
  noteCompleted(itemId: string, text: string, phase: AgentMessagePhase | undefined): void {
    this.mergeCompleted(itemId, text, phase, phase !== undefined)
  }

  /**
   * Merge a terminal turn snapshot. Only `full` carries the complete item set;
   * `partial` (schema `summary`) and `notLoaded` are not authoritative snapshots.
   */
  noteTerminal(items: readonly AgentAnswerSnapshotItem[], view: AgentAnswerTerminalView): void {
    if (view !== 'full') return
    this.fullSnapshotSeen = true
    const seen = new Set(items.map(item => item.id))
    let nextOrder = 0
    const retained = [...this.completed.entries()]
      .filter(([id]) => !seen.has(id))
      .sort((left, right) => left[1].order - right[1].order)
    for (const [id, entry] of retained) this.completed.set(id, { ...entry, order: ++nextOrder })
    for (const item of items) {
      if (item.id.length === 0) continue
      this.mergeCompleted(item.id, item.text, item.phase, item.phase !== undefined)
      const entry = this.completed.get(item.id)
      if (entry !== undefined) this.completed.set(item.id, { ...entry, order: ++nextOrder })
    }
    this.order = nextOrder
  }

  /**
   * Pick the final answer after a successful terminal turn.
   *
   * Prefer the last explicit final_answer; when providers omit phases, fall
   * back to the last completed non-commentary message (including partial-only).
   * An explicit commentary-only turn has no answer.
   */
  selectFinalAnswer(): string | undefined {
    const candidates = [...this.completed.values()]
      .filter(entry => entry.text.length > 0 && entry.phase !== 'commentary')
      .sort((left, right) => left.order - right.order)
    const explicit = [...candidates].reverse().find(entry => entry.phase === 'final_answer')
    return explicit?.text ?? candidates.at(-1)?.text
  }

  /**
   * Work (17B strict isolation): publish only a stable selected body after a
   * successful terminal. An explicit empty completion is authoritative and never
   * revives deltas. A lone delta-only legacy item is the explicit compatibility
   * exception; multiple incompletely described items are not guessed.
   */
  selectWorkAnswer(): string | undefined {
    const candidates = [...this.completed.entries()]
      .map(([id, entry]) => ({ ...entry, raw: this.completedText.get(id) ?? '', empty: this.completedEmpty.get(id) === true }))
      .filter(entry => entry.phase !== 'commentary')
      .sort((left, right) => left.order - right.order)
    for (let i = candidates.length - 1; i >= 0; i -= 1) {
      const entry = candidates[i]!
      if (entry.phase === 'final_answer') return entry.empty ? undefined : entry.raw
    }
    for (let i = candidates.length - 1; i >= 0; i -= 1) {
      const entry = candidates[i]!
      if (!entry.empty && entry.raw.length > 0) return entry.raw
    }
    if (candidates.length > 0) return undefined
    if (this.fullSnapshotSeen) return undefined
    const deltas = [...this.deltas.entries()].filter(([id, text]) => text.length > 0 && !this.completed.has(id) && this.startedPhase.get(id) !== 'commentary')
    return deltas.length === 1 ? deltas[0]![1] : undefined
  }
}
