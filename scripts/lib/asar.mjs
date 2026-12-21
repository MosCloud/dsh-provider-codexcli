/**
 * Read files out of an Electron `app.asar` archive.
 *
 * A packaged desktop app keeps the harness under `app.asar`, which is a container rather
 * than a directory: `existsSync` on a path inside it is false even when the file is there.
 * The version gate needs those package manifests, so it reads them through here instead of
 * reporting the installation as missing.
 *
 * The format is a Chromium pickle: a 16-byte preamble, a JSON header describing the file
 * tree and each entry's offset and size, then the file contents. Only the read path is
 * needed here.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const PREAMBLE = 16

/** The header object of an archive, or `undefined` when the file is not one. */
function headerOf(archive) {
  const bytes = readFileSync(archive)
  if (bytes.length < PREAMBLE + 4) return undefined
  const start = PREAMBLE
  const pickleSize = bytes.readUInt32LE(4)
  const declaredStringLength = bytes.readUInt32LE(12)
  let base
  if (pickleSize === 0) {
    // Legacy simplified fixtures wrote only the JSON length at offset 12.
    base = start + declaredStringLength
  } else {
    // Chromium Pickle: offset 4 is the complete header-pickle size starting at
    // offset 8 (including alignment padding after the JSON string).
    if (pickleSize < 8) return undefined
    base = 8 + pickleSize
  }
  if (base < start || base > bytes.length || declaredStringLength > base - start) return undefined
  let textEnd = base
  while (textEnd > start && bytes[textEnd - 1] <= 0x20) textEnd -= 1
  try {
    return { tree: JSON.parse(bytes.subarray(start, textEnd).toString('utf8')), base, bytes }
  } catch {
    return undefined
  }
}

/** Walk the header tree to the node for `path` (relative, `/`-separated). */
function nodeAt(tree, path) {
  let node = tree
  for (const part of path.split('/')) {
    if (node === undefined || node.files === undefined) return undefined
    node = node.files[part]
  }
  return node
}

/**
 * Read one file from the archive as UTF-8.
 *
 * @param archive - absolute path to the `.asar` file.
 * @param path - path inside it, such as `dsh/node_modules/@deepseek-ai/dsh-llm/package.json`.
 * @returns the file contents, or `undefined` when the archive or the path is absent.
 */
function safeNonNegativeInteger(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? value : undefined
  if (typeof value === 'string' && /^(?:0|[1-9]\d*)$/.test(value)) {
    const parsed = Number(value)
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined
  }
  return undefined
}

export function readAsarFile(archive, path) {
  const header = headerOf(archive)
  if (header === undefined) return undefined
  const node = nodeAt(header.tree, path)
  if (node === undefined) return undefined
  const offset = safeNonNegativeInteger(node.offset)
  const size = safeNonNegativeInteger(node.size)
  if (offset === undefined || size === undefined) return undefined
  const dataLength = header.bytes.length - header.base
  if (dataLength < 0 || offset > dataLength || size > dataLength - offset) return undefined
  const start = header.base + offset
  return header.bytes.subarray(start, start + size).toString('utf8')
}

/**
 * Whether a path inside the archive exists.
 *
 * @param archive - absolute path to the `.asar` file.
 * @param path - path inside it.
 */
export function asarHas(archive, path) {
  const header = headerOf(archive)
  if (header === undefined) return false
  return nodeAt(header.tree, path) !== undefined
}

/**
 * List the immediate children of a directory inside the archive.
 *
 * @param archive - absolute path to the `.asar` file.
 * @param path - directory path inside it, `''` for the root.
 */
export function asarList(archive, path) {
  const header = headerOf(archive)
  if (header === undefined) return []
  const node = path === '' ? header.tree : nodeAt(header.tree, path)
  return node?.files === undefined ? [] : Object.keys(node.files)
}

/** Join a path for use inside the archive. */
export function asarJoin(...parts) {
  return join(...parts).split('\\').join('/').replace(/^\/+/, '')
}
