/**
 * Cline's vocabulary: the entries of a task's `ui_messages.json` (src/agentLogs/cline.ts), named
 * `say:<say>` or `ask:<ask>`, and of a Cline CLI session's `<id>.messages.json`, named by `role`.
 * Nothing in either file records the Cline version. Best effort: from Cline's source, not a real
 * capture.
 */
import type { KnownRecords } from '../types'

export const CLINE_RECORDS: KnownRecords = {
  nameOf: r => {
    if (r['type'] === 'say' && typeof r['say'] === 'string') return `say:${r['say']}`
    if (r['type'] === 'ask' && typeof r['ask'] === 'string') return `ask:${r['ask']}`
    return null
  },
  consumed: {
    'say:task':              ['ts'],
    'say:user_feedback':     ['ts'],
    'say:api_req_started':   ['ts', 'text'],
    'say:tool':              ['text'],
    'ask:tool':              ['text'],
    'ask:command':           ['text'],
    'say:text':              [],
    'say:completion_result': [],
    'say:error':             [],
    'ask:api_req_failed':    [],
    'ask:mistake_limit_reached': [],
    'say:deleted_api_reqs':  ['text'],
    'say:subagent_usage':    ['text'],
  },
  ignored: [
    'say:reasoning', 'say:command_output', 'say:api_req_finished', 'say:api_req_retried', 'say:checkpoint_created',
    'say:user_feedback_diff', 'say:shell_integration_warning', 'say:browser_action',
    'say:browser_action_launch', 'say:browser_action_result', 'say:mcp_server_request_started', 'say:mcp_server_response',
    'say:use_mcp_server', 'say:diff_error', 'say:clineignore_error', 'say:info', 'say:task_progress',
    'ask:followup', 'ask:plan_mode_respond', 'ask:completion_result', 'ask:resume_task', 'ask:resume_completed_task',
    'ask:command_output', 'ask:browser_action_launch', 'ask:use_mcp_server', 'ask:new_task', 'ask:condense', 'ask:report_bug',
  ],
  structural: [],
}
