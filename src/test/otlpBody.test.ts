import * as assert from 'assert'
import * as zlib from 'zlib'
import { decodeOtlpBody, OtlpBodyTooLargeError } from '../otlpBody'

suite('decodeOtlpBody', () => {
  const json = '{"resourceSpans":[]}'

  test('no Content-Encoding, or identity: the body as sent', () => {
    assert.strictEqual(decodeOtlpBody(Buffer.from(json), undefined, 1024), json)
    assert.strictEqual(decodeOtlpBody(Buffer.from(json), 'identity', 1024), json)
  })

  test('gzip (any case, x-gzip too) and deflate are decompressed', () => {
    assert.strictEqual(decodeOtlpBody(zlib.gzipSync(json), 'gzip', 1024), json)
    assert.strictEqual(decodeOtlpBody(zlib.gzipSync(json), ' GZIP ', 1024), json)
    assert.strictEqual(decodeOtlpBody(zlib.gzipSync(json), 'x-gzip', 1024), json)
    assert.strictEqual(decodeOtlpBody(zlib.deflateSync(json), 'deflate', 1024), json)
  })

  test('an encoding it does not know comes back undecoded', () => {
    assert.strictEqual(decodeOtlpBody(Buffer.from(json), 'br', 1024), json)
  })

  test('a corrupt stream throws', () => {
    assert.throws(() => decodeOtlpBody(Buffer.from('not gzip'), 'gzip', 1024))
    assert.throws(() => decodeOtlpBody(Buffer.from('not gzip'), 'gzip', 1024), (e: unknown) => !(e instanceof OtlpBodyTooLargeError))
  })

  test('a small body that inflates past the limit is refused as too large', () => {
    const bomb = zlib.gzipSync(Buffer.alloc(64 * 1024))
    assert.ok(bomb.length < 1024)
    assert.throws(() => decodeOtlpBody(bomb, 'gzip', 1024), OtlpBodyTooLargeError)
  })
})
