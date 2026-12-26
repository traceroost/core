import * as assert from 'assert'
import { entryTexts, searchCards, snippetAround, normalizeQuery, CONVERSATION_TEXT_MAX_CHARS } from '../conversationSearch'

suite('conversationSearch: shared matching', () => {
  test('a query needs three characters', () => {
    assert.strictEqual(normalizeQuery('ab'), null)
    assert.strictEqual(normalizeQuery('  AbC '), 'abc')
    assert.strictEqual(normalizeQuery(42), null)
  })

  test('each step gives its reply, thinking, tool input, result and error, each cut to the cap', () => {
    const long = 'x'.repeat(CONVERSATION_TEXT_MAX_CHARS + 50)
    const texts = entryTexts({ responseText: 'r', thinking: 't', toolInput: 'i', resultSummary: 's', fullResult: long, errorMessage: 'e' })
    assert.deepStrictEqual(texts.map(([k]) => k), ['reply', 'thinking', 'tool input', 'tool result', 'error'])
    assert.strictEqual(texts[3][1].length, CONVERSATION_TEXT_MAX_CHARS)
    assert.deepStrictEqual(entryTexts({ responseText: '   ' }), [])
  })

  test('a snippet keeps the words around the match and marks the cuts', () => {
    const text = 'a'.repeat(100) + ' needle ' + 'b'.repeat(100)
    const s = snippetAround(text, text.indexOf('needle'), 6)
    assert.ok(s.startsWith('…') && s.endsWith('…') && s.includes('needle'))
  })

  test('searchCards returns one match per card, the prompt first, in card order', () => {
    const cards = [
      { sessionId: 'a', userRequest: 'deploy the api', timeline: [{ responseText: 'deployed the API to staging' }] },
      { sessionId: 'b', userRequest: 'unrelated', timeline: [{ toolInput: 'kubectl rollout status deploy/api' }] },
      { sessionId: 'c', userRequest: 'nothing', timeline: [] },
    ]
    assert.deepStrictEqual(searchCards(cards, 'deploy').map(m => [m.sessionId, m.kind]), [['a', 'prompt'], ['b', 'tool input']])
    assert.strictEqual(searchCards(cards, 'deploy', 1).length, 1)
    assert.deepStrictEqual(searchCards(cards, 'de'), [])
  })
})
