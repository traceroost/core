/**
 * Undo for the Advisor's Apply. Apply appends a block to an instruction file; Remove has always
 * been able to take that block back out (instructionFiles.ts removeSuggestion). Undo goes further
 * for a while after Apply: it puts the file back exactly as it was, byte for byte, and deletes it
 * if Apply created it. That holds only while the file is still exactly what Apply left. Once
 * anything else has changed it (the person, the agent, a second Apply), undo falls back to
 * removing just the block, as Remove does.
 *
 * Snapshots live in memory for UNDO_WINDOW_MS (this process only: the extension host or the
 * standalone server). Nothing is written to disk but the restore itself.
 */
import * as fs from 'fs'
import { mayTouchProject } from './projectAccess'

export const UNDO_WINDOW_MS = 30 * 60_000
/** Instruction files are small; a file larger than this isn't kept for an exact restore. */
const MAX_SNAPSHOT_BYTES = 1024 * 1024

interface Snapshot { filePath: string; before: string | null; after: string; until: number }

const snapshots = new Map<string, Snapshot>()
const keyOf = (workspace: string, id: string) => `${workspace}\u0000${id}`

function readOrNull(filePath: string): string | null {
  try { return fs.readFileSync(filePath, 'utf8') } catch { return null }
}

/** The file as it is just before Apply, or null if it isn't there (or is too big to keep). */
export function contentBeforeApply(filePath: string): string | null | undefined {
  try {
    if (fs.statSync(filePath).size > MAX_SNAPSHOT_BYTES) return undefined
  } catch {
    return null
  }
  return readOrNull(filePath) ?? undefined
}

/** Call right after Apply wrote the file. `before` undefined means no exact restore is possible. */
export function recordApply(workspace: string, id: string, filePath: string, before: string | null | undefined, nowMs = Date.now()): number | null {
  for (const [k, s] of snapshots) if (s.until <= nowMs) snapshots.delete(k)
  const after = readOrNull(filePath)
  if (before === undefined || after === null) { snapshots.delete(keyOf(workspace, id)); return null }
  const until = nowMs + UNDO_WINDOW_MS
  snapshots.set(keyOf(workspace, id), { filePath, before, after, until })
  return until
}

/** When an exact undo stops being offered, or null if none is held. */
export function undoUntil(workspace: string, id: string, nowMs = Date.now()): number | null {
  const s = snapshots.get(keyOf(workspace, id))
  return s && s.until > nowMs ? s.until : null
}

/**
 * Put the file back as it was before Apply. 'restored' when done; 'changed' when the file has
 * changed since Apply (nothing written); 'none' when no snapshot is held or it ran out. The
 * snapshot is used up either way. Throws ProjectAccessSkipped as the other instruction writes do.
 */
export function undoApply(workspace: string, id: string, nowMs = Date.now()): 'restored' | 'changed' | 'none' {
  const key = keyOf(workspace, id)
  const s = snapshots.get(key)
  snapshots.delete(key)
  if (!s || s.until <= nowMs) return 'none'
  if (readOrNull(s.filePath) !== s.after) return 'changed'
  if (!mayTouchProject(s.filePath)) return 'none'
  if (s.before === null) fs.unlinkSync(s.filePath)
  else fs.writeFileSync(s.filePath, s.before, 'utf8')
  return 'restored'
}

/** Tests only. */
export function clearUndoSnapshots(): void { snapshots.clear() }
