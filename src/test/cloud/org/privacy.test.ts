import * as assert from 'assert'
import * as fs from 'fs'
import * as path from 'path'
import { SENT, SENT_GROUPS, SENT_NAMES, SENT_NOTE, NEVER_SENT, privacyListLines, whoSeesWhat } from '../../../cloud/org/privacy'

// This test pins the exact wording of the payload promise. The same list is rendered by the
// Org panel, printed by `--explain-payload`, shown on the OAuth consent screen (cloud
// src/lib/privacy.ts) and carried in the invite email. When the repos are reconciled this
// becomes a cross-repo fixture check (OPEN-QUESTIONS CC-1). If you are changing this text,
// change it in cloud in the same PR.
suite('org/privacy', () => {
  test('SENT is the agreed list, verbatim', () => {
    assert.deepStrictEqual({ ...SENT_NAMES }, {
      label: 'Repo names',
      detail: 'Owner and name, such as “acme/billing-service”, so your team’s stats read by name. You choose whether to send them, and can turn it off any time.',
    })
    assert.strictEqual(SENT_NOTE, 'Everything else is a count, a label from a fixed list, a hash or a time, so nothing can carry your code or prompts.')
    assert.deepStrictEqual(SENT_GROUPS.map(g => ({ title: g.title, items: [...g.items] })), [
      {
        title: 'Counts and times',
        items: [
          '# of traces, turns and tool calls per tool',
          'Tokens and errors',
          'Files changed, one-shot edits, and lines added and removed',
          'When each trace started and how long it ran',
          'How much of that time a trace spent working, waiting for you to approve a step, or sitting idle (gaps over five minutes), as milliseconds',
        'Whether a trace’s record came through whole, as fixed codes with counts: log lines that couldn’t be read, steps that never finished, model calls without token counts',
        ],
      },
      {
        title: 'Labels from fixed lists',
        items: [
          'Model, agent and language names',
          'The outcome, and loop and error categories (never a message)',
          'Whether a trace came from OTEL or logs, and whether you or an agent started it',
        ],
      },
      {
        title: 'Hashed ids',
        items: [
          'Repository, branch, file and git-author ids, keyed by your repository’s first commit (a public repository’s can be guessed and matched)',
          'A conversation id, so the traces of one conversation group together',
          'Which instruction files (CLAUDE.md, AGENTS.md and the like) each repository has, with line counts, last-modified times and a hash that only shows whether they changed',
          'Which skills each trace was given and loaded (Claude Code), as hashed ids with counts and estimated tokens, never a skill’s name or text',
        ],
      },
      {
        title: 'About this machine',
        items: [
          'A random id for each TraceRoost on your machine (the editor extension and the standalone server each have one)',
          'Your machine’s hostname when you link it, and the TraceRoost version with every request',
        ],
      },
    ])
    assert.strictEqual(SENT[0], `Repo names: ${SENT_NAMES.detail}`)
  })

  test('NEVER_SENT is the agreed list, verbatim', () => {
    assert.deepStrictEqual([...NEVER_SENT], [
      'Prompts, completions, diffs and file contents',
      'File paths and branch names',
      'Remote URLs and hosts',
      'Commit messages and raw commit SHAs',
    ])
  })

  test('the CLI prints what it never sends first, then repo names ahead of the groups', () => {
    const lines = privacyListLines('# ')
    const at = (needle: string) => lines.findIndex(l => l.includes(needle))
    assert.ok(lines.every(l => l.startsWith('# ')))
    assert.ok(at('What it never sends') < at(NEVER_SENT[0]))
    assert.ok(at(NEVER_SENT[NEVER_SENT.length - 1]) < at('What it sends'))
    assert.ok(at('What it sends') < at(SENT_NAMES.detail))
    assert.ok(at(SENT_NAMES.detail) < at(SENT_NOTE))
    assert.ok(at(SENT_NOTE) < at(SENT_GROUPS[0].title))
  })

  test('whoSeesWhat is the consent screen\'s wording (cloud src/lib/privacy.ts), verbatim', () => {
    assert.strictEqual(
      whoSeesWhat(true, 'Acme'),
      "Acme has per-developer numbers turned on: an admin sees your individual figures. Other members, including a developer individually granted org visibility, see only what Acme's teammate-visibility settings allow. You will see a marker saying so.",
    )
    assert.strictEqual(
      whoSeesWhat(false, 'Acme'),
      'Admins of Acme see org totals only. Your individual numbers stay yours unless the whole org turns that on.',
    )
  })

  test('the Org panel webview renders the same lists (it cannot import this module)', () => {
    // out/test/test/cloud/org → repo root is five levels up from the compiled test.
    const candidates = [
      path.join(__dirname, '..', '..', '..', '..', '..', 'media', 'src', 'cloud', 'panels', 'OrgPanel.tsx'),
      path.join(process.cwd(), 'media', 'src', 'cloud', 'panels', 'OrgPanel.tsx'),
    ]
    const file = candidates.find(p => fs.existsSync(p))
    assert.ok(file, 'OrgPanel.tsx not found')
    const text = fs.readFileSync(file!, 'utf-8')
    const lines = [...NEVER_SENT, SENT_NAMES.label, SENT_NAMES.detail, SENT_NOTE, ...SENT_GROUPS.flatMap(g => [g.title, ...g.items])]
    for (const line of lines) assert.ok(text.includes(`'${line}'`), `OrgPanel.tsx is missing: ${line}`)
    for (const line of [whoSeesWhat(true, '${orgName}'), whoSeesWhat(false, '${orgName}')]) {
      assert.ok(text.includes(line), `OrgPanel.tsx whoSeesWhat drifted: ${line}`)
    }
  })

  test('no SENT item names a free-text artefact', () => {
    const banned = /\b(prompt|completion|diff|content|message|filename|path)\b/i
    for (const item of SENT) {
      // "commit messages" only appears in NEVER_SENT; SENT may say "never a message" which is fine
      if (item.includes('never a message')) continue
      assert.ok(!banned.test(item), `SENT item looks like free text: "${item}"`)
    }
  })
})
