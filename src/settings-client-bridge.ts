/** Adapts DSH Remote settings/models faces to the pure settings runtime. */
import type { SettingsError, SettingsHost, SettingsSnapshot } from './settings-controller.ts'
import type { RefreshCatalog } from './settings-refresh-coordinator.ts'

export type RemoteReply<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error?: SettingsError }
export interface RemoteSettingsFace {
  describe(): Promise<RemoteReply<{ readonly writable?: boolean; readonly namespaces?: readonly RemoteNamespace[] }>>
  mutate(ns: string, ops: readonly { readonly op: 'set' | 'unset'; readonly path: readonly string[]; readonly value?: unknown }[], revision: number): Promise<RemoteReply<RemoteNamespace>>
}
export interface RemoteModelScopeFace {
  save(request: { readonly revision: number; readonly models: unknown }, signal?: AbortSignal): Promise<RemoteReply<RemoteNamespace>>
}
export interface RemoteNamespace {
  readonly ns?: unknown
  readonly namespace?: unknown
  readonly revision?: unknown
  readonly value?: unknown
  readonly user?: unknown
  readonly base?: unknown
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}
/**
 * Gateway carrier failures arrive as `{ ok:false, error:{ code:'gateway/internal' } }`
 * rather than a throw. Anything outside the settings provider's own error
 * namespace is an unknown transport outcome; the controller must reconcile it.
 */
function remoteError(error: unknown): SettingsError {
  const row = record(error)
  const code = typeof row?.['code'] === 'string' ? row['code'] : undefined
  const message = typeof row?.['message'] === 'string' ? row['message'] : code
  if (code !== undefined && code.startsWith('settings/')) return message === undefined ? { code } : { code, message }
  return message === undefined ? { code: 'transport/unknown' } : { code: 'transport/unknown', message }
}
export function findNamespace(view: unknown, ns: string): RemoteNamespace | undefined {
  const namespaces = record(view)?.['namespaces']
  if (!Array.isArray(namespaces)) return undefined
  return namespaces.find(entry => {
    const row = record(entry)
    return row !== undefined && row['ns'] === ns
  }) as RemoteNamespace | undefined
}

export function modelsOriginOf(entry: RemoteNamespace): 'explicit' | 'unset' | 'unknown' {
  const user = record(entry.user)
  if (user === undefined) return 'unknown'
  if (!Object.hasOwn(user, 'models')) return 'unset'
  const models = user['models']
  return Array.isArray(models) && models.every(id => typeof id === 'string' && id.length > 0) ? 'explicit' : 'unknown'
}

export function snapshotFromEntry(entry: RemoteNamespace, ns: string, writable: boolean): SettingsSnapshot | undefined {
  if (entry.ns !== ns || !Number.isInteger(entry.revision) || typeof entry.revision !== 'number' || entry.revision < 0) return undefined
  const value = record(entry.value)
  if (value === undefined) return undefined
  const user = record(entry.user)
  const base = record(entry.base)
  const baseCodexBin = base !== undefined && Object.hasOwn(base, 'codexBin') && (typeof base['codexBin'] === 'string' || base['codexBin'] === null) ? base['codexBin'] as string | null : undefined
  const userCodexBin = user !== undefined && Object.hasOwn(user, 'codexBin') && (typeof user['codexBin'] === 'string' || user['codexBin'] === null) ? user['codexBin'] as string | null : undefined
  const cliOrigin: 'explicit' | 'unset' | 'unknown' = user === undefined ? 'unknown' : Object.hasOwn(user, 'codexBin') ? (typeof user['codexBin'] === 'string' ? 'explicit' : 'unknown') : 'unset'
  return { ns, revision: entry.revision, writable, value, modelsOrigin: modelsOriginOf(entry), ...(baseCodexBin === undefined ? {} : { baseCodexBin }), ...(userCodexBin === undefined ? {} : { userCodexBin }), cliOrigin }
}

export function createSettingsHost(face: RemoteSettingsFace, ns: string, modelScope?: RemoteModelScopeFace): SettingsHost {
  return {
    async describe() {
      try {
        const reply = await face.describe()
        if (reply.ok !== true) return { ok: false, error: remoteError(reply.error) }
        const entry = findNamespace(reply.value, ns)
        if (entry === undefined) return { ok: false, error: { code: 'settings/missing-namespace', message: ns } }
        const snapshot = snapshotFromEntry(entry, ns, reply.value.writable === true)
        return snapshot === undefined ? { ok: false, error: { code: 'settings/malformed', message: ns } } : { ok: true, value: snapshot }
      } catch (error) {
        return { ok: false, error: { code: 'transport/unknown', message: error instanceof Error ? error.message : String(error) } }
      }
    },
    async mutate(nsArg, ops, revision) {
      if (nsArg !== ns) return { ok: false, error: { code: 'settings/missing-namespace', message: nsArg } }
      const touchesModels = ops.some(op => op.path[0] === 'models')
      const modelSet = ops.length === 1 && ops[0]?.op === 'set' && ops[0].path.length === 1 && ops[0].path[0] === 'models'
      if (touchesModels && !modelSet) return { ok: false, error: { code: 'settings/rejected', message: 'Model scope writes require the owner model-scope settings' } }
      try {
        const reply = modelSet
          ? (modelScope === undefined
            ? { ok: false as const, error: { code: 'settings/rejected', message: 'Model scope owner writer is unavailable' } }
            : await modelScope.save({ revision, models: ops[0].value }, undefined))
          : await face.mutate(ns, ops, revision)
        if (reply.ok !== true) return { ok: false, error: remoteError(reply.error) }
        // A successful mutate response proves the profile is writable enough for
        // this write; root writable changes arrive through the next describe/event.
        const snapshot = snapshotFromEntry(reply.value, ns, true)
        return snapshot === undefined ? { ok: false, error: { code: 'settings/malformed', message: ns } } : { ok: true, value: snapshot }
      } catch (error) {
        return { ok: false, error: { code: 'transport/unknown', message: error instanceof Error ? error.message : String(error) } }
      }
    },
  }
}

export interface RemoteModelsFace { catalog(): Promise<RemoteReply<{
  readonly groups?: readonly { readonly id?: unknown; readonly models?: readonly { readonly id?: unknown }[] }[]
  readonly failures?: readonly { readonly id?: unknown }[]
}>> }

/** Refresh read uses the normal public catalog call after lift, matching the host API. */
export function createRefreshCatalog(face: RemoteModelsFace | undefined, ns: string, getPublicIds?: () => readonly string[]): RefreshCatalog {
  return {
    async read() {
      const publicIds = getPublicIds === undefined ? [ns, 'codex-cli', 'codex-cli-work'].filter((id, index, all) => all.indexOf(id) === index) : [...new Set(getPublicIds())]
      if (publicIds.length === 0) return { ok: true, models: [] }
      if (face === undefined) return { ok: false }
      try {
        const reply = await face.catalog()
        if (reply.ok !== true) return { ok: false }
        const groups = record(reply.value)?.['groups']
        if (!Array.isArray(groups)) return { ok: false }
        const failures = record(reply.value)?.['failures']
        if (Array.isArray(failures) && failures.some(failure => publicIds.includes(String(record(failure)?.['id'] ?? '')))) return { ok: false }
        const ids: string[] = []
        for (const group of groups) {
          const row = record(group)
          if (row === undefined || typeof row['id'] !== 'string' || !publicIds.includes(row['id'])) continue
          const models = row['models']
          if (!Array.isArray(models)) continue
          for (const model of models) {
            const id = record(model)?.['id']
            if (typeof id === 'string' && id.length > 0 && !ids.includes(id)) ids.push(id)
          }
        }
        return { ok: true, models: ids }
      } catch { return { ok: false } }
    },
  }
}
