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
  if (bytes.length < PREAMBLE) return undefined
  const sizePickle = bytes.readUInt32LE(0)
  const headerPickleSize = bytes.readUInt32LE(4)
  const innerPayloadSize = bytes.readUInt32LE(8)
  const declaredStringLength = bytes.readUInt32LE(12)
  let base
  if (sizePickle === 0 && headerPickleSize === 0 && innerPayloadSize === 0) {
    // Legacy simplified fixtures wrote only the JSON length at offset 12 and
    // left the first three uint32 fields zero. All structural fields must be
    // zero; a damaged standard header must not silently downgrade to this path.
    base = PREAMBLE + declaredStringLength
    if (base > bytes.length) return undefined
  } else {
    // Standard Chromium Pickle ASAR layout:
    //   offset 0: payload size of the outer size pickle (4)
    //   offset 4: complete header pickle size H starting at offset 8
    //   offset 8: inner payload size P
    //   offset 12: unpadded JSON byte length L
    // H = 8 + align4(L), P = H - 4 = 4 + align4(L), dataStart = 8 + H.
    if (sizePickle !== 4) return undefined
    const aligned = Math.ceil(declaredStringLength / 4) * 4
    if (!Number.isSafeInteger(aligned)) return undefined
    if (headerPickleSize !== 8 + aligned || innerPayloadSize !== 4 + aligned) return undefined
    base = 8 + headerPickleSize
    if (base !== PREAMBLE + aligned || base > bytes.length) return undefined
  }
  const textEnd = PREAMBLE + declaredStringLength
  if (textEnd > base || textEnd > bytes.length) return undefined
  let tree
  try { tree = JSON.parse(bytes.subarray(PREAMBLE, textEnd).toString('utf8')) } catch { return undefined }
  return { tree, base, bytes }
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
