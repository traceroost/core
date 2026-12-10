/**
 * A repository's name, as `session.repo_name` sends it to TraceRoost Cloud and as the dashboard
 * labels it: only for a member who agreed to send repository names
 * (`OrgCredentials.repoNamesConsent === 'granted'`, see `payloadPreview.ts`), and only beside a
 * `repo_hash`.
 *
 * The name is `owner/repo`: the `origin` remote's last two path segments without `.git`
 * (`git@github.com:acme/billing-service.git` → `acme/billing-service`), so every clone agrees
 * whatever its folder is called, and two orgs' `docs` repos read apart. The host, the scheme, a
 * login and a port are never part of it, and nor is anything above the owner (a GitLab subgroup's
 * parent: `gitlab.com/acme/platform/api` → `platform/api`). Azure DevOps's `_git` segment is
 * skipped (`dev.azure.com/acme/web/_git/api` → `web/api`). A remote with only one path segment
 * gives just the name.
 *
 * With no `origin` (or a remote that is a path on disk), it is `parent-folder/folder`, the same
 * shape. The parent is left out where it would name the person rather than a project: the home
 * folder, the filesystem or drive root, or a folder named for the login; and a repo rooted at the
 * home folder or the filesystem root has no name at all.
 *
 * Any character outside `[A-Za-z0-9._-]` becomes `-` in each part, and the whole name is at most
 * 100 characters (the owner is dropped if both don't fit), so the value always matches the wire
 * schema's `^[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)?$`, `maxLength` 100. A cloud that predates the
 * owner part is sent the bare name (`bareRepoName`, `sender.ts`'s `wirePayload`).
 */

import * as os from 'os'
import * as path from 'path'
import { resolveOriginUrl } from './repoRemote'

const MAX_LENGTH = 100
// A remote never changes mid-session, and every forwarded trace asks; reuse a lookup this long.
const LOOKUP_TTL_MS = 10 * 60_000
const lookups = new Map<string, { at: number; name: Promise<string | undefined> }>()

/** One part of a name (a remote path segment or a folder's name) in the wire form, or undefined
 *  when nothing usable is left (`.`, `..`, empty). */
export function toWireRepoName(raw: string): string | undefined {
  const cleaned = raw
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_LENGTH)
    .replace(/-+$/, '')
  if (!cleaned || /^\.+$/.test(cleaned)) return undefined
  return cleaned
}

/** `owner/name` when both are usable and fit in MAX_LENGTH, else the name alone. */
function withOwner(owner: string | undefined, name: string): string {
  const o = owner === undefined ? undefined : toWireRepoName(owner)
  return o && o.length + 1 + name.length <= MAX_LENGTH ? `${o}/${name}` : name
}

/** The repo part of an `owner/repo` name: what a cloud without the owner form is sent. */
export function bareRepoName(name: string): string {
  return name.slice(name.lastIndexOf('/') + 1)
}

function isWindowsDrive(segment: string): boolean {
  return /^[A-Za-z]:$/.test(segment)
}

function loginName(): string | undefined {
  try { return os.userInfo().username || undefined } catch { return undefined }
}

/** The path flavour to read `p` with: Windows's for a drive or backslash path (a Windows remote
 *  read on any machine), else this machine's. */
function pathFor(p: string): path.PlatformPath {
  return /^[A-Za-z]:[\\/]|\\/.test(p) ? path.win32 : path
}

/** Whether `parentPath`, the folder holding a repo, names the person rather than a project. */
function parentIsPersonal(parentPath: string, home: string, P: path.PlatformPath): boolean {
  const resolved = P.resolve(parentPath)
  if (resolved === P.resolve(home) || resolved === P.parse(resolved).root) return true
  const base = P.basename(resolved)
  if (isWindowsDrive(base)) return true
  const login = loginName()
  return login !== undefined && base.toLowerCase() === login.toLowerCase()
}

/** The path part of a remote URL in any form git accepts, or the URL itself when it is a path on
 *  disk; `local` says which. `[user@]host[:port]` and the scheme are dropped here, so the host can
 *  never reach the name. */
function remotePath(url: string): { path: string; local: boolean } {
  const scheme = url.match(/^([a-z][a-z0-9+.-]*):\/\//i)
  if (scheme) {
    const rest = url.slice(scheme[0].length)
    if (scheme[1].toLowerCase() === 'file') return { path: rest, local: true }
    const slash = rest.search(/[/\\]/)
    return { path: slash === -1 ? '' : rest.slice(slash + 1), local: false }
  }
  // scp-like `[user@]host:path`: a colon before any slash, and not a Windows drive (`C:\repo`).
  const scp = url.match(/^(?:[^@/\\:]+@)?([^/\\:]+):(.*)$/)
  if (scp && !(scp[1].length === 1 && /[A-Za-z]/.test(scp[1]))) return { path: scp[2], local: false }
  return { path: url, local: true }
}

/** `owner/repo` from a remote URL (any form git accepts: scp-like, ssh://, https://, git://, a
 *  path on disk or file://), minus a trailing `.git`, in the wire form. */
export function repoNameFromRemote(url: string, home: string = os.homedir()): string | undefined {
  const trimmed = url.trim().replace(/[/\\]+$/, '').replace(/\.git$/i, '').replace(/[/\\]+$/, '')
  const { path: p, local } = remotePath(trimmed)
  if (local) return folderName(p, home)
  const segments = p.split(/[/\\]/).filter((s) => s !== '' && s !== '_git')
  const raw = segments.pop()
  const name = raw === undefined ? undefined : toWireRepoName(raw)
  if (!name) return undefined
  return withOwner(segments.pop(), name)
}

/** `parent/folder` for a clone (or a path-on-disk remote) at `root`. Only the folder's own name
 *  when the parent would name the person (home, root, drive, login); nothing at all for a repo
 *  rooted at the home folder or the filesystem root (a dotfiles repo with no remote would send the
 *  login name). */
export function folderName(root: string, home: string = os.homedir()): string | undefined {
  const P = pathFor(root)
  const resolved = P.resolve(root)
  if (resolved === P.resolve(home) || resolved === P.parse(resolved).root) return undefined
  const name = toWireRepoName(P.basename(resolved))
  if (!name) return undefined
  const parent = P.dirname(resolved)
  return parentIsPersonal(parent, home, P) ? name : withOwner(P.basename(parent), name)
}

/** The name for the repo rooted at `root`: its `origin` remote's `owner/repo`, else its
 *  folder's `parent/folder`. Memoized per root for LOOKUP_TTL_MS. */
export function resolveRepoName(root: string): Promise<string | undefined> {
  const hit = lookups.get(root)
  if (hit && Date.now() - hit.at < LOOKUP_TTL_MS) return hit.name
  const name = (async () => {
    const remote = await resolveOriginUrl(root)
    return (remote ? repoNameFromRemote(remote) : undefined) ?? folderName(root)
  })()
  lookups.set(root, { at: Date.now(), name })
  return name
}
