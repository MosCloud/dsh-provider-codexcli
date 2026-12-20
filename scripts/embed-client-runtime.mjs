#!/usr/bin/env node
// Deterministically embed the pure settings TypeScript modules into the classic
// client.js factory. Node ESM lib/*.js remains the tested source artifact; the
// embedded closure uses only module-local CommonJS and no browser imports.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outFile = join(root, 'client.js')
const START = '    /* @generated v023-settings-runtime:start */'
const END = '    /* @generated v023-settings-runtime:end */'
const sources = [
  'src/settings-refresh.ts',
  'src/settings-controller.ts',
  'src/settings-refresh-coordinator.ts',
  'src/settings-client-bridge.ts',
  'src/settings-catalog-client.ts',
]
export function embeddedRuntime() {
const modules = []
for (const file of sources) {
  const result = ts.transpileModule(readFileSync(join(root, file), 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2023,
      esModuleInterop: true, strict: true, removeComments: true,
    },
  })
  if (result.diagnostics?.length) throw new Error(`transpile diagnostics for ${file}`)
  const key = './' + file.slice('src/'.length).replace(/\.ts$/, '.js')
  modules.push(`${JSON.stringify(key)}: function(module, exports, require) {\n${result.outputText}\n}`)
}
return [
  START,
  '    const SETTINGS_RUNTIME = (() => {',
  '      const factories = {',
  modules.join(',\n'),
  '      }',
  '      const cache = Object.create(null)',
  '      const load = rawId => {',
  '        const id = rawId.endsWith(".ts") ? rawId.slice(0, -3) + ".js" : rawId',
  '        if (cache[id] !== undefined) return cache[id].exports',
  '        const factory = factories[id]',
  '        if (factory === undefined) throw new Error(`generated runtime: missing module ${id}`)',
  '        const module = { exports: {} }; cache[id] = module; factory(module, module.exports, load)',
  '        return module.exports',
  '      }',
  '      return { refresh: load("./settings-refresh.js"), controller: load("./settings-controller.js"), coordinator: load("./settings-refresh-coordinator.js"), bridge: load("./settings-client-bridge.js"), catalogClient: load("./settings-catalog-client.js") }',
  '    })()',
  END,
].join('\n')
}

export function embedRuntime(original) {
  const generated = embeddedRuntime()
  const pattern = /^    \/\* @generated v023-settings-runtime:start \*\/[\s\S]*?^    \/\* @generated v023-settings-runtime:end \*\/$/m
  if (pattern.test(original)) return original.replace(pattern, generated)
  const anchor = "    const React = require('react')\n"
  if (!original.includes(anchor)) throw new Error('client.js React anchor not found')
  return original.replace(anchor, anchor + '\n' + generated + '\n')
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeFileSync(outFile, embedRuntime(readFileSync(outFile, 'utf8')))
}
