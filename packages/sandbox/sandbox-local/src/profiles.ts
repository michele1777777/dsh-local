/**
 * Internal platform-profile builders for the local sandbox provider.
 *
 * @module @deepseek-ai/dsh-sandbox-local/profiles
 */

import { existsSync } from 'node:fs'
import { grantArgs as landlockGrantArgs } from '@deepseek-ai/node-addon-system/landlock-run'
import { workspaceWritableRoots, writableRoots } from '@deepseek-ai/dsh-sandbox'
import type { SandboxPolicy } from '@deepseek-ai/dsh-sandbox'

/**
 * Host paths the operator keeps reachable from confined commands, validated by the provider config.
 * `devices` are device files or directories under `/dev` opened for reading and writing (GPU access);
 * `tmpBinds` are paths under `/tmp` that bwrap's private `/tmp` would otherwise hide (the X11 socket directory).
 */
export interface HostAccess {
  readonly devices: readonly string[]
  readonly tmpBinds: readonly string[]
}

/** No host paths beyond the policy's own grants. */
export const NO_HOST_ACCESS: HostAccess = { devices: [], tmpBinds: [] }

/**
 * Build the bwrap profile arguments for one file-effect policy. Each configured device is bound read-write into the
 * fresh `/dev`, and under `workspace-write` each configured `/tmp` path is bound read-only into the private `/tmp`;
 * bwrap skips the ones missing on the host.
 * @param policy - file-effect policy to express as bwrap mounts.
 * @param access - host devices and `/tmp` paths to keep reachable.
 * @returns profile arguments before the trailing separator and command argv.
 */
export function bwrapProfileArgs(policy: SandboxPolicy, access: HostAccess = NO_HOST_ACCESS): string[] {
  const args = ['--ro-bind', '/', '/', '--dev', '/dev']
  for (const device of access.devices) args.push('--dev-bind-try', device, device)
  args.push('--unshare-pid', '--proc', '/proc', '--die-with-parent')
  if (policy.mode === 'workspace-write') {
    args.push('--tmpfs', '/tmp')
    for (const path of access.tmpBinds) args.push('--ro-bind-try', path, path)
    for (const root of workspaceWritableRoots(policy)) args.push('--bind', root, root)
  }
  return args
}

/**
 * Build the Landlock launcher grants for one file-effect policy. Configured devices present on the host are granted
 * read-write; `/tmp` paths need no grant because Landlock confines the host `/tmp` in place.
 * @param policy - file-effect policy to express as Landlock allow-list grants.
 * @param access - host devices to keep reachable.
 * @returns launcher grant arguments before the trailing separator and command argv.
 */
export function landlockProfileArgs(policy: SandboxPolicy, access: HostAccess = NO_HOST_ACCESS): string[] {
  const readWrite = ['/dev/null', ...access.devices.filter(device => existsSync(device))]
  if (policy.mode === 'workspace-write') {
    readWrite.push('/tmp', ...workspaceWritableRoots(policy))
  }
  return landlockGrantArgs({ readOnly: ['/'], readWrite })
}

/** Quote one path as an SBPL string literal. */
function sbplString(path: string): string {
  return `"${path.replaceAll('\\', String.raw`\\`).replaceAll('"', String.raw`\"`)}"`
}

/**
 * Build the sandbox-exec arguments and SBPL profile for one policy. The
 * workspace-owned writable roots (workspace plus explicit extra directories)
 * come from the shared {@link writableRoots} helper (canonical, deduplicated)
 * so the Seatbelt grant and the in-process fs fence
 * (`@deepseek-ai/dsh-fs-sandbox`) can never drift apart; the helper adds the
 * documented Seatbelt temp areas.
 * @param policy - file-effect policy to express as an SBPL profile.
 * @returns sandbox-exec arguments before the trailing separator and command argv.
 */
export function seatbeltProfileArgs(policy: SandboxPolicy): string[] {
  const forms = ['(version 1)', '(allow default)', '(deny file-write*)', `(allow file-write* (literal ${sbplString('/dev/null')}))`]
  const roots = writableRoots(policy)
  if (roots.length > 0) {
    forms.push(`(allow file-write* ${roots.map(root => `(subpath ${sbplString(root)})`).join(' ')})`)
  }
  return ['-p', forms.join(' ')]
}
