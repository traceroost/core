import { skillUsage, isOwnSkill, UNUSED_SKILL_WINDOW_DAYS } from '../skills'
import { showLimitTraces } from './PlanLimits'
import { formatCompact } from '../utils'
import type { SessionSummaryCard, SkillScope } from '../types'

const SCOPE_LABEL: Record<SkillScope, string> = {
  project: 'Repo',
  user: 'Yours',
  plugin: 'Plugin',
  builtin: 'Built in',
}
const SCOPE_TIP: Record<SkillScope, string> = {
  project: 'In the repo\'s .claude/skills/ folder: the team can edit or delete it.',
  user: 'In your ~/.claude/skills/ folder: yours to edit or delete.',
  plugin: 'Provided by a plugin or synced from your account: turn the plugin off to drop it.',
  builtin: 'Shipped with Claude Code: it can\'t be removed.',
}

/** Advisor → Instruction files → Skills: every skill listed to the agent across the traces in
 *  view, what its description costs on every request, and how often it loaded. Claude Code only
 *  (the agent that logs skills); other traces are left out, never counted as "no skills". */
export function SkillsSection({ sessions }: { sessions: SessionSummaryCard[] }) {
  const u = skillUsage(sessions)
  if (u.reportingTraces === 0) {
    return (
      <div class="empty-state" style="text-align:left">
        No skill data in view yet. Claude Code logs the skills it was given and the ones it loaded; other agents don't yet.
      </div>
    )
  }
  const pct = u.descriptionShare * 100
  const own = u.rows.filter(r => isOwnSkill(r.scope)).length
  return (
    <div data-skills>
      <p style="margin:0 0 10px;font-size:12px">
        Skill descriptions add about <strong>{formatCompact(u.medianDescriptionTokens)} tokens</strong> to every request
        (median over {u.reportingTraces} Claude Code trace{u.reportingTraces === 1 ? '' : 's'}), {pct < 0.1 ? 'under 0.1' : pct.toFixed(1)}% of their input.
        A skill's body only costs when it loads. {u.rows.length} skill{u.rows.length === 1 ? '' : 's'} listed, {own} of them the repo's or yours.
        <span style="color:var(--muted)"> Token counts are estimates.</span>
      </p>
      <div style="overflow-x:auto">
      <table class="tool-insights-table" style="min-width:520px">
        <thead>
          <tr>
            <th title="The skill's name, as the agent sees it">Skill</th>
            <th title="Where it comes from, and so whether you can remove it">Source</th>
            <th style="text-align:right" title="Estimated tokens of its description, sent with every request">Description</th>
            <th style="text-align:right" title="Traces it was listed in">Listed</th>
            <th style="text-align:right" title="Traces that loaded it at least once">Loaded in</th>
            <th style="text-align:right" title="Mean estimated tokens a load added">Per load</th>
          </tr>
        </thead>
        <tbody>
          {u.rows.map(r => {
            const unused = r.loads === 0 && isOwnSkill(r.scope)
            return (
              <tr key={r.name}>
                <td>
                  {r.name}
                  {unused && <span style="margin-left:6px;font-size:10px;color:var(--warning, var(--muted))" title={`Listed in ${r.tracesListed} traces and loaded in none. Over ${UNUSED_SKILL_WINDOW_DAYS} days and 20 traces this becomes a recommendation.`}>never loaded</span>}
                </td>
                <td title={SCOPE_TIP[r.scope]}>{SCOPE_LABEL[r.scope]}</td>
                <td class="right">{r.descriptionTokens > 0 ? formatCompact(r.descriptionTokens) : '—'}</td>
                <td class="right">
                  {r.tracesListed > 0
                    ? <button type="button" class="link-btn" onClick={() => showLimitTraces(r.sessionIds, `listing the skill “${r.name}”`)}>{r.tracesListed}</button>
                    : '—'}
                </td>
                <td class="right">{r.tracesLoaded}</td>
                <td class="right">{r.tokensPerLoad !== null ? formatCompact(r.tokensPerLoad) : '—'}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
      </div>
    </div>
  )
}
