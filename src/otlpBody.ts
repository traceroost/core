import * as zlib from 'zlib'

/** Thrown when a decompressed OTLP body would be larger than the receiver accepts. */
export class OtlpBodyTooLargeError extends Error {}

/**
 * An OTLP/HTTP request body as text, decompressed per its Content-Encoding. OTLP exporters gzip
 * when told to (`OTEL_EXPORTER_OTLP_COMPRESSION=gzip`, or an SDK's own compression option), and
 * the spec has receivers accept it. `deflate` is accepted too; `identity` or no header is the body
 * as sent. Any other encoding comes back undecoded, so it fails to parse like any other unreadable
 * body (a 400). A corrupt gzip or deflate stream throws; a stream that inflates past `maxBytes` throws
 * OtlpBodyTooLargeError, so a small compressed body can't expand into an unbounded one.
 */
export function decodeOtlpBody(raw: Buffer, contentEncoding: string | string[] | undefined, maxBytes: number): string {
  const encoding = (Array.isArray(contentEncoding) ? contentEncoding.join(',') : contentEncoding ?? '').trim().toLowerCase()
  const inflate = encoding === 'gzip' || encoding === 'x-gzip' ? zlib.gunzipSync
    : encoding === 'deflate' ? zlib.inflateSync
    : null
  if (!inflate) return raw.toString('utf-8')
  try {
    return inflate(raw, { maxOutputLength: maxBytes }).toString('utf-8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE' || err instanceof RangeError) {
      throw new OtlpBodyTooLargeError(`decompressed body is over ${maxBytes} bytes`)
    }
    throw err
  }
}
