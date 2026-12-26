import * as assert from 'assert'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { runGuardCli, parseLimits, type GuardIo } from './guardCli'
import { transcriptCostUsd, decide, GUARD_HOOK_MARKER } from '../src/spendGuard'

function assistant(id: string, input: number, output: number, model = 'claude-sonnet-4-5'): string {
  return JSON.stringify({ type: 'assistant', sessionId: 's1', requestId: `r-${id}`, message: { id, model, usage: { input_tokens: input, output_tokens: output } } })
}

function tmp(): string { return fs.mkdtempSync(path.join(os.tmpdir(), 'tr-guard-')) }

function io(dir: string, stdin = ''): GuardIo & { out: string[]; err: string[]; logs: string[] } {
  const out: string[] = [], err: string[] = [], logs: string[] = []
  return {
    out, err, logs,
    log: (l) => logs.push(l), error: (l) => logs.push(l),
    readStdin: () => stdin, write: (t) => out.push(t), writeErr: (t) => err.push(t),
    nodePath: '/usr/bin/node', cliPath: '/opt/traceroost/cli.js',
    settingsFile: path.join(dir, 'settings.json'), dataDir: path.join(dir, 'data'), roots: [path.join(dir, 'projects')],
  }
}

suite('traceroost guard — spend cap for Claude Code', () => {
  test('a transcript is priced once per model call, at its own rate', () => {
    // 100k input at $3/M + 100k output at $15/M = $1.80; the earlier, smaller snapshot of the same reply is not counted again.
    const cost = transcriptCostUsd([assistant('m1', 100_000, 50_000), assistant('m1', 100_000, 100_000), 'not json'])
    assert.ok(Math.abs(cost - 1.8) < 1e-9, `cost ${cost}`)
  })

  test('decide: allow, warn once, then block', () => {
    const limits = { stopAtUsd: 10, warnAtUsd: 5 }
    assert.strictEqual(decide(4, limits, false).action, 'allow')
    assert.strictEqual(decide(6, limits, false).action, 'warn')
    assert.strictEqual(decide(6, limits, true).action, 'allow')
    assert.strictEqual(decide(10, limits, true).action, 'block')
  })

  test('parseLimits rejects a warning at or above the stop, and a missing stop', () => {
    assert.deepStrictEqual(parseLimits(['--stop-at', '15', '--warn-at', '5']), { stopAtUsd: 15, warnAtUsd: 5 })
    assert.strictEqual(typeof parseLimits(['--warn-at', '5']), 'string')
    assert.strictEqual(typeof parseLimits(['--stop-at', '5', '--warn-at', '5']), 'string')
  })

  test('check: warns once past the warning, then blocks past the cap with exit 2', async () => {
    const dir = tmp()
    const transcript = path.join(dir, 'projects', 'p', 's1.jsonl')
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.writeFileSync(transcript, assistant('m1', 100_000, 100_000) + '\n') // $1.80
    const stdin = JSON.stringify({ session_id: 's1', transcript_path: transcript })

    const first = io(dir, stdin)
    assert.strictEqual(await runGuardCli(['check', '--stop-at', '3', '--warn-at', '1'], first), 0)
    assert.match(first.out.join(''), /"systemMessage":"TraceRoost: this session has cost about \$1\.80/)

    const second = io(dir, stdin)
    assert.strictEqual(await runGuardCli(['check', '--stop-at', '3', '--warn-at', '1'], second), 0)
    assert.deepStrictEqual(second.out, [], 'warned only once')

    // A subagent transcript bills to the same session: $1.80 more passes the $3 cap.
    const sub = path.join(dir, 'projects', 'p', 's1', 'subagents', 'agent-1.jsonl')
    fs.mkdirSync(path.dirname(sub), { recursive: true })
    fs.writeFileSync(sub, assistant('m2', 100_000, 100_000) + '\n')
    const third = io(dir, stdin)
    assert.strictEqual(await runGuardCli(['check', '--stop-at', '3', '--warn-at', '1'], third), 2)
    assert.match(third.err.join(''), /past the \$3\.00 cap/)
  })

  test('check fails open: a path outside the Claude roots, bad JSON or bad flags never block', async () => {
    const dir = tmp()
    const outside = path.join(dir, 'elsewhere.jsonl')
    fs.writeFileSync(outside, assistant('m1', 10_000_000, 10_000_000) + '\n')
    assert.strictEqual(await runGuardCli(['check', '--stop-at', '0.01'], io(dir, JSON.stringify({ transcript_path: outside }))), 0)
    assert.strictEqual(await runGuardCli(['check', '--stop-at', '0.01'], io(dir, '{not json')), 0)
    assert.strictEqual(await runGuardCli(['check'], io(dir, '{}')), 0)
  })

  test('install adds one hook beside the user\'s own, replaces it on reinstall, and uninstall leaves theirs', async () => {
    const dir = tmp()
    const t = io(dir)
    const own = { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo mine' }] }
    fs.writeFileSync(t.settingsFile, JSON.stringify({ env: { A: '1' }, hooks: { PreToolUse: [own] } }))

    assert.strictEqual(await runGuardCli(['install', '--stop-at', '15', '--warn-at', '5'], t), 0)
    assert.strictEqual(await runGuardCli(['install', '--stop-at', '20'], t), 0)
    let settings = JSON.parse(fs.readFileSync(t.settingsFile, 'utf-8'))
    const pre = settings.hooks.PreToolUse as Array<{ hooks: Array<{ command: string }> }>
    assert.strictEqual(pre.length, 2)
    assert.deepStrictEqual(pre[0], own)
    assert.ok(pre[1].hooks[0].command.includes(GUARD_HOOK_MARKER))
    assert.match(pre[1].hooks[0].command, /--stop-at 20$/)
    assert.deepStrictEqual(settings.env, { A: '1' })

    const status = io(dir)
    await runGuardCli(['status'], status)
    assert.match(status.logs.join('\n'), /stop at \$20\.00/)

    assert.strictEqual(await runGuardCli(['uninstall'], t), 0)
    settings = JSON.parse(fs.readFileSync(t.settingsFile, 'utf-8'))
    assert.deepStrictEqual(settings.hooks.PreToolUse, [own])
  })

  test('install leaves an unparseable settings file untouched', async () => {
    const dir = tmp()
    const t = io(dir)
    fs.writeFileSync(t.settingsFile, '{ broken')
    assert.strictEqual(await runGuardCli(['install', '--stop-at', '15'], t), 1)
    assert.strictEqual(fs.readFileSync(t.settingsFile, 'utf-8'), '{ broken')
  })
})
