/**
 * Asks a question in a small window of the app's own, in place of a native message box. See
 * questionPage.ts for why. The window is as locked down as the dashboard's (window.ts): sandboxed,
 * no Node, no preload, and its page runs no script. Its only way out is the answer buttons, whose
 * navigation is cancelled and read here.
 */

import { BrowserWindow } from 'electron'
import { answerFrom, questionUrl, type QuestionPage } from './questionPage'

export interface AskOptions extends QuestionPage {
  log: (line: string) => void
}

/** Resolves with the index of the button pressed, or undefined if the window was closed without
 *  an answer (its close button, or the app quitting). */
export function askInWindow(opts: AskOptions): Promise<number | undefined> {
  return new Promise(resolve => {
    const win = new BrowserWindow({
      width: 460,
      height: 210,
      useContentSize: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      show: false,
      title: 'TraceRoost',
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        webviewTag: false,
        javascript: false,
        spellcheck: false,
        experimentalFeatures: false,
      },
    })
    win.setMenuBarVisibility(false)
    let answer: number | undefined
    const contents = win.webContents
    contents.on('will-navigate', (event, url) => {
      event.preventDefault()
      const picked = answerFrom(url, opts.buttons.length)
      if (picked === undefined) {
        opts.log('[desktop] blocked navigation from a question window')
        return
      }
      answer = picked
      win.close()
    })
    contents.on('will-redirect', event => event.preventDefault())
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-attach-webview', event => event.preventDefault())
    win.once('ready-to-show', () => win.show())
    win.on('closed', () => resolve(answer))
    void win.loadURL(questionUrl(opts))
  })
}
