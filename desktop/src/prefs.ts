/**
 * The shell's own few preferences — answers the user gave to questions the app asked, so it does
 * not ask again. Kept in Electron's `userData` directory (`~/.config/TraceRoost` on Linux) beside
 * Chromium's own state, not in `~/.traceroost`: they are about this app, not the collector's data,
 * and removing the app's settings should not touch trace data or the reverse.
 *
 * Corrupt or unreadable prefs are treated as empty. Losing a remembered answer means the question
 * is asked once more, which is the right failure.
 */

import * as fs from 'fs'
import * as path from 'path'
import { type RememberedCloseChoice } from './closeBehavior'
import { parseSavedWindowState, type SavedWindowState } from './windowBounds'

export interface DesktopPrefs {
  /** Linux with no tray: what closing the window does once the user said "remember". */
  closeWithoutTray?: Exclude<RememberedCloseChoice, undefined>
  /** AppImage: whether the user was asked about a launcher entry, and what they said. */
  appImageLauncher?: 'added' | 'declined'
  /** macOS: the user ticked "Don't ask again" on the offer to move the app to Applications. */
  moveToApplications?: 'declined'
  /** The one-time "Keep collecting after a restart?" question (loginOffer.ts), and the answer. */
  launchAtLoginOffer?: 'enabled' | 'declined'
  /** The dashboard window's last size and position, so it reopens where the user left it. */
  window?: SavedWindowState
}

export const PREFS_FILE_NAME = 'desktop-prefs.json'

export function parsePrefs(text: string | undefined): DesktopPrefs {
  if (text === undefined) return {}
  try {
    const raw = JSON.parse(text) as Record<string, unknown>
    const prefs: DesktopPrefs = {}
    if (raw.closeWithoutTray === 'quit' || raw.closeWithoutTray === 'minimize') prefs.closeWithoutTray = raw.closeWithoutTray
    if (raw.appImageLauncher === 'added' || raw.appImageLauncher === 'declined') prefs.appImageLauncher = raw.appImageLauncher
    if (raw.moveToApplications === 'declined') prefs.moveToApplications = raw.moveToApplications
    if (raw.launchAtLoginOffer === 'enabled' || raw.launchAtLoginOffer === 'declined') prefs.launchAtLoginOffer = raw.launchAtLoginOffer
    const window = parseSavedWindowState(raw.window)
    if (window) prefs.window = window
    return prefs
  } catch {
    return {}
  }
}

export class PrefsStore {
  readonly filePath: string

  constructor(userDataDir: string) {
    this.filePath = path.join(userDataDir, PREFS_FILE_NAME)
  }

  read(): DesktopPrefs {
    try { return parsePrefs(fs.readFileSync(this.filePath, 'utf-8')) } catch { return {} }
  }

  update(patch: Partial<DesktopPrefs>): void {
    const next = { ...this.read(), ...patch }
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
      const tmp = `${this.filePath}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 })
      fs.renameSync(tmp, this.filePath)
    } catch {
      // Not remembered; the question comes back next time.
    }
  }
}
