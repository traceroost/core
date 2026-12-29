import * as assert from 'assert'
import { ANSWER_ORIGIN, answerFrom, escapeHtml, questionHtml, questionUrl } from './questionPage'

const page = { message: 'Keep collecting after a restart?', detail: 'Coding agents send each trace once.', buttons: ['Turn On', 'Not Now'] }

suite('questionPage: a question in a window of the app’s own', () => {
  test('one submit button per answer, the first as the default', () => {
    const html = questionHtml(page)
    assert.ok(html.includes('<button type="submit" name="answer" value="0" autofocus class="primary">Turn On</button>'))
    assert.ok(html.includes('<button type="submit" name="answer" value="1">Not Now</button>'))
    assert.ok(html.includes(`action="${ANSWER_ORIGIN}/"`))
  })

  test('runs no script, and can submit only to the answer address', () => {
    const html = questionHtml(page)
    assert.ok(!/<script/i.test(html))
    assert.ok(html.includes(`default-src 'none'`))
    assert.ok(html.includes(`form-action ${ANSWER_ORIGIN}`))
  })

  test('the text is escaped', () => {
    assert.strictEqual(escapeHtml(`<b>"x" & 'y'</b>`), '&lt;b&gt;&quot;x&quot; &amp; &#39;y&#39;&lt;/b&gt;')
    const html = questionHtml({ ...page, detail: '<img src=x>' })
    assert.ok(!html.includes('<img'))
  })

  test('loads as a data URL that decodes back to the page', () => {
    const url = questionUrl(page)
    assert.ok(url.startsWith('data:text/html;charset=utf-8,'))
    assert.strictEqual(decodeURIComponent(url.slice('data:text/html;charset=utf-8,'.length)), questionHtml(page))
  })

  test('reads the answer off the button’s navigation', () => {
    assert.strictEqual(answerFrom(`${ANSWER_ORIGIN}/?answer=0`, 2), 0)
    assert.strictEqual(answerFrom(`${ANSWER_ORIGIN}/?answer=1`, 2), 1)
  })

  test('anything else is no answer', () => {
    assert.strictEqual(answerFrom(`${ANSWER_ORIGIN}/?answer=2`, 2), undefined)
    assert.strictEqual(answerFrom(`${ANSWER_ORIGIN}/?answer=-1`, 2), undefined)
    assert.strictEqual(answerFrom(`${ANSWER_ORIGIN}/?answer=1e0`, 2), undefined)
    assert.strictEqual(answerFrom(`${ANSWER_ORIGIN}/`, 2), undefined)
    assert.strictEqual(answerFrom('https://example.com/?answer=0', 2), undefined)
    assert.strictEqual(answerFrom('not a url', 2), undefined)
  })
})
