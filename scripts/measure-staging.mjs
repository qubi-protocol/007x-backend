// One fixed preview drill. Never warm the cryptographic route before the measured batch.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { investigate, replay } from '@qubi-protocol/007x'
import pin from '../src/release.lock.json' with { type: 'json' }

const manifest = readFileSync(new URL('../vendor/manifest.json', import.meta.url))
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const hash = value => sha256(JSON.stringify(value))
const journal = replay('retry')
const report = investigate(journal)
const json = JSON.stringify(journal)
const uuid = /^[a-f0-9-]{36}$/i
const ms = n => Math.round(n * 100) / 100
const routes = { replay: '/v1/replay/retry', diagnosis: '/v1/diagnose', audit: '/v1/incidents' }
const budgets = { replay: 1000, diagnosis: 1000, audit: 2000 }

export function previewUrl(input) {
  // Only this project's immutable deployment URLs. The health gate also checks VERCEL_ENV.
  assert.match(input, /^https:\/\/007x-backend-[a-z0-9]+-ais-projects-dc9b3903\.vercel\.app\/?$/,
    'Supply the full 007x-backend deployment URL without credentials, paths or query parameters')
  return new URL(input).origin
}

export function parseCookie(output) {
  // The CLI receives the bypass token. Only the short-lived cookies return here.
  const cookies = [...output.matchAll(/^set-cookie:\s*([^;\s=]+=[^;\s]+)/gim)].map(m => m[1])
  if (!cookies.length) throw Error('No preview cookie. Use VERCEL_AUTOMATION_BYPASS_SECRET instead.')
  return cookies.join('; ')
}

function authorization(origin, cli) {
  const secret = process.env.VERCEL_AUTOMATION_BYPASS_SECRET
  if (secret) return { 'x-vercel-protection-bypass': secret }
  if (!cli) return {}
  const output = execFileSync('npx', [
    '--yes', 'vercel@68.6.0', 'curl', '/health', '--deployment', origin, '--',
    '--silent', '--dump-header', '-', '--output', '/dev/null', '--max-time', '20',
    '--header', 'x-vercel-set-bypass-cookie: true',
  ], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 60000 })
  return { cookie: parseCookie(output) }
}

async function health(request) {
  const response = await request('/health')
  assert.equal(response.status, 200, 'Preview health request failed')
  const { service, status, release, requestId } = await response.json()
  assert.equal(service, '007x-backend')
  assert.equal(status, 'ok')
  assert.match(requestId, uuid)
  assert.equal(response.headers.get('x-request-id'), requestId)
  const { environment, source, tag, manifestSha256, wasmSha256, revision, region } = release
  assert.equal(environment, 'preview')
  assert.match(region, /^[a-z0-9]{3,10}$/)
  assert.match(revision, /^[0-9a-f]{40}$/)
  assert.equal(response.headers.get('x-007x-revision'), revision)
  assert.equal(sha256(manifest), pin.manifestSha256)
  assert.deepEqual({ source, tag, manifestSha256 }, pin)
  assert.equal(wasmSha256, JSON.parse(manifest).sha256['recovery.wasm'])
  return { requestId, release: { environment, source, tag, manifestSha256, wasmSha256, revision, region } }
}

function verify(route, body, status, headers) {
  assert.match(body.requestId, uuid)
  assert.equal(headers.get('x-request-id'), body.requestId)
  if (status === 429 && route === 'audit') {
    assert.equal(body.error.code, 'RATE_LIMITED')
    assert.match(headers.get('retry-after'), /^(?:[1-9]|[1-5][0-9]|60)$/)
    return 'throttled'
  }
  assert.equal(status, 200)
  assert.equal(body.mode, 'simulation')
  if (route === 'replay') {
    assert.deepEqual(body.journal, journal)
    assert.equal(body.sha256, hash(journal))
    assert.equal(body.submissions, 1)
    assert.deepEqual(body.decision, report.decision)
    assert.deepEqual(body.receipt, report.receipt)
  } else {
    assert.deepEqual(body.report, report)
    assert.equal(body.sha256, hash(body.report))
    assert.equal(body.sha256, hash(report))
    if (route === 'audit') {
      assert.equal(body.audit.verified, true)
      assert.equal(body.audit.tamperRejected, true)
      assert.match(body.audit.acceptedDigest, /^[0-9a-f]{96}$/)
    } else assert.equal('audit' in body, false)
  }
  return 'ok'
}

export function summarize(samples, threshold, probe = false) {
  const successes = samples.filter(s => s.outcome === 'ok')
  const throttles = samples.filter(s => s.outcome === 'throttled').length
  const errors = samples.length - successes.length - throttles
  const percentiles = values => {
    const sorted = values.map(s => s.elapsedMs).sort((a, b) => a - b)
    return [50, 95].map(p => sorted[Math.ceil(sorted.length * p / 100) - 1] ?? null)
  }
  const [p50Ms, p95Ms] = percentiles(successes)
  const [allP50Ms, allP95Ms] = percentiles(samples)
  return {
    requests: samples.length, successes: successes.length, errors, errorRate: errors / samples.length,
    throttles, throttleRate: throttles / samples.length, p50Ms, p95Ms, allP50Ms, allP95Ms,
    targetP95Ms: threshold,
    passed: !errors && (probe ? throttles > 0 && allP95Ms <= threshold : !throttles && p95Ms <= threshold),
  }
}

export async function measure(input, transport = fetch, auth = {}) {
  const origin = previewUrl(input)
  const request = (path, post = false) => transport(origin + path, {
    method: post ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(12000),
    headers: { ...auth, ...(post && { 'content-type': 'application/json' }) },
    ...(post && { body: json }),
  })
  const preflight = await health(request)
  const startedAt = new Date().toISOString()
  const zero = performance.now()
  const evidence = {}
  async function sample(route, mixed) {
    const start = performance.now()
    const row = { startedMs: ms(start - zero), outcome: 'error', status: null }
    try {
      const response = await request(routes[route], route !== 'replay')
      row.status = response.status
      const raw = await response.text()
      row.elapsedMs = ms(performance.now() - start)
      const body = JSON.parse(raw)
      assert.equal(response.headers.get('x-007x-revision'), preflight.release.revision)
      row.outcome = verify(route, body, row.status, response.headers)
      row.requestId = body.requestId
      if (row.outcome === 'throttled') {
        row.retryAfterSeconds = Number(response.headers.get('retry-after'))
        if (mixed && !evidence.throttle) {
          evidence.throttle = {
            status: row.status, retryAfterSeconds: row.retryAfterSeconds, requestId: row.requestId,
            errorCode: body.error.code, receivedMs: ms(performance.now() - zero),
          }
        }
      } else if (route === 'audit' && !mixed && !evidence.sealed) {
        evidence.sealed = { status: row.status, requestId: row.requestId, reportSha256: body.sha256,
          batchDigest: body.audit.acceptedDigest, verified: true, tamperRejected: true }
      } else if (route === 'diagnosis' && mixed && evidence.throttle && row.startedMs >= evidence.throttle.receivedMs) {
        evidence.afterThrottle ??= { status: row.status, requestId: row.requestId, reportSha256: body.sha256,
          startedMs: row.startedMs, report: body.report }
      }
    } catch {
      // No arbitrary provider response, error string or credentials enter the public record.
      row.elapsedMs ??= ms(performance.now() - start)
      row.failure = row.status === null ? 'transport' : 'unexpected response'
    }
    return row
  }
  async function batch(route, count, concurrency, mixed = false, reserveLast = false) {
    const samples = []
    let pending = count - Number(reserveLast)
    await Promise.all(Array.from({ length: concurrency }, async () => {
      while (pending-- > 0) samples.push(await sample(route, mixed))
    }))
    return { route: routes[route], concurrency, samples }
  }
  const replay = await batch('replay', 20, 3)
  const plain = await batch('diagnosis', 20, 3)
  const audit = await batch('audit', 10, 2)
  const [probes, mixed] = await Promise.all([
    batch('audit', 8, 2, true), batch('diagnosis', 20, 3, true, true),
  ])
  mixed.samples.push(await sample('diagnosis', true))
  const phases = { replay, plain, audit, probes, mixed }
  for (const [name, group] of Object.entries(phases)) {
    group.samples.sort((a, b) => a.startedMs - b.startedMs)
    const key = Object.keys(routes).find(k => routes[k] === group.route)
    group.summary = summarize(group.samples, budgets[key], name === 'probes')
  }
  const postflight = await health(request).catch(() => null)
  const consistent = isDeepStrictEqual(preflight.release, postflight?.release)
  const paired = Boolean(evidence.sealed && evidence.throttle && evidence.afterThrottle
    && evidence.sealed.reportSha256 === evidence.afterThrottle.reportSha256)
  return {
    origin, startedAt, finishedAt: new Date().toISOString(), node: process.version,
    mode: 'simulation', condition: 'Health checked first. No route warm-up. Instance reuse unknown.',
    release: preflight.release, preflight: preflight.requestId, postflight: postflight?.requestId ?? null,
    consistent, paired, journalSha256: hash(journal), reportSha256: hash(report), evidence, phases,
    passed: consistent && paired && Object.values(phases).every(group => group.summary.passed),
  }
}

if (import.meta.main) {
  try {
    const [input, option, ...rest] = process.argv.slice(2)
    assert.ok(!rest.length && (!option || option === '--vercel'))
    const origin = previewUrl(input)
    const result = await measure(origin, fetch, authorization(origin, option === '--vercel'))
    console.log(JSON.stringify(result, null, 2))
    if (!result.passed) process.exitCode = 1
  } catch {
    console.error('Preview check stopped. Check the deployment URL, preview authorization, health and release pins.')
    process.exitCode = 2
  }
}
