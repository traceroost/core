import * as assert from 'assert'
import { LOGIN_OFFER, shouldOfferLaunchAtLogin, type LoginOfferInput } from './loginOffer'
import { parsePrefs } from './prefs'

const firstRun: LoginOfferInput = {
  answered: undefined,
  launchAtLoginOn: false,
  launchedAtLogin: false,
  isPackaged: true,
  ownsRunningCollector: true,
  runningFromDiskImage: false,
  windowShown: true,
}

suite('loginOffer: asking once to keep collecting after a restart', () => {
  test('asked on a packaged app running its own collector with Launch at Login off', () => {
    assert.strictEqual(shouldOfferLaunchAtLogin(firstRun), true)
  })

  test('asked once: never again after either answer', () => {
    assert.strictEqual(shouldOfferLaunchAtLogin({ ...firstRun, answered: 'enabled' }), false)
    assert.strictEqual(shouldOfferLaunchAtLogin({ ...firstRun, answered: 'declined' }), false)
  })

  test('not asked when Launch at Login is already on, or on a login launch', () => {
    assert.strictEqual(shouldOfferLaunchAtLogin({ ...firstRun, launchAtLoginOn: true }), false)
    assert.strictEqual(shouldOfferLaunchAtLogin({ ...firstRun, launchedAtLogin: true }), false)
  })

  test('not asked when attached to another collector, or with none running', () => {
    assert.strictEqual(shouldOfferLaunchAtLogin({ ...firstRun, ownsRunningCollector: false }), false)
  })

  test('not asked from a disk image, nor in development', () => {
    assert.strictEqual(shouldOfferLaunchAtLogin({ ...firstRun, runningFromDiskImage: true }), false)
    assert.strictEqual(shouldOfferLaunchAtLogin({ ...firstRun, isPackaged: false }), false)
  })

  test('not asked without the dashboard window on screen, so it can be attached to it', () => {
    assert.strictEqual(shouldOfferLaunchAtLogin({ ...firstRun, windowShown: false }), false)
  })

  test('the answer is remembered in prefs, and anything else is dropped', () => {
    assert.deepStrictEqual(parsePrefs('{"launchAtLoginOffer":"enabled"}'), { launchAtLoginOffer: 'enabled' })
    assert.deepStrictEqual(parsePrefs('{"launchAtLoginOffer":"declined"}'), { launchAtLoginOffer: 'declined' })
    assert.deepStrictEqual(parsePrefs('{"launchAtLoginOffer":"later"}'), {})
  })

  test('the question has no em dash (the repo writing rule)', () => {
    assert.ok(!`${LOGIN_OFFER.message} ${LOGIN_OFFER.detail} ${LOGIN_OFFER.buttons.join(' ')}`.includes('\u2014'))
  })
})
