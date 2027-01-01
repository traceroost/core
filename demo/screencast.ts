/**
 * Records a page as lossless PNG frames through Chromium's own screencast (CDP
 * `Page.startScreencast`), for demo/capture-gif.ts.
 *
 * Why not Playwright's `recordVideo`: it encodes a low-bitrate VP8 .webm at 1x, so the text in a
 * dashboard comes out soft and ringed with compression noise before the GIF encoder ever sees it.
 * That noise also defeats the encoder's two size savers, since no two frames of a "paused" view
 * are pixel-identical (mpdecimate can't drop them) and the changed rectangle of every frame is the
 * whole frame (diff_mode=rectangle can't shrink it). It also needs Playwright's own ffmpeg build.
 * A screencast hands over exactly what Chromium painted, at the page's device pixel ratio, and
 * only when something repainted: a view held for three seconds is one frame with a three-second
 * duration, not thirty near-copies.
 *
 * The frames are written as they arrive and described by an ffmpeg concat list (one `file` and
 * `duration` per frame, from Chromium's own frame timestamps), which `encodeGif` reads.
 */

import * as fs from 'node:fs'
import * as path from 'node:path'

type Page = import('playwright').Page
type CDPSession = import('playwright').CDPSession

export interface Recording {
  /** ffmpeg concat-demuxer list of every frame, with its duration. */
  listPath: string
  frames: number
  seconds: number
  /** How long the last frame is held, in seconds: the GIF's final delay (see encodeGif). */
  lastHold: number
}

export class ScreencastRecorder {
  private cdp: CDPSession | undefined
  private frames: Array<{ file: string; ts: number }> = []
  private writes: Promise<void>[] = []
  private stoppedAt = 0

  constructor(private readonly page: Page, private readonly dir: string) {
    fs.mkdirSync(dir, { recursive: true })
  }

  /** `maxWidth`/`maxHeight` are device pixels; pass the viewport times its deviceScaleFactor so
   *  Chromium doesn't downscale the frames itself. */
  async start(maxWidth: number, maxHeight: number): Promise<void> {
    const cdp = await this.page.context().newCDPSession(this.page)
    this.cdp = cdp
    cdp.on('Page.screencastFrame', ev => {
      const n = this.frames.length
      const file = path.join(this.dir, `f${String(n).padStart(6, '0')}.png`)
      // metadata.timestamp is seconds since epoch, as a float, stamped when the frame was painted.
      this.frames.push({ file, ts: ev.metadata.timestamp ?? Date.now() / 1000 })
      this.writes.push(fs.promises.writeFile(file, Buffer.from(ev.data, 'base64')))
      cdp.send('Page.screencastFrameAck', { sessionId: ev.sessionId }).catch(() => {})
    })
    await cdp.send('Page.startScreencast', { format: 'png', maxWidth, maxHeight, everyNthFrame: 1 })
  }

  /** Stops recording now: the last frame is held until this moment. */
  async stop(): Promise<Recording> {
    this.stoppedAt = Date.now() / 1000
    if (this.cdp) {
      await this.cdp.send('Page.stopScreencast').catch(() => {})
      await this.cdp.detach().catch(() => {})
    }
    await Promise.all(this.writes)
    if (this.frames.length === 0) throw new Error('the screencast produced no frames')

    const lines: string[] = ['ffconcat version 1.0']
    let total = 0
    let lastHold = 0.1
    for (let i = 0; i < this.frames.length; i++) {
      const next = i + 1 < this.frames.length ? this.frames[i + 1].ts : Math.max(this.stoppedAt, this.frames[i].ts + 0.1)
      const d = Math.max(0.001, next - this.frames[i].ts)
      total += d
      lastHold = d
      lines.push(`file '${this.frames[i].file.replace(/'/g, "'\\''")}'`, `duration ${d.toFixed(4)}`)
    }
    // The concat demuxer ignores the last entry's duration unless the file is repeated after it.
    // Even then the encoder drops that hold (the fps filter ends the stream at the last frame's
    // start, and mpdecimate drops the repeat as a duplicate), so encodeGif sets it back as the GIF's
    // final delay from `lastHold`.
    lines.push(`file '${this.frames[this.frames.length - 1].file.replace(/'/g, "'\\''")}'`)
    const listPath = path.join(this.dir, 'frames.ffconcat')
    fs.writeFileSync(listPath, lines.join('\n') + '\n')
    return { listPath, frames: this.frames.length, seconds: total, lastHold }
  }
}
