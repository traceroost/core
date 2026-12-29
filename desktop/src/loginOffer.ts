/**
 * The one-time "Keep collecting after a restart?" question.
 *
 * Agents send each trace once and do not retry, so anything sent while TraceRoost is closed is
 * gone. Launch at Login is what keeps the collector there after a reboot, and it starts off: until
 * now the only way to turn it on was the tray or menu bar menu, which new users rarely open. So the
 * app asks once, after its own collector is running, and remembers the answer either way. The
 * menu's checkbox stays the place to change it later.
 *
 * The dashboard window has no preload (window.ts), so the question is a native dialog from the
 * shell, not a prompt inside the dashboard: a small window of the app's own (questionWindow.ts),
 * never a native message box, which on macOS can hold up a quit while it is open.
 */

export interface LoginOfferInput {
  /** The answer on record from an earlier run, if any. */
  answered: 'enabled' | 'declined' | undefined
  /** Launch at Login is already on (the menu's checkbox). */
  launchAtLoginOn: boolean
  /** This run was started by the login launch itself. */
  launchedAtLogin: boolean
  /** A packaged build: never ask in development. */
  isPackaged: boolean
  /** Only when this app runs the collector. Attached to the background service, that service
   *  already starts at login; attached to a terminal collector, the app at login would not help. */
  ownsRunningCollector: boolean
  /** macOS: running from the disk image or App Translocation. A login item would point at a path
   *  that is gone after the next restart, so wait until the app has been moved. */
  runningFromDiskImage: boolean
}

export function shouldOfferLaunchAtLogin(input: LoginOfferInput): boolean {
  if (input.answered !== undefined) return false
  if (input.launchAtLoginOn || input.launchedAtLogin) return false
  if (!input.isPackaged || input.runningFromDiskImage) return false
  return input.ownsRunningCollector
}

export const LOGIN_OFFER = {
  message: 'Keep collecting after a restart?',
  detail:
    'Coding agents send each trace once. While TraceRoost is closed, nothing records them, so a ' +
    'restart leaves a gap in your history. Turn on Launch at Login and TraceRoost opens in the ' +
    'background when you sign in. You can change this later from the TraceRoost menu.',
  buttons: ['Turn On', 'Not Now'],
} as const
