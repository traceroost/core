import * as assert from 'assert'
import { resultsRepos } from '../../../media/src/resultsRepos'

suite('ResultsStrip: which repos to ask', () => {
  test('the open folder when there is one', () => {
    assert.deepStrictEqual(resultsRepos(['/a', '/b'], '/c'), ['/c'])
  })
  test('otherwise the busiest repos first, skipping traces with no repo', () => {
    assert.deepStrictEqual(resultsRepos(['/a', '/b', '/b', '', '/c', '/b', '/c'], null), ['/b', '/c', '/a'])
  })
})
