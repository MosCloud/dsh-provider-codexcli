// Controlled ESM resolver helper. Resolves one fixed specifier from the real entry
// location without importing or executing the target module. Output is a single
// JSON line; non-zero exit or malformed output is treated as unprovable by callers.
const [specifier, parentURL] = process.argv.slice(2)
function fail(code) {
  process.stdout.write(`${JSON.stringify({ ok: false, code })}\n`)
  process.exit(1)
}
if (typeof specifier !== 'string' || specifier.length === 0 || typeof parentURL !== 'string' || !parentURL.startsWith('file:')) fail('ERR_INVALID_ARGUMENT')
let resolved
try {
  resolved = import.meta.resolve(specifier, parentURL)
} catch (error) {
  fail(typeof error?.code === 'string' ? error.code : 'ERR_RESOLVE_FAILED')
}
if (typeof resolved !== 'string' || !resolved.startsWith('file:')) fail('ERR_NOT_FILE_URL')
process.stdout.write(`${JSON.stringify({ ok: true, url: resolved })}\n`)
