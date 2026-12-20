/** Run a required external tool and turn a missing executable into a clear install/PATH diagnostic. */
import { execFileSync } from 'node:child_process'

export function requireTool(command, args, options) {
  try {
    return execFileSync(command, args, options)
  } catch (error) {
    if (error?.code === 'ENOENT') {
      const installHint = command === 'zstd'
        ? 'install zstd (for example `brew install zstd` or your OS package) and ensure `zstd` is on PATH'
        : `install "${command}" or add the directory that provides it to PATH`
      throw new Error(`missing required tool "${command}": ${installHint}`)
    }
    throw error
  }
}
