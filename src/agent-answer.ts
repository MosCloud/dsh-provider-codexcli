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
  private readonly completed = new Map<string, CompletedAnswer>()
  private order = 0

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
    const fallback = text.length > 0 ? text : (this.deltas.get(itemId) ?? '')
    this.completed.set(itemId, { order: this.order, text: fallback, phase })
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
}
