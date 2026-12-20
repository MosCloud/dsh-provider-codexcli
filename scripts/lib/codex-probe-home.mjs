/**
 * Isolated CODEX_HOME for live upgrade probes.
 *
 * The probe never writes the reader's real thread store. If the source home has
 * an auth.json it is copied into the temporary home with mode 0600; the copy is
 * removed at cleanup and is never printed or attached to evidence.
 */
import { chmodSync, copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

export function createIsolatedCodexHome(prefix = 'codex-cli-probe-', explicitSourceHome) {
  const sourceHome = explicitSourceHome ?? (process.env.CODEX_HOME?.trim() || join(homedir(), '.codex'))
  const home = mkdtempSync(join(tmpdir(), prefix))
  const authSource = join(sourceHome, 'auth.json')
  let authCopied = false
  if (existsSync(authSource)) {
    const authTarget = join(home, 'auth.json')
    copyFileSync(authSource, authTarget)
    chmodSync(authTarget, 0o600)
    authCopied = true
  }
  return {
    home,
    authCopied,
    cleanup() {
      rmSync(home, { recursive: true, force: true })
    },
  }
}
