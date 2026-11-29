/**
 * A repository's plain name, as `session.repo_name` sends it to TraceRoost Cloud: only for a
 * member who agreed to send repository names (`OrgCredentials.repoNamesConsent === 'granted'`, see
 * `payloadPreview.ts`), and only beside a `repo_hash`.
 *
 * The name is the `origin` remote's last path segment without `.git` (`git@github.com:acme/
 * billing-service.git` → `billing-service`), so every clone agrees whatever its folder is called;
 * with no `origin` it is the clone's own folder name, unless that folder is the home folder.
 * Never the owner, the host, the URL or a path: everything before the last `/`, `\` or `:` is dropped. Any character outside the wire
 * schema's `^[A-Za-z0-9._-]{1,100}$` becomes `-`, so the value always validates.
 */

import * as os from 'os'
import * as path from 'path'
import { resolveOriginUrl } from './repoRemote'

const MAX_LENGTH = 100
// A remote never changes mid-session, and every forwarded trace asks; reuse a lookup this long.
const LOOKUP_TTL_MS = 10 * 60_000
const lookups = new Map<string, { at: number; name: Promise<string | undefined> }>()

/** `raw` (a remote URL's or folder's last segment) in the wire form, or undefined when nothing
 *  usable is left (`.`, `..`, empty). */
export function toWireRepoName(raw: string): string | undefined {
  const cleaned = raw
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_LENGTH)
    .replace(/-+$/, '')
  if (!cleaned || /^\.+$/.test(cleaned)) return undefined
  return cleaned
}

/** The last segment of a remote URL (any form git accepts: scp-like, ssh://, https://, a local
 *  path), minus a trailing `.git`, in the wire form. */
export function repoNameFromRemote(url: string): string | undefined {
  const trimmed = url.trim().replace(/[/\\]+$/, '').replace(/\.git$/i, '')
  const last = trimmed.split(/[/\\:]/).pop() ?? ''
  return toWireRepoName(last)
}

/** The folder's own name, except where that names the person rather than a project: a repo
 *  rooted at the home folder (a dotfiles repo with no remote would send the login name) or at
 *  the filesystem root has no folder name to send. */
export function folderName(root: string, home: string = os.homedir()): string | undefined {
  const resolved = path.resolve(root)
  if (resolved === path.resolve(home) || resolved === path.parse(resolved).root) return undefined
  return toWireRepoName(path.basename(resolved))
}

/** The plain name for the repo rooted at `root`: its `origin` remote's name, else its folder's.
 *  Memoized per root for LOOKUP_TTL_MS. */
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
