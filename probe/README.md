# Probes

This directory is how the route's protocol facts were established. The codex app-server is
an experimental interface: its schema is generated, its behaviour is version-specific, and
several decisions in this bundle exist only because a probe showed the alternative was not
available. For the upgrade workflow, candidate audit, risk matrix and evidence rules, follow
[`docs/CODEX-UPGRADE.md`](../docs/CODEX-UPGRADE.md).

## `scripts/` — three kinds, three purposes

**Gates** are the scripts a failure must not be explained away. `npm run verify` is layered (`--offline` / `--host` / --cli/--live); the scripts below belong to different layers and some require host fixtures. `b0-smoke-m0.mjs` is the shorter `npm run smoke`. Do not edit one to make a change pass; fix the change, or explain why the assertion itself was wrong.

```
b0-smoke-m0.mjs             npm run smoke: the child answers and reports a catalogue
p0-lost-frame-check.mjs     early/late frames, cancellation, cleanup and commit timing
i0-empty-config-check.mjs   blank codexBin resolves to the PATH binary
d0-client-render-smoke.mjs  the settings panel renders, and its states are honest
d0-inject-check.mjs         the client bundle injects without leaking state
e0-model-policy-check.mjs   which models are served, refused, and how a dead child reads
f0-turn-input-check.mjs     which text a thread receives on every path
g0-settings-live-check.mjs  --fake-path offline recording fake CLIs; real lifecycle --live still BLOCKED
h0-rpc-deadline-check.mjs   a hung child fails the turn instead of hanging it
9a-thread-filing-check.mjs  --live real CLI/model remains BLOCKED; isolated fake-CLI/SQLite matrix is offline probe only
9c-resume-binding-check.mjs one session stays one thread, including after an idle window
9d-binding-persistence-check.mjs  v2 binding persistence/restore plus managed staging, ack/ledger failures
9e-session-surface-check.mjs  every-turn policy/roots and unresolved-surface failures reach the wire
v011-protocol-contract-check.mjs   offline protocol observations and fixture schema contract
v011-aux-ownership-check.mjs       helpers stay outside bindings/pool/gates/S
v011-store-contract-check.mjs      atomic binding+placement CAS, journal and durable ack contract
v011-execution-coordinator-check.mjs  shared gate, generations, recovery protections
v011-display-lifecycle-check.mjs   H staging, committed-only promote/retire, barriers, no delete
v012-context-projection-check.mjs  projected history/route+subagent contracts, dynamic runtime/time,
                                   input classification, helper read-only, v3 binding migration
```

**Default v0.2.0 / v0.2.3 regression probes** (single source: `scripts/lib/verify-plan.mjs`):

```
v020-agent-route-check.mjs        route registration and fixed-tool surface
v020-agent-answer-check.mjs       answer selection, activity sink and usage delivery
v020-agent-activity-check.mjs     summary normalization, persistence and Remote authorization (incl. real uninjected plugin-scope Context)
v020-agent-integration-check.mjs  isolated real host + fake CLI integration (requires host layer)
v020-agent-ui-check.mjs           agent UI presentation states

v023-ui-react-check.mjs           real React settings component rendering (incl. model TTL/on-demand validation, error states, CLI four states/cancel editing)
v023-settings-integration-check.mjs  settings controller + bridge integration
v023-catalog-refresh-check.mjs    catalogue refresh and TTL source behavior
```

The five independent (non-default-gate) `v023-*` scripts are `v023-settings-client-bridge-check.mjs`, `v023-settings-controller-check.mjs`, `v023-settings-controller-events-check.mjs`, `v023-settings-refresh-check.mjs`, and `v023-settings-refresh-coordinator-check.mjs`. Eight `v023-*` files in total = three default + five independent.

**Maintained upgrade probes** are not default gates and only spend model quota with an explicit
flag. They run in a temporary `CODEX_HOME` with a private auth copy and clean up after themselves:

```
9b-upgrade-compat-check.mjs --live    one real streamed turn, store filing and DSH group
i7-idle-resume-check.mjs --live       two real turns proving idle resume and turns-list verification
```

`9b --self-test` is a no-inference maintenance check in `npm run verify`.

Non-default scripts are not all dead snapshots: the generated index below separates default verify
steps, maintained non-default probes, historical/snapshot helpers and fixed fixtures. Status and
dependencies come from `scripts/lib/verify-plan.mjs`; consult each script and `docs/FIX-LOG.md` for
its specific purpose. Historical scripts may no longer parse against the current adapter signature.

Round-2 snapshots include `i1-abort-cleanup-check.mjs`, `i2-policy-matrix-check.mjs`,
`i3-resume-settings-check.mjs`, `i4-turn-policy-check.mjs`, `i5-adapter-switch-check.mjs`,
and `i6-apply-persistence-check.mjs`; i1's evidence is recorded in FIX-LOG, and i2–i6's
redacted JSON evidence lives in `evidence/`.

`i6-apply-persistence-check.mjs` is a real apply/CLI/model lifecycle snapshot and requires
explicit live authorization; it is not part of the default gate.

**Evidence** lives one level up: `REPORT-*.md` records what the CLI does, `codex-schema/`
and `app-server-ts/` are the generated schema those reports cite by line, and
`reference/` holds the DSH mock the adapter was measured against.

## `auth/` and `logs/` are not in the repository

They held a generated CA key pair and raw app-server traffic, including this account's own
tokens. `.gitignore` keeps them out; a committed secret cannot be removed by a later delete.

## Generated protocol evidence

```bash
codex app-server generate-ts --out probe/app-server-ts
codex app-server generate-json-schema --experimental --out probe/codex-schema
```

These directories are tracked because the protocol reports cite them by line, and a line
number only means something for the version it came from. They were generated against
`codex-cli 0.180.0`, the current verified baseline. TypeScript bindings use
the default (non-experimental) surface; the JSON wire authority includes experimental
methods because the route carries an explicit sandbox policy.

Use `npm run upgrade:audit` to compare a candidate without modifying these files. Only after
review and required live checks, follow the promote steps in
[`docs/CODEX-UPGRADE.md`](../docs/CODEX-UPGRADE.md) and replace each whole directory together;
a mixed tree would leave citations resolving against schema the reports never saw.

The unified routing, dedicated delegation and command checks in `v030-unified-check.mjs`,
`v030-delegation-check.mjs`, `v030-commands-check.mjs` and the speed checks in
`v031-speed-check.mjs` are also imported by the
offline `agent-route` probe. They run in the same process, not as a new verify step.
The OpenAI main-session delegation checks in `v038-delegation-call-check.mjs` (which imports
`v038-delegation-dispatch-check.mjs`) are likewise run only through the `agent-route` probe.
The release staging and updater checks in `v0310-release-update-check.mjs` are called by the
offline `package-shape` step and do not add a separate schedule entry.
The v0.3.11 `/find-subagent` client command checks in `v0311-find-subagent-check.mjs` are likewise
run only through the `agent-route` probe and add no separate schedule entry.
The v0.3.13 DSH archive-link checks in `v0313-archive-link-check.mjs` (native archive/restore
follow-up, thread reattach and counterexamples) and `v0313-archive-ui-check.mjs` (native row
actions, archived finder rows, notices and scoped style) are also imported by that probe and add
no separate schedule entry.
The v1.0.0 model-scope guard and owner Remote checks in `v100-model-scope-check.mjs` are likewise
imported by the `agent-route` probe and add no separate schedule entry.

<!-- probe-index:start (generated from scripts/lib/verify-plan.mjs; manual refresh: node scripts/check-probe-index.mjs --write) -->
## 探针索引（单源生成）

清单源 `scripts/lib/verify-plan.mjs`：**38 项原始职责／42 个调度条目**（offline 35、host 3、cli 2、live 2）。下面的默认/独立分类由当前步骤清单与磁盘文件自动核对；本区由独立只读命令 `node scripts/check-probe-index.mjs` 校验（未接入 verify），仅人工执行 `--write` 更新。

### 默认 verify 调度（28 个调度步骤，分布在 27 个探针文件）

- `p0-lost-frame-check.mjs` — lost-frame [offline] 可运行 deps=build
- `i0-empty-config-check.mjs` — empty-config [offline] 可运行 deps=build
- `v011-protocol-contract-check.mjs` — protocol [offline] 可运行 deps=build,version-offline
- `d0-client-render-smoke.mjs` — client-render [offline] 可运行 deps=build,version-offline
- `v023-ui-react-check.mjs` — react-settings [offline] 可运行 deps=build,version-offline
- `v023-settings-integration-check.mjs` — settings-integration [offline] 可运行 deps=build,version-offline
- `v023-catalog-refresh-check.mjs` — catalog-refresh [offline] 可运行 deps=build,version-offline
- `v011-aux-ownership-check.mjs` — aux-ownership [offline] 可运行 deps=build,version-offline
- `v011-store-contract-check.mjs` — store-contract [offline] 可运行 deps=build,version-offline
- `v011-execution-coordinator-check.mjs` — execution-coordinator [offline] 可运行 deps=build,version-offline
- `v012-context-projection-check.mjs` — context-projection [offline] 可运行 deps=build,version-offline
- `v020-agent-route-check.mjs` — agent-route [offline] 可运行 deps=build,version-offline
- `v020-agent-answer-check.mjs` — agent-answer [offline] 可运行 deps=build,version-offline
- `v020-agent-activity-check.mjs` — agent-activity [offline] 可运行 deps=build,version-offline
- `v020-agent-integration-check.mjs` — agent-integration [host] 可运行 deps=version-host
- `v020-agent-ui-check.mjs` — agent-ui [offline] 可运行 deps=build,version-offline
- `v011-display-lifecycle-check.mjs` — display-lifecycle [offline] 可运行 deps=build,version-offline
- `e0-model-policy-check.mjs` — model-policy [cli] BLOCKED（Step 25 must first add hard RPC whitelist + independent temporary CODEX_HOME for e0; not executed in 4b） deps=version-cli
- `f0-turn-input-check.mjs` — turn-input [offline] 可运行 deps=build,version-offline
- `v033-image-dispatch-check.mjs` — image-dispatch [offline] 可运行 deps=build,version-offline
- `9c-resume-binding-check.mjs` — resume-binding [offline] 可运行 deps=build,version-offline
- `9d-binding-persistence-check.mjs` — binding-persistence [offline] 可运行 deps=build,version-offline
- `9e-session-surface-check.mjs` — session-surface [offline] 可运行 deps=build,version-offline
- `9a-thread-filing-check.mjs` — thread-filing [live] BLOCKED（Step 25/29 real thread-filing authorization/isolation not open; live entry remains disabled） deps=version-cli
- `d0-inject-check.mjs` — client-injection [offline] 可运行 deps=build,version-offline
- `h0-rpc-deadline-check.mjs` — rpc-deadline [offline] 可运行 deps=build,version-offline
- `g0-settings-live-check.mjs` — settings-live [live] BLOCKED（Step 25 real lifecycle authorization/isolation not open; live entry remains disabled） deps=version-host,build
- `g0-settings-live-check.mjs` — settings-live-host-arm [host] 可运行 args=--fake-path deps=version-host

### 独立维护探针（非默认 verify；共 91 个）

- `9b-upgrade-compat-check.mjs`
- `i6-apply-persistence-check.mjs`
- `i7-idle-resume-check.mjs`
- `v012-compaction-compare.mjs`
- `v023-settings-client-bridge-check.mjs`
- `v023-settings-controller-check.mjs`
- `v023-settings-controller-events-check.mjs`
- `v023-settings-refresh-check.mjs`
- `v023-settings-refresh-coordinator-check.mjs`
- `v024-9a-filing-entry-check.mjs`
- `v024-9a-isolation-check.mjs`
- `v024-activity-batch-check.mjs`
- `v024-activity-batch-metrics.mjs`
- `v024-activity-read-barrier-check.mjs`
- `v024-activity-read-metrics.mjs`
- `v024-activity-read-realjson-metrics.mjs`
- `v024-activity-read-revoke-check.mjs`
- `v024-adapter-lastframe-check.mjs`
- `v024-appserver-retire-check.mjs`
- `v024-b0-catalog-pages-check.mjs`
- `v024-binding-retention-metrics.mjs`
- `v024-browser-cdp-smoke-check.mjs`
- `v024-cancellation-check.mjs`
- `v024-candidate-evidence-check.mjs`
- `v024-candidate-timeout-gate-check.mjs`
- `v024-candidate-unconfirmed-check.mjs`
- `v024-catalog-apply-lifecycle-check.mjs`
- `v024-catalog-consumer-check.mjs`
- `v024-catalog-pagination-check.mjs`
- `v024-catalog-remote-check.mjs`
- `v024-catalog-remote-wiring-check.mjs`
- `v024-catalog-source-check.mjs`
- `v024-chat-retry-check.mjs`
- `v024-cli-conflict-real-check.mjs`
- `v024-cli-draft-conflict-check.mjs`
- `v024-cli-intent-ordering-check.mjs`
- `v024-cli-path-inherit-check.mjs`
- `v024-client-gateway-remote-check.mjs`
- `v024-consumed-surface-check.mjs`
- `v024-consumed-surface-diff-check.mjs`
- `v024-controller-async-proof-check.mjs`
- `v024-cutover-evidence-check.mjs`
- `v024-delegation-defaults-policy-check.mjs`
- `v024-delegation-defaults-remote-check.mjs`
- `v024-delegation-defaults-wiring-check.mjs`
- `v024-delegation-runtime-evidence-check.mjs`
- `v024-dsh-source-check.mjs`
- `v024-e0-policy-fixtures-check.mjs`
- `v024-fixed-a-dispatch-check.mjs`
- `v024-handshake-validation-check.mjs`
- `v024-host-cancellation-check.mjs`
- `v024-isolation-drain-check.mjs`
- `v024-live-entry-isolation-check.mjs`
- `v024-live-model-selection-check.mjs`
- `v024-live-probe-contract-check.mjs`
- `v024-package-gate-check.mjs`
- `v024-package-host-smoke.mjs`
- `v024-probe-entry-guard-check.mjs`
- `v024-probe-index-check.mjs`
- `v024-protocol-adoption-check.mjs`
- `v024-r2-readonly-prototype.mjs`
- `v024-raw-route-plan-check.mjs`
- `v024-raw-route-runner-check.mjs`
- `v024-reverse-ack-matrix-check.mjs`
- `v024-reverse-request-check.mjs`
- `v024-route-default-override-check.mjs`
- `v024-route-dynamic-root-check.mjs`
- `v024-route-lock-edit-probe.mjs`
- `v024-route-raw-layer-probe.mjs`
- `v024-route-rename-live-check.mjs`
- `v024-route-reserved-agent-mode-check.mjs`
- `v024-runtime-guard-check.mjs`
- `v024-section-guard-check.mjs`
- `v024-settings-catalog-client-check.mjs`
- `v024-threadsection-volatile-check.mjs`
- `v024-turn-late-ack-matrix-check.mjs`
- `v024-upgrade-result-check.mjs`
- `v024-v1-bindings-compat-check.mjs`
- `v024-verify-schedule-check.mjs`
- `v024-work-answer-collector-check.mjs`
- `v030-commands-check.mjs`
- `v030-delegation-check.mjs`
- `v030-unified-check.mjs`
- `v031-speed-check.mjs`
- `v0310-release-update-check.mjs`
- `v0311-find-subagent-check.mjs`
- `v0313-archive-link-check.mjs`
- `v0313-archive-ui-check.mjs`
- `v038-delegation-call-check.mjs`
- `v038-delegation-dispatch-check.mjs`
- `v100-model-scope-check.mjs`

### 历史快照/其他非默认辅助（共 52 个；保留取证用途，不接入默认 verify）

- `00-framing-probe.mjs`
- `10-appserver-turn.mjs`
- `20-prompt-variants.mjs`
- `30-exec-timed.mjs`
- `40-appserver-deep.mjs`
- `50-reasoning-deltas.mjs`
- `60-hold-tool-call.mjs`
- `70-parallel-tools.mjs`
- `80-service-tier.mjs`
- `81-service-tier-echo.mjs`
- `90-hold-long.mjs`
- `90-review-glm-statemachine.mjs`
- `91-review-glm-codemode.mjs`
- `92-review-glm-dynamictools.mjs`
- `92b-review-glm-dynamictools-names.mjs`
- `93-review-glm-resume-tools.mjs`
- `94-review-glm-transport-error.mjs`
- `95-review-glm-parallel.mjs`
- `95-tools-cost.mjs`
- `96-inject-and-sample.mjs`
- `96-review-glm-concurrency.mjs`
- `97-codex-home-isolation.mjs`
- `97-review-glm2-defer-inject.mjs`
- `97-tool-names.mjs`
- `98-review-glm2-chain.mjs`
- `98-shadow-names.mjs`
- `98-thread-archiving.mjs`
- `98b-review-glm2-notice.mjs`
- `98c-review-glm2-notice-parallel.mjs`
- `99-archive-semantics.mjs`
- `99-review-glm2-pragma.mjs`
- `99b-review-glm2-inject-visibility.mjs`
- `99c-review-glm2-inject-shapes.mjs`
- `99d-review-glm2-sample.mjs`
- `a0-review-030-fetch.sh`
- `a1-review-030-diff.sh`
- `a2-review-master-dynamictools.mjs`
- `a3-review-master-longhold.mjs`
- `b0-review-master-zero.mjs`
- `b0-smoke-m0.mjs`
- `b1-review-master-proto.mjs`
- `b2-review-master-proto2.mjs`
- `c0-usage-meter-check.mjs`
- `e0-extract-real-tools.mjs`
- `e0-measure-tool-schema.mjs`
- `e1-pragma-run.mjs`
- `e1-score.mjs`
- `i1-abort-cleanup-check.mjs`
- `i2-policy-matrix-check.mjs`
- `i3-resume-settings-check.mjs`
- `i4-turn-policy-check.mjs`
- `i5-adapter-switch-check.mjs`

### 固定夹具/辅助脚本（共 20 个）

- `handoff-runtime/base.mjs`
- `handoff-runtime/lifecycle.mjs`
- `handoff-runtime/messages.mjs`
- `lib/9a-fake-cli.mjs`
- `lib/9a-filing-live-run.mjs`
- `lib/appserver.mjs`
- `lib/b0-projection.mjs`
- `lib/budget.mjs`
- `lib/compat-fake-cli.mjs`
- `lib/cutover-evidence.mjs`
- `lib/e0-policy-comparator.mjs`
- `lib/g0-fake-path.mjs`
- `lib/handshake-fake-cli.mjs`
- `lib/live-model-selection.mjs`
- `lib/live-probe-contract.mjs`
- `lib/reverse-cross-fake-cli.mjs`
- `lib/reverse-request-fake-cli.mjs`
- `lib/tool-diagnostics.mjs`
- `v020-fake-codex.mjs`
- `v020-fake-parent-llm.mjs`

### 口径核对

- v0.2.0 探针 5 个，其中默认 verify 5 个：`v020-agent-activity-check.mjs`、`v020-agent-answer-check.mjs`、`v020-agent-integration-check.mjs`、`v020-agent-route-check.mjs`、`v020-agent-ui-check.mjs`。
- v0.2.3 探针共 8 个＝默认 3 个 + 独立 5 个。默认：`v023-catalog-refresh-check.mjs`、`v023-settings-integration-check.mjs`、`v023-ui-react-check.mjs`。独立：`v023-settings-client-bridge-check.mjs`、`v023-settings-controller-check.mjs`、`v023-settings-controller-events-check.mjs`、`v023-settings-refresh-check.mjs`、`v023-settings-refresh-coordinator-check.mjs`。
- 依赖口径：纯离线探针只需 Node/npm 与构建产物；`zstd` 用于部分 session/Agent 探针解压日志；`sqlite3` 用于部分真实 CLI/假 SQLite 夹具；host 层需要已安装 DSH 宿主；`--cli` 层的真实 CLI 版本检查需要已安装 Codex CLI，但不需要模型/账号授权；真实模型推理/live 才需要账号额度与显式授权，当前真实 e0/live 保持 BLOCKED/NOT RUN。
<!-- probe-index:end -->
