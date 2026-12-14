import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { parseCookie, previewUrl, measure, summarize } from '../scripts/measure-staging.mjs'

const preview = 'https://007x-backend-abc123-ais-projects-dc9b3903.vercel.app'

test('the staging client refuses aliases, redirects, production and unrecognized deployment URLs', async () => {
  for (const origin of ['https://007x-backend.vercel.app', 'http://localhost', preview + '.example.org',
    preview + '/path', preview + '?token=x', preview.replace('https:', 'http:')]) {
    assert.throws(() => previewUrl(origin))
  }
  let calls = 0
  await assert.rejects(measure(preview, async (url, options) => {
    calls++
    assert.equal(url, preview + '/health')
    assert.equal(options.redirect, 'error')
    const requestId = 'a'.repeat(36)
    return Response.json({ requestId, service: '007x-backend', status: 'ok', release: { environment: 'production' } },
      { headers: { 'x-request-id': requestId } })
  }), /preview/)
  assert.equal(calls, 1)
  assert.equal(parseCookie('HTTP/2 307\r\nSet-Cookie: testing=123; HttpOnly; Secure\r\n'), 'testing=123')
  assert.throws(() => parseCookie('HTTP/2 401'))
})

test('a fast rejection cannot improve a successful operation percentile or hide a missed budget', () => {
  const ok = Array.from({ length: 20 }, (_, index) => ({ elapsedMs: index + 1, outcome: 'ok' }))
  const rows = [...ok, { elapsedMs: 1, outcome: 'throttled' }, { elapsedMs: 1000, outcome: 'error' }]
  const result = summarize(rows, 19)
  assert.deepEqual([result.p50Ms, result.p95Ms, result.throttles, result.errors], [10, 19, 1, 1])
  assert.equal(result.errorRate, 1 / 22)
  assert.equal(result.passed, false)
  assert.equal(summarize(ok, 18).passed, false)
  assert.equal(summarize(ok, 19).passed, true)
  assert.equal(summarize(ok, 19, true).passed, false)
})

test('loopback drill checks concurrent diagnosis after audit exhaustion and keeps credentials out of output', async () => {
  // This test process has its own isolated preview metadata. No requests leave loopback.
  process.env.VERCEL_ENV = 'preview'
  process.env.VERCEL_REGION = 'iad1'
  process.env.VERCEL_GIT_COMMIT_SHA = 'e'.repeat(40)
  const { createApp } = await import('../dist/index.js')
  const listener = createApp(5000, 10, () => {}).listen(0, '127.0.0.1')
  await once(listener, 'listening')
  try {
    const local = 'http://127.0.0.1:' + listener.address().port
    let calls = 0
    const result = await measure(preview, (url, options) => {
      calls++
      return fetch(local + new URL(url).pathname, options)
    }, { cookie: 'test=do-not-log' })
    assert.equal(calls, 80)
    assert.equal(result.consistent, true)
    assert.equal(result.paired, true)
    assert.equal(result.phases.audit.summary.successes, 10)
    assert.equal(result.phases.probes.summary.throttles, 8)
    assert.equal(result.phases.mixed.summary.successes, 20)
    assert.equal(result.evidence.throttle.status, 429)
    assert.ok(result.evidence.throttle.retryAfterSeconds > 0)
    assert.ok(result.evidence.afterThrottle.startedMs >= result.evidence.throttle.receivedMs)
    assert.equal(result.evidence.afterThrottle.report.diagnosis.code, 'destination_gas')
    assert.equal(result.evidence.afterThrottle.reportSha256, result.evidence.sealed.reportSha256)
    assert.doesNotMatch(JSON.stringify(result), /do-not-log/)
  } finally {
    listener.close()
    listener.closeAllConnections()
  }
})
