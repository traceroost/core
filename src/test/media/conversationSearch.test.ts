import * as assert from 'assert'
import { conversationQuery, receiveConversationMatches } from '../../../media/src/conversationSearch'
import { conversationMatches, conversationSearchOn, sessionTextFilter } from '../../../media/src/state'

suite('conversationSearch (webview): asking and applying', () => {
  teardown(() => { sessionTextFilter.value = ''; conversationSearchOn.value = false; conversationMatches.value = null })

  test('asks only while ticked and with three characters', () => {
    assert.strictEqual(conversationQuery('retry', false), null)
    assert.strictEqual(conversationQuery('re', true), null)
    assert.strictEqual(conversationQuery(' Retry ', true), 'retry')
  })

  test('keeps an answer for the text in the box and drops a stale one', () => {
    sessionTextFilter.value = 'Retry'
    receiveConversationMatches({ text: 'old', matches: [{ sessionId: 'x', kind: 'reply', snippet: 's' }] })
    assert.strictEqual(conversationMatches.value, null)
    receiveConversationMatches({ text: 'retry', matches: [{ sessionId: 'x', kind: 'reply', snippet: 's' }, { bogus: true }] })
    assert.deepStrictEqual([...conversationMatches.value!.bySession.keys()], ['x'])
  })
})
