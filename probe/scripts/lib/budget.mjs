/**
 * Hard turn budget for probe scripts.
 *
 * A probe that was meant to spend one turn once spent nine: the completion
 * handler re-opened an experiment thread on every `turn/completed` because a
 * counter never advanced. That cost 51 points of a 5-hour window.
 *
 * Every script that starts a turn goes through this guard. It enforces the cap
 * in code, records each turn, and can be asked for the usage delta so the report
 * carries the real cost instead of an estimate.
 */
import { spawn } from 'node:child_process'

/** Start `codex app-server`, run the budgeted work, then stop the child. */
export function withAppServer({ args = ['-c', 'notify=[]'], bin = 'codex', cwd = '/tmp' } = {}) {
  const child = spawn(bin, ['app-server', '--listen', 'stdio://', ...args], {
    cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let buffer = ''
  const pending = new Map()
  const listeners = new Set()
  const send = (value) => child.stdin.write(`${JSON.stringify(value)}\n`)

  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString()
    let index
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index)
      buffer = buffer.slice(index + 1)
      if (line.trim().length === 0) continue
      let message
      try { message = JSON.parse(line) } catch { continue }
      if (message.method !== undefined && message.id !== undefined) {
        // Answer reverse requests so a turn can never hang.
        send({ id: message.id, result: { errorMessage: 'probe decline', success: false } })
        continue
      }
      if (message.id !== undefined) {
        const settle = pending.get(message.id)
        pending.delete(message.id)
        if (settle !== undefined) settle(message)
        continue
      }
      for (const listener of listeners) listener(message)
    }
  })

  const request = (method, params) => new Promise((resolve) => {
    const id = Math.floor(Math.random() * 1e9)
    pending.set(id, resolve)
    send({ id, method, params })
    setTimeout(() => {
      if (pending.delete(id)) resolve({ error: { message: `timeout ${method}` } })
    }, 180_000)
  })

  return {
    child,
    request,
    onMessage(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    async stop() {
      try { child.kill('SIGKILL') } catch { /* already gone */ }
    },
  }
}

/**
 * Count turns against a hard cap.
 *
 * @param {number} cap - maximum turns this script may start.
 * @returns a recorder that throws once the cap is exceeded.
 */
export function turnBudget(cap) {
  let used = 0
  const usage = []
  return {
    get used() { return used },
    get remaining() { return cap - used },
    usage,
    /**
     * Claim one turn.
     * @param label - short tag for the report.
     * @throws when the cap is already spent.
     */
    claim(label) {
      if (used >= cap) {
        throw new Error(`turn budget exhausted: ${used}/${cap} already started (label "${label}")`)
      }
      used += 1
      return used
    },
    /** Record the usage one turn reported. */
    record(entry) {
      usage.push(entry)
      return entry
    },
    /** Per-turn uncached input totals. */
    summary() {
      const uncached = usage.map(entry => Number(entry.inputTokens ?? 0) - Number(entry.cachedInputTokens ?? 0))
      return {
        turns: used,
        cap,
        uncachedTotal: uncached.reduce((sum, value) => sum + (Number.isFinite(value) ? value : 0), 0),
        perTurn: uncached,
      }
    },
  }
}

/**
 * Read the account's limit state so a probe can log its real cost.
 * Free: `account/rateLimits/read` consumes nothing.
 */
export async function readLimits(request) {
  const response = await request('account/rateLimits/read', {})
  const limits = response?.result?.rateLimits
  return {
    ordinaryUsageAllowed: response?.result?.ordinaryUsageAllowed,
    primaryPercent: limits?.primary?.usedPercent,
    secondaryPercent: limits?.secondary?.usedPercent,
    credits: limits?.credits?.balance,
    reachedType: limits?.rateLimitReachedType,
  }
}
