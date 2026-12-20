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

interface CompletedAnswer {
  readonly order: number
  readonly text: string
  readonly phase: AgentMessagePhase | undefined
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

  /** Record an item-start phase so later completed frames without a phase keep its meaning. */
  noteStarted(itemId: string, phase: AgentMessagePhase | undefined): void {
    if (itemId.length === 0) return
    const prior = this.startedPhase.get(itemId)
    if (!this.startedPhase.has(itemId) || (prior === undefined && phase !== undefined)) this.startedPhase.set(itemId, phase)
    const completed = this.completed.get(itemId)
    if (completed !== undefined && phase !== undefined && this.completedExplicitPhase.get(itemId) !== true && completed.phase === undefined) {
      this.completed.set(itemId, { ...completed, phase })
    }
  }

  /** Accumulate a delta until that item has a completed snapshot. */
  noteDelta(itemId: string, delta: string): void {
    if (itemId.length === 0 || delta.length === 0 || this.completed.has(itemId)) return
    this.deltas.set(itemId, (this.deltas.get(itemId) ?? '') + delta)
  }

  /**
   * Record the authoritative completed text. A duplicate completion for the
   * same item is rejected so a late/retried frame cannot add a second answer.
   */
  noteCompleted(itemId: string, text: string, phase: AgentMessagePhase | undefined): void {
    if (itemId.length === 0 || this.completed.has(itemId)) return
    this.order += 1
    const effectivePhase = phase ?? this.startedPhase.get(itemId)
    this.completedText.set(itemId, text)
    this.completedEmpty.set(itemId, text.length === 0)
    this.completedExplicitPhase.set(itemId, phase !== undefined)
    const fallback = text.length > 0 ? text : (effectivePhase === 'commentary' ? '' : (this.deltas.get(itemId) ?? ''))
    this.completed.set(itemId, { order: this.order, text: fallback, phase: effectivePhase })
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
    const deltas = [...this.deltas.entries()].filter(([id, text]) => text.length > 0 && !this.completed.has(id) && this.startedPhase.get(id) !== 'commentary')
    return deltas.length === 1 ? deltas[0]![1] : undefined
  }
}
