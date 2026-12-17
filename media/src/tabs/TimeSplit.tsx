import { formatMs } from '../utils'
import { sharePct, type TimingBreakdown } from '../sessionTiming'

type PartKey = 'modelMs' | 'toolMs' | 'betweenMs' | 'unsplitMs' | 'waitMs' | 'idleMs'

// One hue in three strengths for the work itself; the two states where the agent was not working
// are hatched, so they read as a different kind of time and never as "a bit less work".
const PARTS: ReadonlyArray<{ key: PartKey; label: string; note: string; bg: string }> = [
  { key: 'modelMs', label: 'Model', note: 'the model was generating a response', bg: 'var(--accent)' },
  { key: 'toolMs', label: 'Tools', note: 'a tool was running', bg: 'color-mix(in srgb, var(--accent) 60%, transparent)' },
  { key: 'betweenMs', label: 'Between steps', note: 'working time with no model call or tool open: gaps between steps', bg: 'color-mix(in srgb, var(--accent) 28%, transparent)' },
  { key: 'unsplitMs', label: 'Working, steps untimed', note: "the agent's local log records when each step started but not how long it ran, so this time can't be split into model, tools and waiting", bg: 'repeating-linear-gradient(90deg, color-mix(in srgb, var(--accent) 45%, transparent) 0 6px, color-mix(in srgb, var(--accent) 25%, transparent) 6px 12px)' },
  { key: 'waitMs', label: 'Waiting on you', note: 'blocked on a permission prompt', bg: 'repeating-linear-gradient(45deg, var(--accent) 0 2px, transparent 2px 5px)' },
  { key: 'idleMs', label: 'Idle', note: 'gaps over five minutes', bg: 'repeating-linear-gradient(45deg, var(--border) 0 3px, transparent 3px 6px)' },
]

/** One stacked bar of where the time went, a one-line verdict above it, and a legend that carries
 *  the numbers, so the split never rests on color alone. Segments are separated by a 2px gap and
 *  only the parts that took time are drawn. */
export function TimeSplit({ timing }: { timing: TimingBreakdown }) {
  const total = timing.activeMs + timing.waitMs + timing.idleMs
  if (total <= 0) return null
  const shown = PARTS.filter(p => timing[p.key] > 0)
  const top = [...shown].sort((a, b) => timing[b.key] - timing[a.key])[0]
  const aria = shown.map(p => `${p.label} ${formatMs(timing[p.key])} (${sharePct(timing[p.key], total)}%)`).join(', ')
  return (
    <div>
      <div style="font-size:12px;color:var(--fg);margin-bottom:6px">
        {timing.stepsTimed
          ? <>Mostly <strong>{top.label.toLowerCase()}</strong> time, {sharePct(timing[top.key], total)}% of {formatMs(total)}.</>
          : <>Working <strong>{formatMs(timing.activeMs)}</strong> ({sharePct(timing.activeMs, total)}%), idle <strong>{formatMs(timing.idleMs)}</strong> ({sharePct(timing.idleMs, total)}%) of {formatMs(total)}.</>}
      </div>
      {!timing.stepsTimed && (
        <div style="font-size:11px;color:var(--muted);margin-bottom:6px;line-height:1.5">
          Only working vs idle is known: the local log records when each step started, not how long it ran, so model, tool and permission-prompt time can't be measured. OTel ingestion records them.
        </div>
      )}
      <div role="img" aria-label={`Where the time went: ${aria}`} style="display:flex;gap:2px;height:14px;margin-bottom:6px">
        {shown.map(p => (
          <div
            key={p.key}
            title={`${p.label}: ${formatMs(timing[p.key])}, ${p.note}`}
            style={`flex:${timing[p.key]} 1 0;min-width:3px;border-radius:2px;background:${p.bg};border:1px solid ${p.key === 'waitMs' ? 'var(--accent)' : 'var(--border)'};box-sizing:border-box`}
          />
        ))}
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:4px 16px;font-size:11px;color:var(--muted)">
        {shown.map(p => (
          <span key={p.key} title={p.note}>
            <span aria-hidden="true" style={`display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:5px;background:${p.bg};border:1px solid var(--border);box-sizing:border-box`} />
            {p.label}{' '}
            <span style="color:var(--fg);font-weight:600">{formatMs(timing[p.key])}</span>
            {' '}({sharePct(timing[p.key], total)}%)
            {p.key === 'modelMs' && timing.ttftMs > 0 && <span>, {formatMs(timing.ttftMs)} of it before the first token</span>}
          </span>
        ))}
      </div>
    </div>
  )
}
