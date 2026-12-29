/**
 * The page behind a question window (questionWindow.ts): a few lines of text and one button per
 * answer, with no script. The buttons submit a form to a fixed address that never loads: the window
 * cancels that navigation and reads the answer off it.
 *
 * Why not `dialog.showMessageBox`: on macOS a message box with no window, or with one that isn't on
 * screen yet, runs modally and holds up the main thread. While it is open, a Quit, a SIGTERM or a
 * sign-out can't stop the app, flush its collector or release the data directory. A window of the
 * app's own closes with every other window when the app quits.
 */

/** Where the answer buttons submit. `.invalid` never resolves, so nothing can load from it. */
export const ANSWER_ORIGIN = 'https://answer.invalid'

export interface QuestionPage {
  message: string
  detail: string
  /** The answers, left to right; the first is the default button. */
  buttons: readonly string[]
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function questionHtml(page: QuestionPage): string {
  const buttons = page.buttons
    .map((label, i) => `<button type="submit" name="answer" value="${i}"${i === 0 ? ' autofocus class="primary"' : ''}>${escapeHtml(label)}</button>`)
    .join('')
  return [
    '<!doctype html><html><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action ${ANSWER_ORIGIN}">`,
    `<title>${escapeHtml(page.message)}</title>`,
    '<style>',
    ':root{color-scheme:light dark}',
    'body{margin:0;padding:20px 22px;font:13px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif}',
    'h1{font-size:14px;margin:0 0 8px}',
    'p{margin:0 0 18px;opacity:.85}',
    'form{display:flex;flex-direction:row-reverse;gap:8px;justify-content:flex-start}',
    'button{font:inherit;padding:5px 14px;border-radius:6px;border:1px solid rgba(128,128,128,.5);background:transparent;color:inherit}',
    'button.primary{background:#2f6fde;border-color:#2f6fde;color:#fff}',
    '</style></head><body>',
    `<h1>${escapeHtml(page.message)}</h1>`,
    `<p>${escapeHtml(page.detail)}</p>`,
    `<form method="get" action="${ANSWER_ORIGIN}/">${buttons}</form>`,
    '</body></html>',
  ].join('')
}

/** The page as a URL a window can load. */
export function questionUrl(page: QuestionPage): string {
  return `data:text/html;charset=utf-8,${encodeURIComponent(questionHtml(page))}`
}

/** The answer a navigation carries: the button's index, or undefined when the navigation is
 *  anything other than one of this page's buttons. */
export function answerFrom(url: string, buttonCount: number): number | undefined {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return undefined
  }
  if (parsed.origin !== ANSWER_ORIGIN) return undefined
  const raw = parsed.searchParams.get('answer')
  if (raw === null || !/^\d+$/.test(raw)) return undefined
  const index = Number(raw)
  return index < buttonCount ? index : undefined
}
