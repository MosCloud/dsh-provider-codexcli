/** Owner-only model-scope writes and the config-validation permit that guards them. */
import { AsyncLocalStorage } from 'node:async_hooks'
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import type { SettingsDescriptor, SettingsPathOp } from '@deepseek-ai/dsh-settings'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { z } from 'zod'
import { authorizeOwner } from './delegation-settings.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    'settings/rejected': { readonly ns: string }
    'settings/conflict': { readonly ns: string; readonly expected: number; readonly actual: number }
  }
}

export const MODEL_SCOPE_REMOTE_SERVICE = 'codexCliModelScope'

/** One explicit models write's permission; instance-local through AsyncLocalStorage. */
export interface ModelScopePermit {
  readonly models: readonly string[]
  readonly guard: () => void
}

export type ModelScopePermits = AsyncLocalStorage<ModelScopePermit>

interface SettingsFormsLike {
  describe(options?: { readonly redactSecrets?: boolean }): readonly SettingsDescriptor[]
  mutate(ns: string, ops: readonly SettingsPathOp[], expectedRevision?: number): Promise<void>
}

const modelScopeRequest = z.strictObject({
  revision: z.int().nonnegative(),
  models: z.array(z.string().min(1)),
})

function rawModels(value: unknown): unknown {
  return value !== null && typeof value === 'object'
    ? (value as { readonly models?: unknown }).models
    : undefined
}

function settingsConflict(error: unknown): { readonly message: string; readonly expected: number; readonly actual: number } | undefined {
  if (error === null || typeof error !== 'object') return undefined
  const record = error as { readonly code?: unknown; readonly message?: unknown; readonly expected?: unknown; readonly actual?: unknown }
  if (record.code !== 'SETTINGS_CONFLICT' || typeof record.message !== 'string'
    || typeof record.expected !== 'number' || typeof record.actual !== 'number') return undefined
  return { message: record.message, expected: record.expected, actual: record.actual }
}

function settingsFailure(ns: string, error: unknown): RemoteError {
  const conflict = settingsConflict(error)
  if (conflict !== undefined) {
    return new RemoteError('settings/conflict', conflict.message, { ns, expected: conflict.expected, actual: conflict.actual }, { cause: error })
  }
  return new RemoteError('settings/rejected', error instanceof Error ? error.message : String(error), { ns }, { cause: error })
}

/**
 * Register this plugin's own config-validation gate. Raw `models` presence and
 * value are compared directly, so inherited omission and explicit `[]` cannot
 * replace each other through generic settings. A changed candidate passes only
 * with the current instance-local permit and its still-valid owner guard.
 */
export function installModelScopeGuard(ctx: Context, permits: ModelScopePermits): void {
  ctx.on('internal/config', (fiber, next) => {
    const candidate = next()
    if (fiber !== ctx.fiber) return candidate
    const before = rawModels(fiber.rawConfig)
    const after = rawModels(candidate)
    if (isDeepStrictEqual(before, after)) return candidate
    const permit = permits.getStore()
    if (permit !== undefined && isDeepStrictEqual(permit.models, after)) {
      permit.guard()
      return candidate
    }
    throw new Error('codex-cli: model scope can only be changed through the owner model-scope settings')
  })
}

/** Narrow owner-only Remote for the new UI's explicit `set models` operations. */
export class ModelScopeRemote extends TypertRemoteService {
  constructor(
    private readonly ownerCtx: Context,
    private readonly ns: string,
    private readonly permits: ModelScopePermits,
  ) {
    super(ownerCtx, MODEL_SCOPE_REMOTE_SERVICE)
  }

  private authorize(signal?: AbortSignal): () => void {
    try {
      return authorizeOwner(this.ctx, MODEL_SCOPE_REMOTE_SERVICE, 'save', signal)
    } catch (error) {
      throw new RemoteError('settings/rejected', error instanceof Error ? error.message : String(error), { ns: this.ns })
    }
  }

  @Remote
  async save(request: unknown, signal?: AbortSignal): Promise<SettingsDescriptor> {
    const guard = this.authorize(signal)
    const parsed = modelScopeRequest.safeParse(request)
    if (!parsed.success) {
      throw new RemoteError('settings/rejected', 'codex-cli: model scope write requires only a non-negative revision and a string model list', { ns: this.ns })
    }
    const settings = this.ownerCtx.get('settings') as SettingsFormsLike | undefined
    if (settings === undefined || typeof settings.mutate !== 'function' || typeof settings.describe !== 'function') {
      throw new RemoteError('settings/rejected', 'codex-cli: settings service is unavailable for model scope', { ns: this.ns })
    }
    const { revision, models } = parsed.data
    try {
      await this.permits.run({ models, guard }, async () => {
        await settings.mutate(this.ns, [{ op: 'set', path: ['models'], value: models }], revision)
      })
      const descriptor = settings.describe({ redactSecrets: true }).find(item => item.ns === this.ns)
      if (descriptor === undefined) throw new Error('codex-cli: model scope namespace is no longer configurable')
      return descriptor
    } catch (error) {
      if (error instanceof RemoteError) throw error
      throw settingsFailure(this.ns, error)
    }
  }
}
