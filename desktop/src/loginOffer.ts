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
 * shell, like the AppImage launcher offer, not a prompt inside the dashboard. It is attached to the
 * dashboard window (a sheet on macOS) and asked only while that window is on screen: a dialog with
 * no window is app-modal on macOS and holds up the main thread, so a Quit, a SIGTERM or a sign-out
 * that arrived while it was open could not flush the collector or release the data directory.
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
  /** The dashboard window is open and visible, so the question can be attached to it. With no
   *  window on screen (closed to the tray or menu bar), it waits for a later launch. */
  windowShown: boolean
}

export function shouldOfferLaunchAtLogin(input: LoginOfferInput): boolean {
  if (input.answered !== undefined) return false
  if (input.launchAtLoginOn || input.launchedAtLogin) return false
  if (!input.isPackaged || input.runningFromDiskImage) return false
  if (!input.windowShown) return false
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
