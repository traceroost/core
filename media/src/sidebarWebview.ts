import { resolveAgentColor } from './agentColors'

// Sidebar live session monitor
// Works in both VS Code webview and standalone (SSE events are normalised to
// window.message in standalone/server.ts, so the same listener handles both).
// acquireVsCodeApi is guarded so the module loads without it.

declare const acquireVsCodeApi: () => { postMessage(msg: unknown): void }

interface CurrentSession {
  source: string
  model: string
  userRequest: string
  totalLlmCalls: number
  totalToolCalls: number
  errors: number
  cacheHitRate: number
  durationMs: number
  startTime: string
  turnInputTokens: number[]
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreateTokens: number
  costUsd: number
}

interface BurnRate {
  tokensPerMinute: number
  costPerHour: number
}

/** Mirrors src/planUsage/consumption.ts's MeterWindow / PlanMeter and planUsageService.ts's
 *  LivePlanLimit — the sidebar bundle can't import host code. */
interface PlanMeterWindow {
  windowKind: 'five_hour' | 'weekly' | 'weekly_opus' | 'weekly_sonnet'
  usedPct: number
  resetsAt?: number
  observedAt: number
  resetSinceReading: boolean
}
interface PlanMeter {
  provider: 'claude' | 'codex'
  planType?: string
  observedAt: number
  approximate: boolean
  windows: PlanMeterWindow[]
}
interface LivePlanLimit {
  provider: 'claude' | 'codex'
  planType?: string
  approximate: boolean
  observedAt: number
  windows: PlanMeterWindow[]
  thisTrace?: { fiveHourPct?: number; weeklyPct?: number }
  pace?: { minutesToLimit?: number; pctAtReset?: number }
  blocked?: { windowKind: PlanMeterWindow['windowKind']; resetsAt?: number }
  severity: 'normal' | 'warn' | 'blocked'
}

interface SidebarInit {
  planLimit?: LivePlanLimit | null
  planMeters?: PlanMeter[]
  lastActivityMs: number
  agentSources: string[]
  sessionCount: number
  isActive: boolean
  currentSession: CurrentSession | null
  burnRate: BurnRate | null
  avgInputTokens: number
  avgOutputTokens: number
}

declare const __SIDEBAR_INIT__: SidebarInit

// ── Helpers ───────────────────────────────────────────────────────────────────

function fmt(n: number): string {
  return new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n)
}

function fmtDur(ms: number): string {
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`
  const m = Math.floor(ms / 60_000)
  const s = Math.round((ms % 60_000) / 1000)
  return s > 0 ? `${m}m ${s}s` : `${m}m`
}

function fmtAgo(ms: number): string {
  if (!ms) return 'No activity yet'
  const secs = Math.floor((Date.now() - ms) / 1000)
  if (secs < 60) return `${secs}s ago`
  const mins = Math.floor(secs / 60)
  if (mins < 60) return `${mins}m ago`
  return `${Math.floor(mins / 60)}h ago`
}

// Same colour as the dashboard (agentColors.ts) — the sidebar has no base.css, so this resolves
// straight from the theme's --vscode-charts-* value.
function agentColor(source: string): string {
  return resolveAgentColor(source)
}

function agentLabel(source: string): string {
  if (source === 'claude_code') return 'Claude'
  if (source === 'codex') return 'Codex'
  if (source === 'opencode') return 'OpenCode'
  if (source === 'cursor') return 'Cursor'
  if (source === 'antigravity') return 'Antigravity'
  if (source === 'gemini') return 'Gemini CLI'
  if (source === 'cline') return 'Cline'
  return 'Copilot'
}

// ── Sparkline canvas ──────────────────────────────────────────────────────────

function drawSparkline(canvas: HTMLCanvasElement, tokens: number[], color: string, isActive: boolean) {
  const dpr = window.devicePixelRatio || 1
  const rect = canvas.getBoundingClientRect()
  if (rect.width === 0 || rect.height === 0) return
  canvas.width = rect.width * dpr
  canvas.height = rect.height * dpr
  const ctx = canvas.getContext('2d')!
  ctx.scale(dpr, dpr)
  const w = rect.width, h = rect.height
  ctx.clearRect(0, 0, w, h)

  const cs = getComputedStyle(document.body)
  const mutedColor = cs.getPropertyValue('--vscode-descriptionForeground').trim() || '#888'
  const fontStr = '11px ' + (cs.getPropertyValue('--vscode-font-family').trim() || 'sans-serif')

  if (tokens.length < 2) {
    if (tokens.length === 1) {
      ctx.fillStyle = color
      ctx.beginPath()
      ctx.arc(w / 2, h / 2, 3, 0, Math.PI * 2)
      ctx.fill()
    }
    return
  }

  // Padding leaves room for y-axis labels (left) and x-axis labels (bottom)
  const pad = { top: 10, right: 6, bottom: 14, left: 34 }
  const cw = w - pad.left - pad.right
  const ch = h - pad.top - pad.bottom

  // Fit y-axis tightly to the data range so small changes show as movement
  const rawMin = Math.min(...tokens), rawMax = Math.max(...tokens)
  const spread = rawMax - rawMin || rawMax * 0.1 || 1
  const yMin = Math.max(0, rawMin - spread * 0.15)
  const yMax = rawMax + spread * 0.15

  const xPos = (i: number) => pad.left + (i / (tokens.length - 1)) * cw
  const yPos = (v: number) => pad.top + ch - ((v - yMin) / (yMax - yMin)) * ch

  // Y-axis labels: max at top, min at bottom
  ctx.fillStyle = mutedColor
  ctx.font = fontStr
  ctx.textAlign = 'right'
  ctx.textBaseline = 'top'
  ctx.fillText(fmt(yMax), pad.left - 3, pad.top)
  ctx.textBaseline = 'bottom'
  ctx.fillText(fmt(yMin), pad.left - 3, pad.top + ch)

  // X-axis labels: T1 at left, T{n} at right
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  ctx.fillText('T1', pad.left, pad.top + ch + 3)
  ctx.textAlign = 'right'
  ctx.fillText('T' + tokens.length, pad.left + cw, pad.top + ch + 3)

  // Filled area (bottom is the yMin gridline, not the absolute canvas bottom)
  const chartBottom = yPos(yMin)
  ctx.beginPath()
  ctx.moveTo(xPos(0), chartBottom)
  tokens.forEach((v, i) => ctx.lineTo(xPos(i), yPos(v)))
  ctx.lineTo(xPos(tokens.length - 1), chartBottom)
  ctx.closePath()
  const hex = color.startsWith('#') ? color : '#90a4ae'
  const r = parseInt(hex.slice(1, 3), 16)
  const g = parseInt(hex.slice(3, 5), 16)
  const b = parseInt(hex.slice(5, 7), 16)
  ctx.fillStyle = `rgba(${r},${g},${b},0.15)`
  ctx.fill()

  // Line
  ctx.beginPath()
  tokens.forEach((v, i) => { i === 0 ? ctx.moveTo(xPos(i), yPos(v)) : ctx.lineTo(xPos(i), yPos(v)) })
  ctx.strokeStyle = color
  ctx.lineWidth = 1.5
  ctx.stroke()

  // Last point dot
  const lx = xPos(tokens.length - 1), ly = yPos(tokens[tokens.length - 1])
  ctx.beginPath()
  ctx.arc(lx, ly, isActive ? 4 : 3, 0, Math.PI * 2)
  ctx.fillStyle = color
  ctx.fill()
}

// ── State ─────────────────────────────────────────────────────────────────────

const state = {
  isActive: __SIDEBAR_INIT__.isActive,
  lastActivityMs: __SIDEBAR_INIT__.lastActivityMs,
  sessionCount: __SIDEBAR_INIT__.sessionCount,
  agentSources: __SIDEBAR_INIT__.agentSources,
  currentSession: __SIDEBAR_INIT__.currentSession,
  burnRate: __SIDEBAR_INIT__.burnRate,
  avgInputTokens: __SIDEBAR_INIT__.avgInputTokens ?? 1,
  avgOutputTokens: __SIDEBAR_INIT__.avgOutputTokens ?? 1,
  planLimit: __SIDEBAR_INIT__.planLimit ?? null,
  planMeters: __SIDEBAR_INIT__.planMeters ?? [],
}

// ── Plan limits ───────────────────────────────────────────────────────────────

const PROVIDER_LABEL: Record<string, string> = { claude: 'Claude', codex: 'Codex' }
const WINDOW_SHORT: Record<string, string> = { five_hour: '5h', weekly: 'wk' }

function esc(s: string): string {
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string))
}

function fmtPct(p: number): string {
  return p > 0 && p < 1 ? '<1%' : `${Math.round(p)}%`
}

/** "+6%", or "<1%" for a share too small to round up — never "+<1%". */
function fmtDelta(p: number): string {
  return p > 0 && p < 1 ? '<1%' : `+${Math.round(p)}%`
}

function fmtClock(ms: number): string {
  const d = new Date(ms)
  const sameDay = new Date().toDateString() === d.toDateString()
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  return sameDay ? time : `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`
}

function fmtMinutes(min: number): string {
  if (min < 1) return 'under a minute'
  const h = Math.floor(min / 60), m = Math.round(min % 60)
  return h > 0 ? `~${h}h ${m}m` : `~${m}m`
}

function primaryWindows(windows: PlanMeterWindow[]): PlanMeterWindow[] {
  return windows.filter(w => w.windowKind === 'five_hour' || w.windowKind === 'weekly')
}

/** Settings → Show plan limits (off by default; see media/src/planUsage.ts). In VS Code the host
 *  leaves planLimit and planMeters out while it's off. Standalone shares the dashboard's page, so
 *  it reads the dashboard's stored choice instead, on every render so a change shows on the next
 *  update. */
function planLimitsShown(): boolean {
  if ((window as { __STANDALONE__?: boolean }).__STANDALONE__ !== true) return true
  try {
    return window.localStorage.getItem('traceroost-show-plan-limits') === 'true'
  } catch {
    return false
  }
}

function renderPlan() {
  const shown = planLimitsShown()
  const planLimit = shown ? state.planLimit : null
  const planMeters = shown ? state.planMeters : []
  const { isActive } = state

  // Compact meter line — only when there's data and no live card is showing it already.
  const metersEl = document.getElementById('sb-plan-meters')
  if (metersEl) {
    const parts = planMeters
      .map(m => {
        // A window that reset since its last reading says nothing about now — leave it out.
        const ws = primaryWindows(m.windows).filter(w => !w.resetSinceReading).map(w => `${WINDOW_SHORT[w.windowKind]} ${fmtPct(w.usedPct)}`)
        return ws.length > 0 ? `${PROVIDER_LABEL[m.provider] ?? m.provider} ${ws.join(' ')}` : ''
      })
      .filter(Boolean)
    const show = parts.length > 0 && !(isActive && planLimit)
    metersEl.style.display = show ? '' : 'none'
    if (show) metersEl.textContent = parts.join(' · ')
  }

  const card = document.getElementById('sb-plan-limit')
  if (!card) return
  if (!planLimit || primaryWindows(planLimit.windows).length === 0) {
    card.style.display = 'none'
    card.innerHTML = ''
    return
  }
  const approx = planLimit.approximate ? '≈ ' : ''
  const title = `Plan limit · ${PROVIDER_LABEL[planLimit.provider] ?? planLimit.provider}${planLimit.planType ? ' ' + planLimit.planType.charAt(0).toUpperCase() + planLimit.planType.slice(1) : ''}`
  let html = ''
  if (planLimit.blocked) {
    const which = planLimit.blocked.windowKind === 'five_hour' ? '5-hour' : 'weekly'
    html += `<div class="sb-plan-blocked">Blocked by the ${which} limit${planLimit.blocked.resetsAt ? ' · resets ' + esc(fmtClock(planLimit.blocked.resetsAt)) : ''}</div>`
  }
  html += `<div class="sb-section-label">${esc(title)}</div>`
  for (const w of primaryWindows(planLimit.windows)) {
    const fill = w.usedPct >= 90 ? ' crit' : w.usedPct >= 75 ? ' warn' : ''
    const atReset = w.windowKind === 'five_hour' && planLimit.pace?.pctAtReset !== undefined
      ? ` <span class="sb-muted">→ ~${Math.round(planLimit.pace.pctAtReset)}% at reset</span>` : ''
    const resetTip = w.resetsAt ? ` title="Resets ${esc(fmtClock(w.resetsAt))}"` : ''
    html += `<div class="sb-plan-row"${resetTip}><span class="sb-plan-label">${WINDOW_SHORT[w.windowKind]}</span>`
      + `<span class="sb-plan-bar"><span class="sb-plan-fill${fill}" style="display:block;width:${Math.min(100, Math.max(0, w.usedPct))}%"></span></span>`
      + `<span class="sb-plan-pct">${w.resetSinceReading ? 'reset' : fmtPct(w.usedPct)}</span>${atReset}</div>`
  }
  const t = planLimit.thisTrace
  if (t) {
    const bits = [
      t.fiveHourPct !== undefined ? `5h ${fmtDelta(t.fiveHourPct)}` : '',
      t.weeklyPct !== undefined ? `wk ${fmtDelta(t.weeklyPct)}` : '',
    ].filter(Boolean)
    if (bits.length > 0) html += `<div class="sb-plan-note">This trace so far: ${approx}${bits.join(' · ')}</div>`
  }
  if (planLimit.pace?.minutesToLimit !== undefined && !planLimit.blocked) {
    html += `<div class="sb-plan-note warn">At this pace: 5-hour limit in ${fmtMinutes(planLimit.pace.minutesToLimit)}</div>`
  }
  if (planLimit.provider === 'claude') {
    html += `<div class="sb-plan-note">as of ${esc(fmtAgo(planLimit.observedAt))}</div>`
  }
  card.innerHTML = html
  card.className = 'sb-card' + (planLimit.severity === 'normal' ? '' : ' ' + planLimit.severity)
  card.style.display = ''
}

// ── Render ────────────────────────────────────────────────────────────────────

function render() {
  const { isActive, lastActivityMs, currentSession, burnRate, avgInputTokens, avgOutputTokens } = state
  renderPlan()

  // Status row
  const dot = document.getElementById('sb-dot')
  const statusText = document.getElementById('sb-status-text')
  const agoEl = document.getElementById('sb-ago')
  if (dot) dot.className = 'sb-dot ' + (isActive ? 'active' : 'idle')
  if (statusText) {
    statusText.textContent = isActive ? 'Active' : 'Idle'
    statusText.style.color = isActive ? 'var(--vscode-foreground)' : 'var(--vscode-descriptionForeground)'
  }
  const sessionLabel = document.getElementById('sb-session-label')
  if (sessionLabel) sessionLabel.textContent = isActive ? 'current trace' : ''
  if (agoEl) agoEl.textContent = isActive ? '' : (lastActivityMs ? fmtAgo(lastActivityMs) : '')

  // Current session block
  const block = document.getElementById('sb-session-block') as HTMLElement | null
  const empty = document.getElementById('sb-empty') as HTMLElement | null
  if (!currentSession) {
    if (block) block.style.display = 'none'
    if (empty) empty.style.display = 'block'
    const agentEl = document.getElementById('sb-agent')
    if (agentEl) agentEl.innerHTML = ''
    const durEl = document.getElementById('sb-dur')
    if (durEl) durEl.textContent = ''
    const promptEl = document.getElementById('sb-prompt') as HTMLElement | null
    if (promptEl) { promptEl.textContent = ''; promptEl.style.display = 'none' }
    const modelEl = document.getElementById('sb-model')
    if (modelEl) modelEl.textContent = ''
    renderFooter()
    return
  }
  if (block) block.style.display = 'block'
  if (empty) empty.style.display = 'none'

  const color = agentColor(currentSession.source)

  // Agent dot + label + duration
  const agentEl = document.getElementById('sb-agent')
  if (agentEl) {
    agentEl.innerHTML =
      `<span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:${color};flex-shrink:0;margin-right:4px"></span>` +
      `<span>${agentLabel(currentSession.source)}</span>`
  }
  const durEl = document.getElementById('sb-dur')
  if (durEl) durEl.textContent = fmtDur(currentSession.durationMs)

  // Prompt snippet
  const promptEl = document.getElementById('sb-prompt')
  if (promptEl) {
    const req = currentSession.userRequest
    promptEl.textContent = req ? (req.length > 60 ? '"' + req.slice(0, 60) + '…"' : '"' + req + '"') : ''
    promptEl.style.display = req ? '' : 'none'
  }

  // Model
  const modelEl = document.getElementById('sb-model')
  if (modelEl) modelEl.textContent = currentSession.model || '—'

  // Sparkline
  const canvas = document.getElementById('sb-sparkline') as HTMLCanvasElement | null
  const sparklineWaiting = document.getElementById('sb-sparkline-waiting')
  const hasSparklineData = currentSession.turnInputTokens.length > 0
  if (canvas) {
    if (hasSparklineData) {
      canvas.style.display = 'block'
      // A canvas has no text of its own — name what it plots for screen readers.
      const t = currentSession.turnInputTokens
      canvas.setAttribute('role', 'img')
      canvas.setAttribute('aria-label', t.length === 1
        ? `Input tokens, turn 1: ${fmt(t[0])}`
        : `Input tokens per turn, ${t.length} turns: from ${fmt(t[0])} at turn 1 to ${fmt(t[t.length - 1])} at turn ${t.length}, peak ${fmt(Math.max(...t))}`)
      drawSparkline(canvas, currentSession.turnInputTokens, color, isActive)
    } else {
      canvas.style.display = 'none'
    }
  }
  if (sparklineWaiting) sparklineWaiting.style.display = hasSparklineData ? 'none' : ''

  // Turn label
  const turnLabel = document.getElementById('sb-turn-label')
  if (turnLabel) {
    const n = currentSession.turnInputTokens.length
    const last = currentSession.turnInputTokens[n - 1] ?? 0
    turnLabel.textContent = n > 0 ? `Turn ${n} · ${fmt(last)} tokens` : ''
  }

  // Token bars (input / output) — each bar scales independently against its session average
  const tokenBars = document.getElementById('sb-token-bars')
  const tokenWaiting = document.getElementById('sb-token-waiting')
  const inp = currentSession.inputTokens ?? 0
  const out = currentSession.outputTokens ?? 0
  if (inp > 0 || out > 0) {
    if (tokenWaiting) tokenWaiting.style.display = 'none'
    if (tokenBars) {
      const inScale = Math.max(avgInputTokens, inp, 1)
      const outScale = Math.max(avgOutputTokens, out, 1)
      const inPct = Math.min(100, Math.round(inp / inScale * 100))
      const outPct = Math.min(100, Math.round(out / outScale * 100))
      tokenBars.innerHTML =
        `<div style="display:flex;flex-direction:column;gap:3px">` +
        `<div style="display:flex;align-items:center;gap:5px;font-size:11px">` +
        `<span style="width:36px;color:var(--vscode-charts-orange, #FFB74D);text-align:right;font-variant-numeric:tabular-nums">${fmt(inp)}</span>` +
        `<div style="flex:1;height:5px;background:var(--vscode-panel-border);border-radius:2px">` +
        `<div style="width:${inPct}%;height:100%;background:#FFB74D;border-radius:2px"></div></div>` +
        `<span style="color:var(--muted);font-size:11px">in</span>` +
        `<span style="color:var(--muted);font-size:11px;opacity:0.6">avg ${fmt(Math.round(avgInputTokens))}</span></div>` +
        `<div style="display:flex;align-items:center;gap:5px;font-size:11px">` +
        `<span style="width:36px;color:var(--vscode-charts-green, #81C784);text-align:right;font-variant-numeric:tabular-nums">${fmt(out)}</span>` +
        `<div style="flex:1;height:5px;background:var(--vscode-panel-border);border-radius:2px">` +
        `<div style="width:${outPct}%;height:100%;background:#81C784;border-radius:2px"></div></div>` +
        `<span style="color:var(--muted);font-size:11px">out</span>` +
        `<span style="color:var(--muted);font-size:11px;opacity:0.6">avg ${fmt(Math.round(avgOutputTokens))}</span></div></div>`
    }
  } else {
    if (tokenBars) tokenBars.innerHTML = ''
    if (tokenWaiting) tokenWaiting.style.display = ''
  }

  // Estimated cost
  const costVal = document.getElementById('sb-cost-val')
  const cost = currentSession.costUsd ?? 0
  if (costVal) costVal.textContent = cost > 0 ? (cost < 0.01 ? '<$0.01' : '$' + cost.toFixed(2)) : '—'

  // Burn rate — show last known value if available, otherwise "Waiting for data…"
  const burnEl = document.getElementById('sb-burn')
  const burnWaiting = document.getElementById('sb-burn-waiting')
  if (burnRate) {
    const tpm = fmt(Math.round(burnRate.tokensPerMinute))
    const cph = burnRate.costPerHour > 0.001 ? ` · $${burnRate.costPerHour.toFixed(2)}/hr` : ''
    if (burnEl) { burnEl.textContent = `${tpm} tokens/min${cph}`; burnEl.style.display = '' }
    if (burnWaiting) burnWaiting.style.display = 'none'
  } else {
    if (burnEl) burnEl.style.display = 'none'
    if (burnWaiting) burnWaiting.style.display = ''
  }

  // Counters
  const turnsEl = document.getElementById('sb-turns')
  const toolsEl = document.getElementById('sb-tools')
  const errEl = document.getElementById('sb-errors')
  const cacheEl = document.getElementById('sb-cache')
  if (turnsEl) turnsEl.textContent = String(currentSession.totalLlmCalls)
  if (toolsEl) toolsEl.textContent = String(currentSession.totalToolCalls)
  if (errEl) {
    errEl.textContent = String(currentSession.errors)
    errEl.style.color = currentSession.errors > 0 ? 'var(--vscode-testing-iconFailed,#f44)' : ''
  }
  if (cacheEl) cacheEl.textContent = `${Math.round(currentSession.cacheHitRate * 100)}%`

  renderFooter()
}

function renderFooter() {
  const countEl = document.getElementById('sb-session-count')
  if (countEl) countEl.textContent = String(state.sessionCount)
}

// ── Init + message handler ────────────────────────────────────────────────────
render()

// Keep idle timer ticking
setInterval(() => {
  if (!state.isActive && state.lastActivityMs) {
    const agoEl = document.getElementById('sb-ago')
    if (agoEl) agoEl.textContent = fmtAgo(state.lastActivityMs)
  }
}, 10_000)

interface UpdateMsg {
  type: 'update'
  isActive?: boolean
  lastActivityMs?: number
  sessionCount?: number
  agentSources?: string[]
  currentSession?: CurrentSession | null
  burnRate?: BurnRate | null
  avgInputTokens?: number
  avgOutputTokens?: number
  planLimit?: LivePlanLimit | null
  planMeters?: PlanMeter[]
}

window.addEventListener('message', (e: MessageEvent<UpdateMsg>) => {
  const msg = e.data
  if (msg.type !== 'update') return
  if (msg.isActive !== undefined) state.isActive = msg.isActive
  if (msg.lastActivityMs !== undefined) state.lastActivityMs = msg.lastActivityMs
  if (msg.sessionCount !== undefined) state.sessionCount = msg.sessionCount
  if (msg.agentSources) { state.agentSources = msg.agentSources }
  if ('currentSession' in msg) {
    const incoming = msg.currentSession ?? null
    // Reset retained burn rate when switching to a different session
    if (incoming?.startTime !== state.currentSession?.startTime) state.burnRate = null
    state.currentSession = incoming
  }
  if ('burnRate' in msg && msg.burnRate !== null && msg.burnRate !== undefined) state.burnRate = msg.burnRate
  if (msg.avgInputTokens !== null && msg.avgInputTokens !== undefined) state.avgInputTokens = msg.avgInputTokens
  if (msg.avgOutputTokens !== null && msg.avgOutputTokens !== undefined) state.avgOutputTokens = msg.avgOutputTokens
  if ('planLimit' in msg) state.planLimit = msg.planLimit ?? null
  if (msg.planMeters) state.planMeters = msg.planMeters
  render()
})

// ── Actions ───────────────────────────────────────────────────────────────────

const vscode = typeof acquireVsCodeApi !== 'undefined' ? acquireVsCodeApi() : null

document.getElementById('sb-plan-meters')?.addEventListener('click', () => {
  if (vscode) vscode.postMessage({ type: 'openDashboardTab', tab: 'analytics', anchor: 'cost' })
  // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration -- posts to this same window, with no data
  else window.postMessage({ type: 'switchTab', tab: 'analytics', anchor: 'cost' }, '*')
})

document.getElementById('sb-open-btn')?.addEventListener('click', () => {
  if (vscode) vscode.postMessage({ type: 'openDashboardTab', tab: 'sessions' })
})

