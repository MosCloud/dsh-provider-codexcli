/**
 * Codex model catalog projected onto the harness model vocabulary.
 *
 * `model/list` is authoritative for identity, reasoning levels, modalities and
 * hidden-ness, but it carries no context capacity. That half comes from the
 * on-disk catalog cache (`~/.codex/models_cache.json`), which reports both
 * `context_window` and `effective_context_window_percent`.
 *
 * @module dsh-provider-codexcli/catalog
 */

import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { brandString } from '@deepseek-ai/dsh-brand'
import type { LlmModelInfo, LlmResolvedModelInfo, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { CodexAppServer } from './appserver.ts'

/**
 * One `model/list` page. The wire key is `data` — not `models` — and the list
 * is cursor-paginated; an empty first page is not an empty catalog.
 */
interface ModelListPage {
  readonly data?: readonly WireModel[]
  readonly models?: readonly WireModel[]
  readonly nextCursor?: string | null
}

/** One entry as `model/list` reports it. */
interface WireModel {
  readonly id?: string
  readonly model?: string
  readonly displayName?: string
  readonly hidden?: boolean
  readonly description?: string
  readonly supportedReasoningEfforts?: readonly { readonly reasoningEffort?: string; readonly description?: string }[]
  readonly defaultReasoningEffort?: string
  readonly inputModalities?: readonly string[]
}

/** One entry as the on-disk cache reports it. */
interface CachedModel {
  readonly slug?: string
  readonly context_window?: number
  readonly effective_context_window_percent?: number
}

/** One model as a settings surface needs it: identity, levels, no filtering. */
export interface CatalogueModel {
  readonly id: string
  readonly name: string
  readonly efforts: readonly string[]
  readonly defaultEffort?: string
}

/** A catalog entry plus the extra facts `resolveModel` must answer with. */
export interface CatalogEntry {
  readonly info: LlmModelInfo
  readonly contextWindow: number | undefined
  readonly efforts: readonly { readonly id: ReasoningEffortId; readonly name: string }[]
  readonly defaultEffort: ReasoningEffortId | undefined
}

/** Filesystem half of the catalog, re-read on TTL expiry. */
async function readContextWindows(): Promise<Map<string, number>> {
  const path = join(process.env['CODEX_HOME'] ?? join(homedir(), '.codex'), 'models_cache.json')
  const out = new Map<string, number>()
  let raw: string
  try {
    raw = await readFile(path, 'utf8')
  } catch {
    return out
  }
  let parsed: { models?: readonly CachedModel[] } | undefined
  try {
    parsed = JSON.parse(raw) as { models?: readonly CachedModel[] }
  } catch {
    return out
  }
  for (const model of parsed?.models ?? []) {
    if (typeof model.slug !== 'string') continue
    const window = model.context_window
    const percent = model.effective_context_window_percent
    if (typeof window !== 'number' || !Number.isFinite(window) || window <= 0) continue
    const effective = typeof percent === 'number' && percent > 0 && percent <= 100
      ? window * (percent / 100)
      : window
    out.set(model.slug, Math.round(effective))
  }
  return out
}

/** Project one wire row plus its cached capacity into a catalog entry. */
function project(model: WireModel, contextWindow: number | undefined): CatalogEntry | undefined {
  const id = model.model ?? model.id
  if (typeof id !== 'string' || id.length === 0) return undefined
  if (model.hidden === true) return undefined
  const name = typeof model.displayName === 'string' && model.displayName.length > 0
    ? model.displayName
    : id
  const efforts = (model.supportedReasoningEfforts ?? [])
    .map(entry => entry.reasoningEffort)
    .filter((effort): effort is string => typeof effort === 'string' && effort.length > 0)
    .map(effort => ({ id: brandString<ReasoningEffortId>(effort), name: effort }))
  const defaultEffort = typeof model.defaultReasoningEffort === 'string'
    && efforts.some(effort => effort.id === model.defaultReasoningEffort)
    ? brandString<ReasoningEffortId>(model.defaultReasoningEffort)
    : undefined
  const modalities = (model.inputModalities ?? []).filter(
    (m): m is 'text' | 'image' | 'audio' => m === 'text' || m === 'image' || m === 'audio',
  )
  return {
    info: {
      provider: '',
      id,
      name,
      ...typeof model.description === 'string' && model.description.length > 0
        ? { description: model.description }
        : {},
      // Text only, whatever the CLI reports for the model: this route's turn input
      // is a single text block (`startTurn`), so advertising an image modality
      // would stop request assembly from replacing images with placeholder text
      // and the bytes would be dropped in silence.
      inputModalities: ['text'],
    },
    contextWindow,
    efforts,
    defaultEffort,
  }
}

/** Cached catalog with a TTL, so `listModels` never blocks on the child. */
export class ModelCatalog {
  private entries: readonly CatalogEntry[] = []
  private loadedAt = 0
  private inflight: Promise<boolean> | undefined
  private generation = 0

  constructor(
    private readonly server: () => CodexAppServer | undefined,
    /** Read on every use: the TTL is a live setting, not a load-time constant. */
    private readonly ttlMs: () => number,
  ) {}

  /**
   * The last known catalog. Callers on the selection path must not await the
   * child: `LlmRuntime.isModelInCatalog` sits behind GUI selection and
   * subagent creation, so a slow or failing probe would take those down.
   */
  current(): readonly CatalogEntry[] {
    return this.entries
  }

  /**
   * Make sure a snapshot exists before it is served.
   *
   * `buildModelCatalog` drops a provider group with zero models, so serving an
   * empty snapshot during the window between registration and the first
   * successful refresh makes the whole route vanish from a model selector.
   * The wait is bounded. Measured on this CLI, a cold `model/list` costs about
   * five seconds, so the budget has to cover that; a warmer server returns the
   * existing snapshot without waiting at all.
   * @param timeoutMs - longest wait for the first successful refresh.
   */
  async ensureFilled(timeoutMs = 6000): Promise<void> {
    if (this.entries.length > 0) return
    await Promise.race([
      this.refresh(),
      new Promise<void>(resolve => { setTimeout(resolve, timeoutMs) }),
    ])
  }

  /**
   * Every model the CLI reports, unfiltered.
   *
   * The route's `models` setting narrows what `LlmAdapter.listModels` advertises,
   * which is what the harness and its model selector consume — so a settings
   * surface that reads the harness catalogue can never see a model the user has
   * switched off. This snapshot exists for exactly that surface.
   */
  snapshot(): CatalogueModel[] {
    return this.entries.map(entry => ({
      id: entry.info.id,
      name: entry.info.name,
      efforts: entry.efforts.map(level => String(level.id)),
      ...entry.defaultEffort === undefined ? {} : { defaultEffort: String(entry.defaultEffort) },
    }))
  }

  /**
   * Refresh only when the snapshot is older than the current TTL.
   *
   * The timer that drives this runs at a fixed interval, so a changed TTL applies to
   * the next tick without recreating the timer — or this catalog, which the adapters
   * already hold a reference to.
   */
  async refreshIfStale(): Promise<void> {
    if (this.fresh) return
    await this.refresh()
  }

  /** True while the snapshot is still inside the TTL. */
  private get fresh(): boolean {
    return this.loadedAt > 0 && Date.now() - this.loadedAt < this.ttlMs()
  }

  /** Drop the cached snapshot; the next read must probe the configured child again. */
  invalidate(): void {
    this.generation += 1
    this.entries = []
    this.loadedAt = 0
  }

  /**
   * Probe the CLI and report whether a fresh non-empty snapshot was committed.
   * Failures keep the previous snapshot for ordinary selectors, but the boolean
   * lets a settings refresh distinguish "fresh catalogue read" from "old cache".
   */
  async refresh(): Promise<boolean> {
    if (this.inflight !== undefined) {
      const origin = this.server()
      const ok = await this.inflight
      // The snapshot that just landed may belong to a child this catalog no longer has;
      // waiting callers would otherwise keep the stale entries until the next tick.
      if (this.server() === origin) return ok
    }
    const generation = this.generation
    this.inflight = (async () => {
      const server = this.server()
      if (server === undefined) return false
      // Remembered for the whole read: a refresh that started against one child must
      // not commit a snapshot into the catalog that now belongs to another.
      const origin = server
      const [, windows] = await Promise.all([null, readContextWindows()])
      const rows: WireModel[] = []
      let cursor: string | null | undefined
      for (let page = 0; page < 20; page += 1) {
        const response = await server.request<ModelListPage>('model/list',
          cursor === undefined || cursor === null ? {} : { cursor })
        rows.push(...(response.data ?? response.models ?? []))
        cursor = response.nextCursor
        if (cursor === undefined || cursor === null || cursor === '') break
      }
      const next: CatalogEntry[] = []
      for (const row of rows) {
        const id = row.model ?? row.id
        const entry = project(row, typeof id === 'string' ? windows.get(id) : undefined)
        if (entry !== undefined) next.push(entry)
      }
      if (this.server() !== origin || this.generation !== generation) return false
      if (next.length > 0) {
        this.entries = next
        this.loadedAt = Date.now()
        return true
      }
      return false
    })().catch(() => {
      // A failed refresh keeps the previous snapshot on purpose.
      return false
    }).finally(() => {
      this.inflight = undefined
    })
    return await this.inflight
  }

  /** Project one exact model, falling back to the wire identity when unknown. */
  resolve(provider: string, model: string): LlmResolvedModelInfo | undefined {
    const entry = this.entries.find(candidate => candidate.info.id === model)
    if (entry === undefined) return undefined
    return {
      ...entry.info,
      provider,
      ...entry.contextWindow === undefined ? {} : { context: { contextWindow: entry.contextWindow } },
      ...entry.efforts.length === 0 ? {} : {
        reasoning: {
          efforts: entry.efforts,
          ...entry.defaultEffort === undefined ? {} : { defaultEffort: entry.defaultEffort },
        },
      },
    }
  }
}
