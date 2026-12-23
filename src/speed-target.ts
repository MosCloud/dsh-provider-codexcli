import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Session, SessionId, SessionHeader } from '@deepseek-ai/dsh-session'
import { hash } from './speed-store.ts'

// SessionQuery is optional; depend only on its immutable, projection-only cut.
// Never start an Agent, select a model, or append an event to check authority.
interface Observation extends Disposable {
  source: 'live' | 'prepared'
  header: SessionHeader
  inheritedEventCount: number
  cursor: number
  projections?: { values: {
    workingDirectory?: string | null
    modelSelection?: { next?: { provider: string; model: string } }
    subagent?: { seq: number; mode: string }
    subagentCatalog?: readonly { id: SessionId; createdAt: number; mode: string }[]
  } }
}
interface Query { observeSession(id: SessionId, options: { signal?: AbortSignal }): Promise<Observation> }
const denied = () => new Error('Codex speed requires an active or verified continuable session.')
const tokens = new WeakMap<Session, string>()
function token(session: Session) {
  if (!tokens.has(session)) tokens.set(session, randomUUID())
  return tokens.get(session)!
}

// Neither a request's sid nor its model is proof of the live selection.
export function liveSpeedModel(ctx: Context, session: Session): string | undefined {
  const agent = ctx.get('agents')?.get(session.id)
  if (!agent || agent.session !== session || ctx.get('sessions')?.get(session.id) !== session) return
  const origin = session.header.origin ?? 'ordinary'
  if (origin === 'subagent') {
    const child = ctx.get('sessionProjections')?.getProjections(session, ['subagent']).values.subagent
    const root = ctx.get('subagents')?.rootOf(agent)
    if (!root || root === agent || child?.mode !== 'continuable' || !session.isOwnSeq(child.seq)) return
  } else if (origin !== 'ordinary') return
  const defaults = ctx.get('agentDefaultModel') as { currentSelection(): { provider: string; model: string } } | undefined
  const current = agent.model.current() ?? (origin === 'ordinary' ? defaults?.currentSelection() : undefined)
  return current?.provider === 'codex-cli' ? current.model : undefined
}

export async function speedTarget(ctx: Context, id: SessionId, authorize: () => void, signal?: AbortSignal) {
  const agents = ctx.get('agents')
  const sessions = ctx.get('sessions')
  const sub = ctx.get('subagents')
  const session = sessions?.get(id)
  const agent = agents?.get(id)
  const guard = () => {
    authorize()
    if (!agents || !sessions || ctx.get('sessions')?.get(id) !== session || ctx.get('agents')?.get(id) !== agent
      || ctx.get('remoteAccess')?.allows({ kind: 'session', id }) !== true) throw denied()
  }
  guard()
  if (agent || session) {
    if (!agent || !session || agent.id !== id || agent.session !== session || session.id !== id
      || !Number.isSafeInteger(session.header.createdAt)) throw denied()
    const model = liveSpeedModel(ctx, session)
    if (!model) throw denied()
    const check = () => {
      guard()
      if (liveSpeedModel(ctx, session) !== model) throw denied()
    }
    check()
    return { session, model, identity: token(session), check }
  }

  // Idle children are unloaded. Prove each parent edge (including creation
  // time) up to the exact live root, just as continuation requires.
  const query = ctx.get('sessionQuery') as Query | undefined
  if (!query || !sub) throw denied()
  const observe = async (key: SessionId) => {
    try { return await query.observeSession(key, { signal }) } catch { throw denied() }
  }
  using child = await observe(id)
  guard()
  const choice = child.projections?.values.modelSelection?.next
  if (child.source !== 'prepared' || child.header.id !== id || child.header.origin !== 'subagent'
    || choice?.provider !== 'codex-cli' || !choice.model) throw denied()
  const seen = new Set<SessionId>()
  const facts = ({ header, projections, source, inheritedEventCount }: Observation) =>
    ({ header, projections, source, inheritedEventCount })
  let cut = facts(child)
  while (cut.header.origin === 'subagent') {
    const { id: member, createdAt, parentSession } = cut.header
    const descriptor = cut.projections?.values.subagent
    if (!parentSession || seen.has(member) || !descriptor || descriptor.mode !== 'continuable'
      || descriptor.seq < cut.inheritedEventCount) throw denied()
    seen.add(member)
    using parent = await observe(parentSession)
    guard()
    if (parent.header.id !== parentSession || !parent.projections?.values.subagentCatalog?.some(
      e => e.id === member && e.createdAt === createdAt && e.mode === 'continuable')) throw denied()
    cut = facts(parent)
  }
  const rootId = cut.header.id
  const root = agents?.get(rootId)
  if (!root || cut.source !== 'live' || root.session.header.createdAt !== cut.header.createdAt) throw denied()
  const check = () => {
    guard()
    if (ctx.get('agents')?.get(rootId) !== root || ctx.get('sessions')?.get(rootId) !== root.session
      || ctx.get('subagents')?.rootOf(root) !== root) throw denied()
  }
  check()
  // The header is the original directory, not necessarily the latest one.
  const preparedCwd = child.projections?.values.workingDirectory ?? null
  return { session: { id, header: child.header, preparedCwd }, model: choice.model,
    identity: hash(token(root.session), child.cursor, child.header.createdAt, preparedCwd), check, cold: true }
}
