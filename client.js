/**
 * Client half: a Settings section for this bundle, plus its navigation icon.
 *
 * `settings.section` is the Settings dialog's own navigation list — the place
 * neighbouring plugins (sidebar cards, prompt enhancement) occupy — so the
 * panel lands beside them instead of inside Settings → Models, whose provider
 * editors are curated per adapter family and never open for a third-party
 * adapter.
 *
 * Values and writes come from the Host settings document through
 * `ctx.remote.settings`: `describe()` reports every live namespace with its
 * value and revision, `mutate()` submits path operations under that revision.
 */
window.__ModuleLoader__.load({
  id: 'dsh-provider-codexcli',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'dsh-provider-codexcli'
    /** The row id this bundle's patch declares; the Host keys its settings entry by it. */
    const ROW_ID = 'llm-codex-cli'
    // @sync package.json version
    const PLUGIN_VERSION = '0.1.4'

    const zh = {
      nav: 'Codex CLI',
      title: 'Codex CLI 模型路由',
      pluginVersion: '当前插件版本',
      intro: '这是一条聊天路由：OpenAI 模型作答，不调用 DSH 工具。凭证由 CLI 自己持有。',
      profile: '第三方 Profile',
      thirdPartyProfile: '第三方 Profile 提示词注入',
      thirdPartyProfileHelp: '允许将已识别的第三方插件提示词传递给 Codex。默认关闭，以减少额外上下文。保存后于下一轮生效，可能导致当前对话重新建立 Codex 线程。',
      routes: 'Codex CLI 能力已接入',
      routesPending: '正在检测 Codex CLI…',
      routesBroken: 'Codex CLI 能力未生效',
      routesUnknown: '暂时无法确认 Codex CLI 状态',
      hiddenNote: '工作目录、缓存与线程池见配置文件。',
      cli: 'CLI',
      codexBin: 'codex 可执行文件',
      codexBinHint: '留空则使用 PATH 上的 codex',
      codexBinHelp: '用 nvm、Homebrew 或 pnpm 安装时，填 `which codex` 输出的完整路径。',
      save: '保存',
      saving: '保存中…',
      revert: '撤销',
      saved: '已保存',
      refused: '保存被拒绝（版本可能已过期），请重试',
      dirty: '有未提交的改动',
      loading: '正在读取设置…',
      missing: '还没有读到本插件的设置命名空间。',
      readOnly: '当前设置不可写。',
      failed: '读取设置失败',
      models: '模型',
      modelsHint: '勾选本路由对外暴露的模型；全不选表示暴露 CLI 报告的全部可见模型。',
      modelsLoading: '正在读取模型目录…',
      modelsFailed: '读不到模型目录',
      modelsEmpty: 'CLI 当前没有报告任何可见模型。',
      enabledCount: '已启用',
      fetchModels: '获取可用模型',
      fetchUnsaved: '先保存或撤销才能刷新',
      fetching: '读取中…',
      synced: '已从 CLI 同步模型清单',
      syncRestoreFailed: '未能恢复原来的勾选',
      syncKeptTheirs: '刷新期间有人改了模型选择，保留了那份',
      syncRestoredAfterChange: '刷新期间有其他改动，已把你的模型选择放回',
      syncRestoreUnchecked: '无法确认刷新期间是否有其他改动，未核对你的模型选择',
      syncNotRefreshed: '刷新未执行：设置有其他改动，请重新读取后再试',
      refreshUnsafe: '无法安全刷新：浏览器不允许写入恢复标记，已改为只重新读取',
      syncRecovered: '上次刷新被中断，已把模型选择恢复',
      syncFailed: '读取目录失败',
      syncUnchanged: '目录已读取，未发现变化',
      toggleModel: '勾选即对该路由生效',
    }
    const en = {
      nav: 'Codex CLI',
      title: 'Codex CLI model route',
      pluginVersion: 'Plugin version',
      intro: 'A chat route: an OpenAI model answers; DSH tools are not forwarded. The CLI keeps the credentials.',
      profile: 'Third-party profile',
      thirdPartyProfile: 'Third-party profile prompt injection',
      thirdPartyProfileHelp: 'Allow recognized third-party plugin prompts to be sent to Codex. Off by default to reduce extra context. Takes effect on the next turn after saving and may cause the current conversation to re-create its Codex thread.',
      routes: 'Codex CLI is connected',
      routesPending: 'Checking the Codex CLI…',
      routesBroken: 'The Codex CLI is not answering',
      routesUnknown: 'The Codex CLI state cannot be confirmed right now',
      hiddenNote: 'Working directory, cache and thread pool live in the configuration file.',
      cli: 'CLI',
      codexBin: 'codex executable',
      codexBinHint: 'Blank uses codex from PATH',
      codexBinHelp: 'With nvm, Homebrew or pnpm, paste the full path printed by `which codex`.',
      save: 'Save',
      saving: 'Saving…',
      revert: 'Revert',
      saved: 'Saved',
      refused: 'The write was refused (possibly stale); try again',
      dirty: 'Uncommitted changes',
      loading: 'Reading settings…',
      missing: 'No settings namespace for this plugin yet.',
      readOnly: 'These settings are read-only here.',
      failed: 'Reading settings failed',
      models: 'Models',
      modelsHint: 'Tick the models this route exposes; none ticked exposes every visible model the CLI reports.',
      modelsLoading: 'Reading the model catalogue…',
      modelsFailed: 'The model catalogue is unavailable',
      modelsEmpty: 'The CLI reports no visible models right now.',
      enabledCount: 'enabled',
      fetchModels: 'Fetch available models',
      fetchUnsaved: 'Save or revert first',
      fetching: 'Reading…',
      synced: 'Model list synced from the CLI',
      syncRestoreFailed: 'The previous selection could not be restored',
      syncKeptTheirs: 'A model selection changed during the refresh; that one was kept',
      syncRestoredAfterChange: 'Something else changed during the refresh; your model selection was put back',
      syncRestoreUnchecked: 'Could not tell whether anything changed during the refresh; your model selection was not verified',
      syncNotRefreshed: 'The refresh did not run: the settings changed, so read them again first',
      refreshUnsafe: 'Cannot refresh safely: the browser refused to store a restore marker, so only a re-read happened',
      syncRecovered: 'The previous refresh was interrupted; your model selection was put back',
      syncFailed: 'The catalogue could not be read',
      syncUnchanged: 'Catalogue read; nothing changed',
      toggleModel: 'Tick to expose on this route',
    }

    /**
     * Design tokens of the running application.
     *
     * Every value resolves through a `--dsw-*` custom property so the page follows
     * the active theme instead of hard-coding colours; the fallbacks keep it
     * legible if a token is absent.
     */
    // Every value resolves through a `--dsw-*`/`--ds-*` custom property so the
    // panel follows the active theme. The fallbacks mirror the values in
    // `dsh-client-ui-theme/src/styles/base.css` and only apply when a token is
    // absent; they are not a second source of truth and must be re-checked when
    // the theme changes.
    const T = {
      label: 'var(--dsw-alias-label-primary, currentColor)',
      secondary: 'var(--dsw-alias-label-secondary, currentColor)',
      tertiary: 'var(--dsw-alias-label-tertiary, currentColor)',
      border: 'var(--dsw-alias-border-l2, rgba(127,127,127,0.25))',
      cardStroke: 'var(--dsw-alias-settings-card-stroke, rgba(127,127,127,0.25))',
      cardFill: 'var(--dsw-alias-settings-card-fill, rgba(127,127,127,0.05))',
      // Every thin border goes through this: a raw half-pixel stroke is only right
      // at DPR 2. The theme publishes `--dsh-hairline-width` as
      // `max(1, floor(0.5 * dpr)) / dpr` — exactly one device pixel at any DPR — and
      // recomputes it when the resolution changes, which is what keeps a card's
      // layout width equal to what it actually paints.
      //
      // The fallback stays at half a pixel. A positive border width keeps a one
      // device pixel minimum (measured in Chromium at DPR 1, 1.25, 1.5 and 2: all
      // one device pixel, no smearing), and the only two system files that use this
      // token pass the same fallback. `1px` would be twice as heavy at DPR 2.
      hairline: 'var(--dsh-hairline-width, 0.5px)',
      radiusSm: 'var(--dsw-radius-sm, 8px)',
      radiusLg: 'var(--dsw-radius-lg, 16px)',
      radiusXl: 'var(--dsw-radius-xl, 20px)',
      success: 'var(--dsw-alias-state-success-primary, #30a46c)',
      error: 'var(--dsw-alias-state-error-primary, #e5484d)',
      // `--dsh-font-family-code` is the *user* list and is usually unset; the
      // theme composes it into `--ds-font-family-code`, which is the value to use.
      code: 'var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace)',
    }

    // Typography mirrors the system settings sections: 18/28/500 for the page
    // title (`GeneralSection.module.css:14-18`), 13/22/500 for a group title
    // (`:37-42`), 14/22 for a page-level description (`ModelsSection.module.css:22-27`).
    const pageTitle = { margin: 0, fontSize: 18, lineHeight: '28px', fontWeight: 500, color: T.label }
    // 14/22 with tertiary colour: the page-level `.intro` of ModelsSection and
    // AgentPresetSection (`ModelsSection.module.css:22-27`).
    const pageIntro = { margin: '6px 0 0', fontSize: 14, lineHeight: '22px', color: T.tertiary }
    const pageHeader = { display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', columnGap: 8, rowGap: 0 }
    const pageVersion = { fontSize: 12, lineHeight: '20px', color: T.tertiary, whiteSpace: 'nowrap' }

    /** One settings card: a title rule, then rows separated by hairlines. */
    const card = {
      marginTop: 16,
      padding: '0 16px',
      background: T.cardFill,
      border: `${T.hairline} solid ${T.cardStroke}`,
      borderRadius: T.radiusXl,
    }
    const cardRow = { display: 'grid', gap: 8, padding: '16px 0', borderTop: `${T.hairline} solid ${T.border}` }
    const cardHead = {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
      padding: '13px 0 11px',
    }
    const cardHeadTitle = { margin: 0, fontSize: 13, lineHeight: '22px', fontWeight: 500, color: T.label }

    const label = { display: 'block', marginBottom: 6, fontSize: 13, lineHeight: '18px', color: T.secondary }
    const muted = { margin: '6px 0 0', fontSize: 12, lineHeight: '18px', color: T.tertiary }
    // Persistent guidance under a field label: unlike a placeholder it stays visible after
    // the reader starts typing, which is exactly when "which codex" matters.
    const helpStyle = { ...muted, display: 'block' }

    const field = {
      width: '100%',
      boxSizing: 'border-box',
      height: 32,
      padding: '0 10px',
      borderRadius: T.radiusSm,
      border: `${T.hairline} solid ${T.border}`,
      background: 'transparent',
      color: T.label,
      font: 'inherit',
      fontSize: 14,
      // No `outline: none` here: the theme's global :focus-visible ring is the
      // only focus indicator a keyboard user gets, and an inline override would
      // silently remove it.
    }


    /** Primary action: the inverted, high-contrast button the system pages use. */
    const primaryButton = {
      height: 32,
      padding: '0 16px',
      borderRadius: T.radiusSm,
      border: 'none',
      background: T.label,
      color: 'var(--dsw-alias-bg-base, #111)',
      font: 'inherit',
      fontSize: 14,
      fontWeight: 500,
      cursor: 'pointer',
    }
    /** Secondary action: outlined, never competing with the primary one. */
    const ghostButton = {
      height: 32,
      padding: '0 16px',
      borderRadius: T.radiusSm,
      border: `${T.hairline} solid ${T.border}`,
      background: 'transparent',
      color: T.label,
      font: 'inherit',
      fontSize: 14,
      cursor: 'pointer',
    }
    const smallGhostButton = { ...ghostButton, height: 28, padding: '0 12px', fontSize: 13 }

    const group = { display: 'grid', gap: 10 }
    const twoUp = { display: 'grid', gap: 16, gridTemplateColumns: '1fr 1fr' }
    const actions = { display: 'flex', gap: 10, alignItems: 'center', marginTop: 20, paddingBottom: 8 }
    const routeRow = {
      display: 'flex', gap: 10, alignItems: 'baseline', flexWrap: 'wrap',
      fontSize: 13, lineHeight: '20px', color: T.label,
    }
    const codeStyle = { fontFamily: T.code, fontSize: 12, color: T.label }

    /** One settings card: a head line, then hairline-separated rows. */
    function Card({ title, action, children }) {
      return h('section', { style: card },
        h('div', { style: cardHead },
          h('h3', { style: cardHeadTitle }, title),
          action ?? null),
        children)
    }

    /** One labelled text input. */
    function Text({ name, value, hint, help, onChange, t, disabled }) {
      // A disabled field must look disabled as well: `disabled` alone still paints
      // a full-strength input, which reads as "type here" and then swallows the
      // keystroke.
      const look = disabled === true ? { ...field, opacity: 0.6, cursor: 'default' } : field
      return h('label', null,
        h('span', { style: label }, t(name)),
        h('input', {
          style: look,
          type: 'text',
          value: value ?? '',
          disabled: disabled === true,
          // The placeholder only ever explains what goes in the box, and it disappears as
          // soon as something is typed; guidance that has to survive belongs under the
          // label.
          placeholder: hint === undefined ? '' : t(hint),
          onChange: event => onChange(name, event.target.value),
        }),
        help === undefined ? null : h('span', { style: helpStyle }, t(help)))
    }

    /** One labelled checkbox setting. */
    function Checkbox({ name, checked, label: labelText, help, onChange, disabled }) {
      const helpId = `${name}-help`
      const look = {
        accentColor: 'var(--dsw-alias-state-business-primary, #4c8dff)',
        cursor: disabled === true ? 'default' : 'pointer',
        opacity: disabled === true ? 0.5 : 1,
        margin: '2px 0 0',
      }
      return h('label', { style: { display: 'flex', alignItems: 'flex-start', gap: 10, cursor: disabled === true ? 'default' : 'pointer' } },
        h('input', {
          type: 'checkbox',
          checked: checked === true,
          disabled: disabled === true,
          'aria-label': labelText,
          'aria-describedby': help === undefined ? undefined : helpId,
          onChange: event => onChange(name, event.target.checked),
          style: look,
        }),
        h('span', { style: { display: 'grid', gap: 4, minWidth: 0 } },
          h('span', { style: { ...label, marginBottom: 0 } }, labelText),
          help === undefined ? null : h('span', { id: helpId, style: helpStyle }, help)))
    }

    /**
     * What the CLI has been seen to offer, kept in this browser.
     *
     * The Host catalogue advertises only the models the route currently serves,
     * so a model switched off would be unreachable from the panel that switches
     * it back on. This record is a UI cache, never configuration: it is written
     * by the panel, per browser, and never by the plugin.
     */
    const CACHE_KEY = 'dsh-codexcli.catalogue.v1'

    function readCache() {
      try {
        const raw = window.localStorage.getItem(CACHE_KEY)
        const parsed = raw === null ? [] : JSON.parse(raw)
        return Array.isArray(parsed) ? parsed : []
      } catch {
        return []
      }
    }

    function writeCache(models) {
      try {
        window.localStorage.setItem(CACHE_KEY, JSON.stringify(models))
      } catch {
        // A full or disabled storage only costs the record, never the panel.
      }
    }

    /**
     * The "a lift is in flight" marker.
     *
     * A refresh lifts the restriction before it reads, and the write-back only happens if
     * the page survives that window. Closing the tab in between leaves the document with
     * an empty selection and nothing to put it back — irreversible and silent. The marker
     * is the note to self that survives the tab: written before the lift, cleared when the
     * lift is settled, consulted on the next mount.
     */
    const PENDING_PREFIX = 'dsh-codexcli.pending.'

    function readPending(ns) {
      try {
        const raw = window.localStorage.getItem(`${PENDING_PREFIX}${ns}`)
        if (raw === null) return undefined
        const parsed = JSON.parse(raw)
        if (parsed === null || typeof parsed !== 'object') return undefined
        if (!Array.isArray(parsed.models)) return undefined
        return parsed
      } catch {
        return undefined
      }
    }

    function writePending(ns, marker) {
      try {
        window.localStorage.setItem(`${PENDING_PREFIX}${ns}`, JSON.stringify(marker))
        return true
      } catch {
        // Storage is full or blocked. The caller must not lift without a safety net.
        return false
      }
    }

    function clearPending(ns) {
      try {
        window.localStorage.removeItem(`${PENDING_PREFIX}${ns}`)
      } catch {
        // A marker that cannot be removed is harmless: recovery re-checks the document.
      }
    }

    /**
     * Combine the record with what the Host currently serves.
     *
     * The live list wins for order, names and levels; entries the route no
     * longer serves are appended so they stay switchable.
     */
    function mergeCatalogue(known, live) {
      const listed = new Set(live.map(model => model.id))
      return [...live, ...known.filter(model => !listed.has(model.id))]
    }

    /**
     * Compose what a refresh may truthfully report.
     *
     * Two independent facts must both survive: whether the catalogue could be
     * read, and whether the reader's selection was written back. Reporting one
     * while hiding the other is how the earlier "success" lie happened, so the
     * message is assembled from parts rather than picked from a single branch.
     * @param restored - the selection write-back succeeded.
     * @param observed - the last catalogue read; `undefined` means every read failed.
     * @param changed - the served set differs from the one on entry, by identity.
     * @param conflict - `false`, or which way the refresh resolved a moved document.
     * @returns locale keys to join, plus the tone they belong to.
     */
    function syncReport(restored, observed, changed, conflict = false) {
      const keys = []
      if (observed === undefined) keys.push('syncFailed')
      else keys.push(changed ? 'synced' : 'syncUnchanged')
      // A conflict is neither a success nor a failure of the write-back: there was no
      // write-back on purpose, because the newer selection belongs to someone else.
      // Two different resolutions, two different sentences: "kept theirs" and "put yours
      // back" are not the same outcome, and one message for both would describe the
      // document wrongly in one of the two cases.
      // The write result is checked first, for every outcome: reporting "put back" over a
      // failed write is the same lie this whole path exists to remove.
      if (restored !== true && conflict !== 'kept') keys.push('syncRestoreFailed')
      else if (conflict === 'kept') keys.push('syncKeptTheirs')
      else if (conflict === 'restored') keys.push('syncRestoredAfterChange')
      // Nothing could be verified on this path, so the sentence may not claim the
      // selection is back — only that it was not checked.
      else if (conflict === 'unchecked') keys.push('syncRestoreUnchecked')
      const tone = observed === undefined || (restored !== true && conflict !== 'kept')
        ? 'error'
        // A kept selection is neither a success nor a failure: the reader did not get their
        // selection back, and nothing is broken either. Grey.
        // Anything short of a proven restore is grey: kept, unchecked, and the rest.
        // "Restored after a conflict" is a best guess, not a success: the empty selection
        // we put back is only *probably* ours (the token proves nobody touched the token).
        // Everything short of a proven, uncontested restore stays grey.
        : conflict === false && changed ? 'success' : 'info'
      return { keys, tone }
    }

    /** True when a model is part of the route's selection; empty means all. */
    function isEnabled(id, stored) {
      const explicit = Array.isArray(stored) ? stored : []
      return explicit.length === 0 || explicit.includes(id)
    }

    /** True when a model name adds nothing over its id. */
    function nameIsRedundant(id, name) {
      const normalise = value => String(value).toLowerCase().replace(/[^a-z0-9]/g, '')
      return normalise(id) === normalise(name)
    }

    /**
     * Row styles matching the system provider editor's model list.
     *
     * The frame takes `radius-lg` (16px) rather than the card's own `radius-xl`
     * (20px), following the system, whose model entries sit inside a `radius-xl`
     * card at `radius-lg` (`ModelsSection.module.css:684-685`). It is a smaller
     * radius by convention, not geometry: the frame is inset from the card edge,
     * so an exactly concentric inner curve would be a much sharper one.
     */
    const listBox = {
      border: `${T.hairline} solid ${T.cardStroke}`,
      borderRadius: T.radiusLg,
      overflow: 'hidden',
    }
    const listRow = {
      display: 'grid',
      gridTemplateColumns: 'auto 1fr',
      gap: 10,
      alignItems: 'center',
      padding: '10px 12px',
      borderTop: `${T.hairline} solid ${T.border}`,
      fontSize: 13,
    }
    /**
     * Model availability and the route-wide thinking level, laid out like the
     * system provider editor: one bordered list where each row is toggled on or
     * off, plus a fetch action that re-reads the catalogue. A discovered model is
     * never deleted — switching it off is the whole operation, and the row stays
     * so it can be switched back on.
     */
    function ModelPicker({ t, models, stored, onChange, disabled }) {
      const explicit = Array.isArray(stored) ? stored : []
      const checked = id => (explicit.length === 0 ? true : explicit.includes(id))
      const materialize = () => (explicit.length === 0 ? models.map(model => model.id) : explicit)
      const commit = next => onChange('models', next.length === models.length ? [] : next)

      const toggle = id => {
        const base = materialize()
        commit(base.includes(id) ? base.filter(item => item !== id) : [...base, id])
      }

      return h('div', { style: { display: 'grid', gap: 8, padding: '0 0 14px' } },
        h('div', { style: listBox },
          models.length === 0
            ? h('div', { style: { ...listRow, gridTemplateColumns: '1fr' } }, h('span', { style: muted }, t('modelsEmpty')))
            : models.map((model, index) => h('div', {
              key: model.id,
              style: index === 0 ? { ...listRow, borderTop: 'none' } : listRow,
            },
            h('input', {
              type: 'checkbox',
              checked: checked(model.id),
              disabled: disabled === true,
              onChange: () => toggle(model.id),
              // `title` is only a tooltip fallback; the accessible name has to name
              // the model, or a screen reader reads a column of identical boxes.
              'aria-label': `${t('toggleModel')}: ${model.id}`,
              title: t('toggleModel'),
              // Let the theme decide the tick colour instead of the platform default.
              style: {
                accentColor: 'var(--dsw-alias-state-business-primary, #4c8dff)',
                // Mirrors the Checkbox primitive's disabled state: 0.5 and the
                // default cursor, so a locked row does not look tickable.
                cursor: disabled === true ? 'default' : 'pointer',
                opacity: disabled === true ? 0.5 : 1,
              },
            }),
            h('div', { style: { display: 'grid', gap: 2, minWidth: 0 } },
              h('div', { style: { display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' } },
                // The name is what the reader picks in a selector, so it leads here
                // too; the id follows only when it adds something the name does not,
                // because it is the identity a model is addressed by.
                h('span', null, model.name.length > 0 ? model.name : model.id),
                nameIsRedundant(model.id, model.name)
                  ? null
                  : h('code', { style: { fontSize: 12, color: T.tertiary } }, model.id)),
              model.efforts.length === 0
                ? null
                : h('span', { style: { ...muted, margin: 0, fontSize: 11 } }, model.efforts.join(' · ')))))),

        h('p', { style: muted }, t('modelsHint')))
    }

    /** The Settings section body. */
    function Section(props) {
      const t = props.t ?? (key => key)
      const settings = props.settings
      const modelsFace = props.models

      const [snapshot, setSnapshot] = React.useState({ status: 'loading' })
      /** One recovery per mount: a later re-read must not retry a settled attempt. */
      const recoveryAttempted = React.useRef(false)
      // A stable string key over the route ids the settings value carries; an
      // array here would change identity every render and loop the effect.
      const routeIdsKey = snapshot.status === 'ready'
        ? Object.keys(snapshot.value?.routes ?? {}).join('\n')
        : ''
      const [catalogue, setCatalogue] = React.useState({ status: 'loading' })
      // Every model this panel has seen. A model switched off disappears from
      // the Host catalogue, so without this record it could never be restored.
      const [known, setKnown] = React.useState(() => readCache())
      // Set during the ready render; lets callbacks declared above the early
      // return read the effective values without moving hook order around.
      const valuesRef = React.useRef({})
      const [draft, setDraft] = React.useState({})
      const [saving, setSaving] = React.useState(false)
      const [refreshing, setRefreshing] = React.useState(false)
      const [note, setNote] = React.useState(undefined)
      const [noteTone, setNoteTone] = React.useState('info')

      /** Locate this bundle's entry in a settings view (ns first, label fallback). */
      const findEntry = view => (view?.namespaces ?? []).find(item => {
        const key = String(item?.ns ?? item?.namespace ?? '')
        return key.includes(ROW_ID)
      })

      /**
       * Write with the current revision, retrying once against a fresh one.
       *
       * Any other writer — another settings surface, or this panel's own refresh
       * token — moves the revision, and a single optimistic attempt would then
       * fail for a reason the reader can do nothing about.
       */
      const mutate = async (ops) => {
        const first = await settings.mutate(snapshot.ns, ops, snapshot.revision)
        if (first?.ok === true) return first
        try {
          const fresh = await settings.describe()
          const entry = findEntry(fresh?.value)
          if (entry?.revision === undefined) return first
          return await settings.mutate(snapshot.ns, ops, entry.revision)
        } catch {
          return first
        }
      }

      const load = React.useCallback(async () => {
        if (settings === undefined) {
          setSnapshot({ status: 'failed', error: 'settings face is unavailable' })
          return
        }
        try {
          const response = await settings.describe()
          if (!response?.ok) {
            setSnapshot({ status: 'failed', error: response?.error?.message ?? 'describe failed' })
            return
          }
          const view = response.value ?? {}
          const namespaces = view.namespaces ?? []
          const entry = findEntry(view)
          if (entry === undefined) {
            // Name the namespaces the Host did report: a screenshot of this line
            // is enough to correct the lookup without a debugger.
            const available = namespaces
              .map(item => String(item?.ns ?? item?.namespace ?? '?'))
              .slice(0, 12)
              .join(', ')
            setSnapshot({ status: 'missing', error: available.length === 0 ? 'none' : available })
            return
          }
          setSnapshot({
            status: 'ready',
            ns: entry.ns ?? entry.namespace,
            value: entry.value ?? {},
            revision: entry.revision,
            writable: view.writable !== false,
          })
          setDraft({})
          void recoverPending(entry.ns ?? entry.namespace)
          // The note is deliberately left alone: this runs whenever the document changes,
          // including a change somebody else made, and clearing it here deleted a message
          // the reader was still looking at. `change()` invalidates an outcome because the
          // draft moved on, `setStatus()` replaces it, `revert` drops it — three owners are
          // enough; a background re-read is not one of them.
        } catch (error) {
          setSnapshot({ status: 'failed', error: error instanceof Error ? error.message : String(error) })
        }
      }, [settings])

      /**
       * Finish a lift that a previous page left behind.
       *
       * The marker alone is not enough to act on: the reader may have legitimately changed
       * the selection after the crash. Only a document that still looks like our own lift —
       * an empty selection carrying the token from that lift — may be written back.
       * @param ns - the settings namespace the marker belongs to.
       * @param revision - the revision the read returned, used as the write's fence.
       * @param value - the document as read.
       */
      /**
       * Finish a lift that is still pending, reading the document first.
       *
       * Two callers, one rule: the mount recovery speaks about what it did, while the retry
       * after a failed write-back stays silent — the refresh already reported that failure,
       * and saying it twice about one attempt is noise.
       * @param ns - the settings namespace the marker belongs to.
       * @param silent - report nothing, only act.
       */
      const finishPending = async (ns, silent) => {
        if (settings === undefined || ns === undefined) return
        const marker = readPending(ns)
        if (marker === undefined) return 'none'
        let entry
        try {
          const live = await settings.describe()
          entry = findEntry(live?.value)
        } catch {
          return 'failed' // unreadable: keep the marker for the next mount
        }
        const looksLikeOurLift = Array.isArray(entry?.value?.models)
          && entry.value.models.length === 0
          && entry.value?.refreshToken === marker.token
        if (!looksLikeOurLift) {
          // The document moved on: the marker describes a lift that no longer exists.
          clearPending(ns)
          return 'none'
        }
        try {
          const write = await settings.mutate(
            ns,
            [{ op: 'set', path: ['models'], value: marker.models }],
            entry.revision,
          )
          if (write?.ok === true) {
            // Cleared only once the selection is really back: clearing before the write left
            // a failure with no marker and no second chance — the irreversible window again.
            clearPending(ns)
            // The silent caller words the outcome itself; a second voice here would be
            // overwritten by its settlement anyway.
            if (!silent) setStatus(t('syncRecovered'), 'info')
            return 'restored'
          }
          if (!silent) setStatus(t('syncRestoreFailed'), 'error')
          return 'failed'
        } catch {
          if (!silent) setStatus(t('syncRestoreFailed'), 'error')
          return 'failed'
        }
      }

      /** One recovery per mount: a later re-read must not word the same attempt twice. */
      const recoverPending = async (ns) => {
        if (recoveryAttempted.current) return
        recoveryAttempted.current = true
        await finishPending(ns, false)
      }

      /**
       * Read the model catalogue.
       *
       * This goes through the harness models face, never the CLI directly, so the
       * list arrives already narrowed by this route's `models` setting
       * (`CodexChatAdapter.listModels` filters by `enabledModels`). A plain read
       * therefore hides every model the user switched off — which is exactly why
       * `refreshCatalogue` lifts the restriction first and writes the selection
       * back afterwards.
       *
       * This reader accepts and forwards no catalogue options: the Remote's
       * `catalog()` takes none. Forced re-probes are orchestrated separately,
       * by `refreshCatalogue` bumping `refreshToken`.
       */
      const loadCatalogue = React.useCallback(async () => {
        if (routeIdsKey === '') return undefined
        if (modelsFace === undefined) {
          setCatalogue({ status: 'failed', error: 'catalogue face is unavailable' })
          return undefined
        }
        try {
          const response = await modelsFace.catalog()
          if (!response?.ok) {
            setCatalogue({ status: 'failed', error: response?.error?.message ?? 'catalog failed' })
            return
          }
          const groups = response.value?.groups ?? []
          const routeIds = routeIdsKey.split('\n').filter(item => item.length > 0)
          const group = groups.find(item => routeIds.includes(String(item?.id ?? '')))
          const models = (group?.models ?? []).map(item => ({
            id: String(item?.id ?? ''),
            name: String(item?.name ?? item?.id ?? ''),
            efforts: (item?.reasoning?.efforts ?? []).map(level => String(level?.id ?? '')).filter(Boolean),
          })).filter(model => model.id.length > 0)
          setCatalogue({ status: 'ready', models })
          return models
        } catch (error) {
          setCatalogue({ status: 'failed', error: error instanceof Error ? error.message : String(error) })
          return undefined
        }
      }, [modelsFace, routeIdsKey])

      /**
       * Re-probe the CLI, then re-read.
       *
       * Bumping `refreshToken` is a user action written through the settings
       * service; the Host watches its own document and answers with a catalogue
       * read. That is the only supported way for a panel to force a probe, since
       * the Client cannot address a Host method of its own.
       */
      const refreshCatalogue = React.useCallback(async () => {
        // The button is disabled when read-only, but the handler is reachable on
        // its own (the render smoke calls it directly), so the refusal lives here too.
        if (settings === undefined || snapshot.status !== 'ready' || snapshot.writable === false) return
        // Same reason as the disabled button: a refresh writes a selection, so it must not
        // carry an unsaved one.
        if (Object.keys(draft).length > 0) return
        setRefreshing(true)
        try {
          const previous = valuesRef.current.models
          const restore = Array.isArray(previous) ? previous : []
          // The Host serves only the enabled models, so a plain re-read can never
          // reveal one the CLI added. Lifting the restriction for the duration of
          // the read is the only way to see the full CLI catalogue; the previous
          // selection is written back immediately afterwards.
          //
          // Both ops go in ONE mutate because they are one atomic write. Split
          // across two calls, a failure between them would leave `models: []`
          // persisted — the restriction silently lifted for good — while the
          // refresh had not even started, and `restore` would never run.
          // fenced on the revision the reader was looking at: if another writer moved the
          // document since, clearing the selection to run a probe would silently undo
          // their work before we ever got to read it back.
          // The token doubles as a fingerprint of our own lift: it is the only thing this
          // panel writes that nothing else touches, so seeing it unchanged afterwards
          // proves the empty `models` in the document is ours and not someone's choice.
          // Only ever compared for equality, but a bare millisecond collides when two panels
          // refresh in the same one, and each would take the other's lift for its own.
          const liftToken = Date.now() + Math.random()
          // The marker goes in before the lift, carrying the selection to put back. Without
          // it, a tab closed in the window below leaves the route open to every model.
          // Two panels refreshing at once overwrite each other's marker, which is harmless:
          // both read the same `models` first, so both carry the same value to restore, and
          // the revision fence decides who may write. Only the token has to be remembered —
          // a timestamp nobody reads is a field that rots.
          if (!writePending(snapshot.ns, { models: restore, token: liftToken })) {
            setStatus(t('refreshUnsafe'), 'error')
            return
          }
          const opened = await settings.mutate(snapshot.ns, [
            { op: 'set', path: ['models'], value: [] },
            { op: 'set', path: ['refreshToken'], value: liftToken },
          ], snapshot.revision)
          if (opened?.ok !== true) {
            // Confirmed refusal: the document was not touched (both ops are one write), so
            // the marker describes a lift that never happened.
            clearPending(snapshot.ns)
            const raced = opened?.error?.code === 'settings/conflict'
            setStatus(t(raced ? 'syncNotRefreshed' : 'refused'), 'error')
            return
          }
          // The baseline is the revision OUR lift produced, from its own response: a
          // `describe()` here would fold a third write that landed in between into the
          // baseline, and `moved` would then look innocent. A response without a revision is
          // handled by the unfenced path, never by guessing.
          const liftedRevision = opened?.value?.revision ?? opened?.revision
          // Nothing to fence against, and leaving the restriction lifted would hand the
          // route every model — worse than an unfenced restore, and worse in the direction
          // of cost. The value written is the panel's effective selection, not the snapshot
          // taken before the wait: with nothing provable, the newest reader intent wins.
          //
          /**
           * The fence could not be established: classify what is in the document right now.
           *
           * A selection that landed during the wait is still someone's, so it is kept; only
           * when the document still holds our empty lift is the stored selection written
           * back. Either way the report says what happened to the catalogue (`changed`) —
           * claiming "nothing changed" because the fence was missing was a lie of its own.
           * @param observed - the catalogue read, if it happened.
           * @param changed - whether that read found a different served set.
           */
          const withoutFence = async (observed, changed) => {
            let current
            let liveRevision
            let readFailed = false
            try {
              const live = await settings.describe()
              const liveEntry = findEntry(live?.value)
              current = liveEntry?.value?.models
              liveRevision = liveEntry?.revision
            } catch {
              // A write is the one thing that cannot be taken back: with nothing established,
              // whatever is in the document stays there.
              current = undefined
              readFailed = true
            }
            // Only a literally empty array can be our own lift. An unset `models` is
            // somebody's "all models" just as much as a list is somebody's subset, and
            // treating it as "nobody chose" would overwrite it.
            const someoneChose = readFailed || !(Array.isArray(current) && current.length === 0)
            // Same rule as the fenced write: no retry, and a conflict is reported rather than
            // silently overwritten.
            const blind = someoneChose
              ? undefined
              : await settings.mutate(snapshot.ns, [{ op: 'set', path: ['models'], value: restore }], liveRevision)
            const report = syncReport(
              someoneChose ? undefined : blind?.ok === true,
              observed,
              changed,
              'unchecked',
            )
            setStatus(report.keys.map(key => t(key)).join(' · '), report.tone)
          }
          // The probe re-reads the CLI, which can take seconds on a cold child,
          // so the read is retried until the served set changes or the budget runs out.
          const known = Array.isArray(valuesRef.current.catalogModels)
            ? valuesRef.current.catalogModels
            : []
          // Compare identity, not size: a CLI that swaps one model for another
          // keeps the count identical while the served set really did change.
          const beforeIds = new Set(known.map(entry => entry.id))
          let observed
          let changed = false
          for (let attempt = 0; attempt < 5; attempt += 1) {
            await new Promise(resolve => { setTimeout(resolve, 1200) })
            const read = await loadCatalogue()
            if (!Array.isArray(read)) continue
            observed = read
            changed = read.length !== known.length || read.some(entry => !beforeIds.has(entry.id))
            if (changed) break
          }
          let restored
          let conflict = false
          try {
            const current = await settings.describe()
            const entry = findEntry(current?.value)
            if (entry === undefined) {
              // Our own row is gone from the document: nothing can be reasoned about, so it
              // takes the same path as an unreadable baseline instead of relying on
              // `undefined !== number` to land somewhere sensible by accident.
              await withoutFence(observed, changed)
              return
            }
            if (liftedRevision === undefined) {
              // No baseline: the revision comparison is meaningless here, so classify by
              // what the document holds instead.
              await withoutFence(observed, changed)
              return
            }
            const moved = entry.revision !== liftedRevision
            const liveModels = entry?.value?.models
            // Our lift is untouched only if `models` is literally the empty array we wrote
            // AND our token is still there. An unset `models` is somebody's "all models"
            // just as much as a list is somebody's subset, so it is never ours to replace.
            const ourLiftAlone = Array.isArray(liveModels) && liveModels.length === 0
              && entry?.value?.refreshToken === liftToken
            conflict = moved ? (ourLiftAlone ? 'restored' : 'kept') : false
            if (!moved || ourLiftAlone) {
              // Fenced on the revision this decision was made against, and never retried: the
              // retrying helper re-reads and then writes unconditionally, which is exactly the
              // window the fence exists to close.
              const write = await settings.mutate(
                snapshot.ns,
                [{ op: 'set', path: ['models'], value: restore }],
                entry.revision,
              )
              if (write?.ok !== true && write?.error?.code === 'settings/conflict') conflict = 'unchecked'
              restored = write
            }
          } catch {
            // A failed read leaves the write-back unproven, which the report says.
            restored = undefined
          }
          let recovered = false
          if (restored?.ok === true) clearPending(snapshot.ns)
          // A failed write-back leaves the restriction lifted. Retry once, silently: the
          // reader was already told the write failed, and waiting for the next mount would
          // leave the route open for the rest of the session.
          // The retry's outcome has to reach the settlement: speaking the first, already
          // superseded failure tells the reader their selection is lost while it is right
          // there in the document.
          else recovered = await finishPending(snapshot.ns, true) === 'restored'
          const report = syncReport(recovered || restored?.ok === true, observed, changed, conflict)
          if (recovered) report.keys.push('syncRecovered')
          // The refresh moved the document twice (lift and write-back) without the panel
          // hearing about it, so `snapshot.revision` is stale and a second click would look
          // like somebody else's conflict. Re-read first, then speak — `load()` clears the
          // note, so the order matters.
          await load()
          setStatus(report.keys.map(key => t(key)).join(' · '), report.tone)
        } catch (error) {
          // Every failure has to reach the reader: a silent rejection here looked
          // exactly like a dead button.
          const detail = error instanceof Error ? error.message : String(error)
          setStatus(`${t('refused')} [${detail}]`, 'error')
        } finally {
          setRefreshing(false)
        }
      }, [settings, snapshot.status, snapshot.writable, mutate, loadCatalogue, t])

      React.useEffect(() => { void load() }, [load])
      React.useEffect(() => { void loadCatalogue() }, [loadCatalogue])

      React.useEffect(() => {
        if (catalogue.status !== 'ready') return
        const live = Array.isArray(catalogue.models) ? catalogue.models : []
        if (live.length === 0) return
        setKnown(current => {
          const merged = mergeCatalogue(current, live)
          const unchanged = merged.length === current.length
            && merged.every((model, index) => model.id === current[index]?.id)
          if (unchanged) return current
          writeCache(merged)
          return merged
        })
      }, [catalogue])

      const header = h('div', { style: pageHeader },
        h('h2', { style: pageTitle }, t('title')),
        h('span', { style: pageVersion }, `${t('pluginVersion')} v${PLUGIN_VERSION}`))
      if (snapshot.status !== 'ready') {
        const line = snapshot.status === 'loading'
          ? t('loading')
          : `${t(snapshot.status === 'missing' ? 'missing' : 'failed')}`
            + `${snapshot.error === undefined ? '' : ` [${snapshot.error}]`}`
        return h('div', null, header, h('p', { style: muted }, line))
      }

      const section = snapshot.value ?? {}
      const routes = section.routes ?? {}
      const effective = key => (Object.hasOwn(draft, key) ? draft[key] : section[key])
      const dirty = Object.keys(draft).length > 0
      // Two different reasons a control must not accept input: the document is
      // read-only (nothing to save), or a save is in flight. They disable the same
      // controls but say different things, so they stay separate values.
      const locked = snapshot.writable === false
      // A refresh writes the previous selection back over the whole value, so an
      // edit made while it runs would be discarded without a word. Busy means busy
      // for input as well, not just for the buttons.
      const busy = saving || refreshing === true
      const writable = !locked && !busy

      /**
       * What the heading may honestly claim about the route.
       *
       * "Not answering" needs positive evidence: a route that is registered and a catalogue
       * read that came back empty or failed on its own account. A missing models face, or a
       * read that failed while a refresh was running, only means nothing was observed —
       * reporting that as a failure would blame the route for someone else's state.
       */
      const routeHealth = () => {
        if (routeIdsKey === '') return 'routesBroken'
        const failed = catalogue.status === 'failed'
        const empty = catalogue.status === 'ready' && (catalogue.models ?? []).length === 0
        if (failed || empty) {
          // Nothing to observe: the harness offers no catalogue face, or a refresh was
          // already running, so the failure says nothing about this route.
          if (modelsFace === undefined || refreshing === true) return 'routesUnknown'
          return 'routesBroken'
        }
        return catalogue.status === 'ready' ? 'routes' : 'routesPending'
      }

      /** Report an outcome with the colour the design system gives it. */
      const setStatus = (text, tone = 'info') => {
        setNote(text)
        setNoteTone(tone)
      }

      const change = (key, next) => {
        setNote(undefined)
        setDraft(current => {
          const copy = { ...current }
          const baseline = key === 'injectThirdPartyProfile' ? section[key] === true : section[key]
          if (next === baseline) delete copy[key]
          else copy[key] = next
          return copy
        })
      }

      const save = async () => {
        if (!dirty || !writable) return
        setSaving(true)
        const ops = Object.entries(draft).map(([key, next]) => {
          // An emptied text field means "back to the default", not "use the empty string":
          // the schema accepts '' and the runtime would then try to spawn that path, which
          // fails on every request while the panel says it is merely blank.
          const cleared = typeof next === 'string' && next.trim() === ''
          return next === undefined || cleared
            ? { op: 'unset', path: [key] }
            : { op: 'set', path: [key], value: next }
        })
        let ok = false
        try {
          const response = await mutate(ops)
          ok = response?.ok === true
        } catch {
          ok = false
        }
        setSaving(false)
        if (ok) {
          await load()
          setStatus(t('saved'), 'success')
        } else {
          setStatus(t('refused'), 'error')
        }
      }

      const models = Array.isArray(catalogue.models) ? catalogue.models : []
      const rows = mergeCatalogue(known, models)
      // Published after the rows exist, so the refresh callback can tell whether
      // a re-read actually found anything new.
      valuesRef.current = { models: effective('models'), catalogModels: models }

      // Returns the promise so a caller (including the render smoke) can await the
      // whole sequence; React ignores a handler's return value anyway.
      const onRefreshAction = () => refreshCatalogue()
      const toneColour = noteTone === 'error' ? T.error : noteTone === 'success' ? T.success : T.tertiary
      try {
        return h('div', { style: { paddingBottom: 8 } },
          header,
          h('p', { style: pageIntro }, t('intro')),
          // An outcome is an event, so it announces itself; the dirty/read-only chip
          // below is a persistent state and stays silent, or every keystroke would
          // drown the outcome out.
          //
          // Two containers, one per role, mounted for good and mostly empty:
          //  - a region inserted together with its first message is not announced by
          //    every screen reader, so it has to exist beforehand;
          //  - a role that changes with the text is cached by some screen readers,
          //    which then stay silent about the error.
          // Errors interrupt (alert), everything else waits its turn (status) — the
          // same split the system settings pages use.
          h('p', {
            role: 'status',
            // Explicit although `status` implies it: some AT/browser pairs have
            // ignored the implied value, and the redundancy costs nothing. Do not
            // "clean it up".
            'aria-live': 'polite',
            style: {
              ...pageIntro,
              // The gap belongs to the message, not to the empty container.
              marginTop: note !== undefined && noteTone !== 'error' ? 10 : 0,
              color: toneColour,
            },
          }, note !== undefined && noteTone !== 'error' ? note : ''),
          h('p', {
            role: 'alert',
            'aria-live': 'assertive',
            style: {
              ...pageIntro,
              marginTop: note !== undefined && noteTone === 'error' ? 10 : 0,
              color: T.error,
            },
          }, note !== undefined && noteTone === 'error' ? note : ''),

          h(Card, { title: t(routeHealth()) },
            h('div', { style: { ...cardRow, borderTop: 'none' } },
              Object.keys(routes).length === 0
                ? h('span', { style: muted }, '—')
                : Object.entries(routes).map(([id, route]) => h('div', { key: id, style: routeRow },
                  h('code', { style: codeStyle }, id),
                  h('span', { style: { color: T.secondary } }, route?.displayName ?? ''))),
              h('p', { style: muted }, t('hiddenNote')))),

          h(Card, {
            title: t('models'),
            action: h('div', { style: { display: 'flex', alignItems: 'center', gap: 12 } },
              h('span', { style: { ...muted, margin: 0 } }, `${t('enabledCount')} ${rows.filter(row => isEnabled(row.id, effective('models'))).length} / ${rows.length}`),
              h('button', {
                type: 'button',
                onClick: onRefreshAction,
                // A refresh writes the whole selection, so offering it while a tick is
                // unsaved would quietly commit that tick: the button means "probe", not
                // "save".
                disabled: refreshing === true || locked || dirty,
                style: {
                  ...smallGhostButton,
                  cursor: refreshing === true || locked || dirty ? 'default' : 'pointer',
                  // System buttons use 0.4 when disabled (Button.module.css:18-21).
                  opacity: refreshing === true || locked || dirty ? 0.4 : 1,
                },
              }, refreshing === true ? t('fetching') : dirty ? t('fetchUnsaved') : t('fetchModels'))),
          },
          catalogue.status === 'failed'
            ? h('div', { style: cardRow }, h('p', { style: muted }, `${t('modelsFailed')} [${catalogue.error ?? ''}]`))
            : null,
          catalogue.status === 'loading'
            ? h('div', { style: cardRow }, h('p', { style: muted }, t('modelsLoading')))
            : null,
          rows.length === 0 && catalogue.status === 'ready'
            ? h('div', { style: cardRow }, h('p', { style: muted }, t('modelsEmpty')))
            : null,
          rows.length === 0 ? null : h(ModelPicker, {
            t,
            models: rows,
            stored: effective('models'),
            onChange: change,
            disabled: !writable,
          })),

          h(Card, { title: t('profile') },
            h('div', { style: cardRow },
              h(Checkbox, {
                name: 'injectThirdPartyProfile',
                checked: effective('injectThirdPartyProfile') === true,
                label: t('thirdPartyProfile'),
                help: t('thirdPartyProfileHelp'),
                onChange: change,
                disabled: !writable,
              }))),

          h(Card, { title: t('cli') },
            h('div', { style: cardRow },
              h(Text, {
                name: 'codexBin',
                value: effective('codexBin'),
                hint: 'codexBinHint',
                help: 'codexBinHelp',
                onChange: change,
                disabled: !writable,
                t,
              }))),

          h('div', { style: actions },
            h('button', {
              type: 'button',
              disabled: !writable || !dirty,
              onClick: save,
              style: {
                ...primaryButton,
                cursor: writable && dirty ? 'pointer' : 'default',
                opacity: writable && dirty ? 1 : 0.4,
              },
            }, saving ? t('saving') : t('save')),
            h('button', {
              type: 'button',
              disabled: !writable || !dirty,
              onClick: () => { setDraft({}); setNote(undefined) },
              style: { ...ghostButton, cursor: writable && dirty ? 'pointer' : 'default', opacity: writable && dirty ? 1 : 0.4 },
            }, t('revert')),
            h('span', { style: { ...muted, margin: 0 } },
              locked ? t('readOnly') : dirty ? t('dirty') : '')))
      } catch (error) {
        // Element construction failures must not retire the slot entry; report
        // them here so the section keeps rendering something readable.
        const detail = error instanceof Error ? error.message : String(error)
        return h('div', null, header, h('p', { style: muted }, `render failed: ${detail}`))
      }
    }

    /**
     * Surface a render failure as text.
     *
     * The shell renders nothing when a section throws, which reads exactly like
     * "no content" and hides the cause. This boundary keeps the message on screen.
     */
    class RenderBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: undefined }
      }

      static getDerivedStateFromError(error) {
        return { error }
      }

      render() {
        if (this.state.error !== undefined) {
          const detail = this.state.error instanceof Error
            ? `${this.state.error.message}`
            : String(this.state.error)
          return h('div', null,
            h('h2', { style: pageTitle }, this.props.title ?? 'Codex CLI'),
            h('p', { style: muted }, `render failed: ${detail}`))
        }
        return this.props.children
      }
    }

    /** Navigation glyph; the shell sizes it. */
    /**
     * Settings navigation glyph: the route's `</>` mark.
     *
     * Drawn with `currentColor` and no background plate, so the shell's own label
     * colour decides the tone and the icon follows the active theme — white on the
     * dark theme, dark on the light one — exactly like the built-in section icons.
     */
    function NavIcon({ size = 16, className } = {}) {
      const stroke = {
        stroke: 'currentColor',
        strokeWidth: 2,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        fill: 'none',
      }
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        className,
        fill: 'none',
        xmlns: 'http://www.w3.org/2000/svg',
        'aria-hidden': true,
        style: { display: 'block', flex: 'none' },
      },
      // A shell prompt reads as "CLI" at 16px, where a `</>` mark crowds.
      h('path', { d: 'M5 7l5 5-5 5', ...stroke }),
      h('path', { d: 'M13 17h6', ...stroke }))
    }

    return {
      // `remote` supplies the service itself; `remote.settings` is a separate
      // injection key. Listing only the sub-namespace made the slot's inject
      // thunk throw while building props, which rendered nothing at all.
      inject: ['slots', 'locale', 'remote', 'remote.settings', 'remote.models'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'codex-cli settings locale')
        const t = ctx.locale.bind(NS)
        // Bound here so the component never touches a service getter during
        // render: an un-injected namespace throws at property access. A failure
        // here must not stop the section from registering — the panel reports it
        // instead of rendering nothing.
        // Each namespace is resolved on its own: one the client cannot reach
        // must leave the section working with the others, and an unreachable
        // name in the module's `inject` list would stop the plugin applying at
        // all — so nothing beyond the declared four is touched here.
        let settingsFace
        let modelsFace
        try {
          settingsFace = ctx.remote.settings
        } catch {
          settingsFace = undefined
        }
        try {
          modelsFace = ctx.remote.models
        } catch {
          modelsFace = undefined
        }
        ctx.effect(() => ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon',
          id: NS,
          order: 120,
          label: () => t('nav'),
        }, NavIcon)))

        // A minimal class boundary only when the module table really provides
        // one; otherwise register the section directly rather than risk the
        // wrapper itself throwing.
        const Boundary = typeof React.Component === 'function' ? RenderBoundary : undefined
        const SectionEntry = Boundary === undefined
          ? Section
          : props => h(Boundary, { title: t('title') }, h(Section, props))

        ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: NS,
          order: 120,
          label: () => t('nav'),
          // The client half cannot see the Host plugin's variables: provider
          // ids come from the settings value, not from `config`.
          inject: () => ({ t, settings: settingsFace, models: modelsFace }),
        }, SectionEntry)))
      },
    }
  },
})
