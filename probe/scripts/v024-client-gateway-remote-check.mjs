#!/usr/bin/env node
// 8R-B real DSH 0.4.0-rc.2 client Remote -> Gateway -> CatalogRemote in-process round trip.
import { Context } from '@deepseek-ai/cordis'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import Gateway from '@deepseek-ai/dsh-api-gateway'
import * as GatewayClient from '@deepseek-ai/dsh-api-gateway/client'
import * as RegistryClient from '@deepseek-ai/dsh-typert-registry/client'
import { CatalogRemote, CATALOG_REMOTE_SERVICE } from '../../lib/catalog-remote.js'

let failed = 0
const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const NS = 'test-codex-client'
const strictCodec = typeSymbol => ({ mode: 'strict', typeSymbol, create: () => null })
const CATALOG_REMOTE = {
  package: NS,
  descriptors: [{
    id: `${NS}#${CATALOG_REMOTE_SERVICE}/read`,
    service: CATALOG_REMOTE_SERVICE,
    namespace: CATALOG_REMOTE_SERVICE,
    method: 'read',
    description: 'Read snapshot',
    invocation: { kind: 'direct' },
    parameters: [],
    cancellation: { parameter: 'signal' },
    result: strictCodec(`${NS}#CatalogRemoteView`),
  }],
}
const snapshot = {
  instanceId: 'inst-e2e', sourceEpoch: 2, snapshotGeneration: 3,
  routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true,
  visibleRows: [{ id: 'a', name: 'A', efforts: ['low'], defaultEffort: 'low' }],
}
let serverReads = 0
const serverCtx = new Context()
await serverCtx.plugin(TypertRegistry)
await serverCtx.plugin(RemoteAccess)
await serverCtx.plugin(Gateway, {})
const serverGateway = serverCtx.get('typertGateway')
const remoteService = new CatalogRemote(serverCtx, () => { serverReads += 1; return snapshot })
const clientCtx = new Context()
const abort = new AbortController()
const peer = { id: 'owner-client', ctx: serverCtx, principal: { kind: 'owner' }, signal: abort.signal, interactions: 'none', dispose: async () => {} }
const connection = {
  interactions: 'none', isLoopback: true,
  generation: { getSnapshot: () => ({ host: { home: '/tmp' } }) },
  rpc: {
    // Presence avoids the WebSocket stream mux; unary calls use rpc.call below.
    open: () => { throw new Error('streams are not expected') },
    async call(path, endpoint, payload, signal) {
      if (path !== '/api') throw new Error(`unexpected path ${path}`)
      const slash = endpoint.indexOf('/')
      const namespace = endpoint.slice(0, slash)
      const method = endpoint.slice(slash + 1)
      try {
        const value = await serverGateway.invoke({ namespace, method, args: payload.args, peer })
        return { ok: true, value }
      } catch (error) {
        return { ok: false, error: { code: error?.code ?? 'gateway/internal', message: error?.message ?? String(error), details: error?.details ?? {} } }
      }
    },
  },
  openWebSocket: () => { throw new Error('websocket not expected') },
  start: () => ({ stop() {} }),
}
clientCtx.provide('connection', connection)
await clientCtx.plugin(RegistryClient)
await clientCtx.plugin(GatewayClient)
const clientRemote = clientCtx.get('remote')
check(clientRemote !== undefined && typeof clientRemote.$mount === 'function', 'real Gateway client remote service mounts on client context')
const disposeMount = await clientRemote.$mount(CATALOG_REMOTE)
let face
try { face = clientCtx.get('remote:codexCliCatalog') } catch { face = undefined }
if (face === undefined) face = clientRemote.codexCliCatalog
check(face !== undefined && typeof face.read === 'function', 'mounted catalog namespace exposes callable read method')
const result = await face.read()
check(result?.ok === true && result.value?.protocolVersion === 1 && result.value.snapshot?.instanceId === 'inst-e2e'
  && result.value.snapshot?.visibleRows?.[0]?.id === 'a' && serverReads === 1,
'real client rpc.call -> Gateway.invoke -> CatalogRemote read returns DTO', JSON.stringify({ result, serverReads }))
await disposeMount()
const before = serverReads
let afterResult; let afterThrow
try { afterResult = await face.read() } catch (error) { afterThrow = error }
check(serverReads === before && (afterThrow !== undefined || afterResult?.ok === false),
  'after $mount dispose the old client face cannot call the host CatalogRemote', JSON.stringify({ before, after: serverReads, afterResult, code: afterThrow?.code }))
await clientCtx.fiber.dispose(); await serverCtx.fiber.dispose()
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
