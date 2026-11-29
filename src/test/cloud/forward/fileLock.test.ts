import * as assert from 'assert'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { withFileLock, withFileLockAsync, isLockContention } from '../../../cloud/forward/fileLock'

suite('cloud/forward/fileLock', () => {
  let dir: string
  let target: string

  setup(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'al-filelock-'))
    target = path.join(dir, 'target.txt')
  })

  teardown(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  test('runs fn and returns its value', () => {
    const result = withFileLock(target, () => 42)
    assert.strictEqual(result, 42)
  })

  test('releases the lock file after fn returns', () => {
    withFileLock(target, () => 'ok')
    assert.strictEqual(fs.existsSync(`${target}.lock`), false)
  })

  test('releases the lock even when fn throws', () => {
    assert.throws(() => withFileLock(target, () => { throw new Error('boom') }), /boom/)
    assert.strictEqual(fs.existsSync(`${target}.lock`), false)
  })

  test('a synchronous timeout never runs unlocked or removes the holder lock', () => {
    withFileLock(target, () => {
      let ran = false
      assert.throws(() => withFileLock(target, () => { ran = true }, { timeoutMs: 0 }), /lock.*timed out/i)
      assert.strictEqual(ran, false)
      assert.strictEqual(fs.readFileSync(`${target}.lock`, 'utf8'), String(process.pid))
    })
    assert.strictEqual(fs.existsSync(`${target}.lock`), false)
  })

  test('an asynchronous timeout never enters a concurrent token refresh', async () => {
    await withFileLockAsync(target, async () => {
      let ran = false
      await assert.rejects(withFileLockAsync(target, async () => { ran = true }, { timeoutMs: 0 }), /lock.*timed out/i)
      assert.strictEqual(ran, false)
      assert.strictEqual(fs.readFileSync(`${target}.lock`, 'utf8'), String(process.pid))
    })
    assert.strictEqual(fs.existsSync(`${target}.lock`), false)
  })

  test('an old lock whose process is still alive is not stolen', async () => {
    const lockPath = `${target}.lock`
    fs.writeFileSync(lockPath, String(process.pid))
    const oldTime = new Date(Date.now() - 60_000)
    fs.utimesSync(lockPath, oldTime, oldTime)
    assert.throws(() => withFileLock(target, () => assert.fail('entered live lock'), { timeoutMs: 0 }), /lock.*timed out/i)
    await assert.rejects(withFileLockAsync(target, async () => assert.fail('entered live lock'), { timeoutMs: 0 }), /lock.*timed out/i)
    assert.strictEqual(fs.readFileSync(lockPath, 'utf8'), String(process.pid))
  })

  test('a stale lock (older than the abandonment window) is stolen rather than waited out', () => {
    const lockPath = `${target}.lock`
    fs.writeFileSync(lockPath, '999999') // a pid that can't be this test process
    const oldTime = new Date(Date.now() - 60_000) // well past the 30s staleness window
    fs.utimesSync(lockPath, oldTime, oldTime)

    const start = Date.now()
    const result = withFileLock(target, () => 'acquired')
    const elapsedMs = Date.now() - start

    assert.strictEqual(result, 'acquired')
    assert.ok(elapsedMs < 1_000, `stale lock should be stolen quickly, took ${elapsedMs}ms`)
  })

  test('sequential calls on the same path each succeed', () => {
    for (let i = 0; i < 5; i++) {
      assert.strictEqual(withFileLock(target, () => i), i)
    }
    assert.strictEqual(fs.existsSync(`${target}.lock`), false)
  })

  test('isLockContention: EEXIST everywhere; EPERM/EACCES/EBUSY only on Windows (delete-pending lock file)', () => {
    for (const platform of ['win32', 'linux', 'darwin'] as NodeJS.Platform[]) {
      assert.strictEqual(isLockContention('EEXIST', platform), true, platform)
      assert.strictEqual(isLockContention('ENOENT', platform), false, platform)
      assert.strictEqual(isLockContention(undefined, platform), false, platform)
    }
    for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
      assert.strictEqual(isLockContention(code, 'win32'), true, code)
      assert.strictEqual(isLockContention(code, 'linux'), false, `${code} is a real error off Windows`)
    }
  })

  test('withFileLockAsync retries (rather than throws on) a Windows delete-pending EPERM, like withFileLock', async () => {
    // The real module object — `import * as fs` gives a read-only namespace view of it, which
    // fileLock.ts reads through, so patching the module itself is what it sees.
    const nodeFs = require('fs') as { openSync: typeof fs.openSync }
    const realOpenSync = nodeFs.openSync
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    let failures = 0
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
    nodeFs.openSync = ((...args: Parameters<typeof fs.openSync>) => {
      if (args[0] === `${target}.lock` && failures < 2) {
        failures++
        throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })
      }
      return realOpenSync(...args)
    }) as typeof fs.openSync
    try {
      assert.strictEqual(await withFileLockAsync(target, async () => 'ran'), 'ran')
      assert.strictEqual(failures, 2)
      assert.strictEqual(fs.existsSync(`${target}.lock`), false)
    } finally {
      nodeFs.openSync = realOpenSync
      Object.defineProperty(process, 'platform', platform)
    }
  })
})
