import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { request } from 'node:http'
import { createJournal, disconnect, inspect, investigate, replay, receipt, scenarios } from '@qubi-protocol/007x'
import app, { auditLimit, createApp } from '../dist/index.js'
import { checkDiagnosis } from '../scripts/check-diagnosis.mjs'
import archive from '../src/v14.json' with { type: 'json' }
import pairs from '../docs/diagnosis.json' with { type: 'json' }

async function listen(instance) {
  const server = instance.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    origin: 'http://127.0.0.1:' + server.address().port,
    close: () => {
      server.close()
      server.closeAllConnections()
    },
  }
}

let server
before(async () => { server = await listen(app) })
after(() => server?.close())

function sha256(journal) {
  return createHash('sha256').update(JSON.stringify(journal)).digest('hex')
}

async function api(path, params, expected = 200, base = server.origin) {
  const response = await fetch(base + path, params)
  const data = await response.json()
  assert.equal(response.status, expected, JSON.stringify(data))
  assert.match(data.requestId, /^[\da-f-]{36}$/)
  assert.equal(response.headers.get('x-request-id'), data.requestId)
  assert.equal(response.headers.get('access-control-allow-origin'), '*')
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(response.headers.has('x-powered-by'), false)
  if (expected === 200) assert.equal(data.mode, 'simulation')
  return { data, headers: response.headers }
}

function post(body, extraHeaders = {}) {
  return { method: 'POST', headers: { 'content-type': 'application/json', ...extraHeaders }, body }
}

test('docs, OpenAPI and engine readiness represent the actual routes', async () => {
  const index = await fetch(server.origin)
  assert.match(index.headers.get('content-type'), /text\/html/)
  const html = await index.text()
  const schema = await (await fetch(server.origin + '/openapi.json')).json()
  assert.equal(schema.openapi, '3.1.0')
  for (const url of ['/health', '/v1/scenarios', '/v1/replay/{id}', '/v1/inspect', '/v1/qubi', '/v1/incidents', '/v1/diagnose', '/v1/proofs/v14']) {
    assert.ok(schema.paths[url])
    assert.ok(html.includes(url.replace('{id}', 'million')))
  }
  assert.equal(schema.paths['/v1/incidents'].post.responses[200].content['application/json'].schema.$ref,
    '#/components/schemas/Incident')
  assert.ok(schema.paths['/v1/incidents'].post.responses[429].headers['Retry-After'])
  assert.ok(schema.paths['/v1/incidents'].post.responses[503])
  assert.equal(schema.paths['/v1/diagnose'].post.responses[200].content['application/json'].schema.$ref,
    '#/components/schemas/PlainIncident')
  assert.equal(schema.paths['/v1/diagnose'].post.responses[429], undefined)
  assert.equal(schema.paths['/v1/diagnose'].post.responses[503], undefined)
  const { data } = await api('/health')
  assert.equal(data.status, 'ok')
  assert.equal(data.engine, 'rust-wasm')
  const listing = (await api('/v1/scenarios')).data
  assert.deepEqual(listing.scenarios, scenarios)
  assert.notEqual(listing.requestId, data.requestId)
})

test('V14 result exposes only archived statements and pins both native verification outcomes', async () => {
  const response = await fetch(server.origin + '/v1/proofs/v14')
  assert.equal(response.status, 200)
  const { requestId, mode, ...result } = await response.json()
  assert.equal(response.headers.get('x-request-id'), requestId)
  assert.equal(mode, 'archive')
  assert.deepEqual(result, archive)
  assert.equal(result.scope, 'archived-qubi-v14')
  assert.equal(result.incidentReportSha256, null)
  assert.equal(result.revision, '1dfb060e777ef41011745008b9a9222dc17c20a6')
  for (const value of [...Object.values(result.verifier), ...Object.values(result.input), ...Object.values(result.guest)]) {
    assert.match(value, /^[0-9a-f]{64}$/)
  }
  assert.notEqual(result.input.primaryJsonSha256, result.input.alternateJsonSha256)
  for (const receipt of [result.grouped, result.generic]) {
    assert.equal(receipt.accepted_primary, true)
    assert.equal(receipt.rejected_alternate, true)
    assert.match(receipt.receiptSha256, /^[0-9a-f]{64}$/)
    assert.match(receipt.proofSha256, /^[0-9a-f]{64}$/)
  }
  await api('/v1/proofs/v14?sha256=unrelated', undefined, 400)
  await api('/v1/proofs/v14', post('{}'), 405)
})

test('only a preview deployment can lower the production audit budget', () => {
  assert.equal(auditLimit({ VERCEL_ENV: 'preview', AUDIT_LIMIT: '3' }), 3)
  assert.equal(auditLimit({ VERCEL_ENV: 'production', AUDIT_LIMIT: '3' }), 60)
  for (const AUDIT_LIMIT of ['-1', '0', '61', '1.5', 'NaN']) {
    assert.equal(auditLimit({ VERCEL_ENV: 'preview', AUDIT_LIMIT }), 60)
  }
})

for (const step of [7, 8]) {
  test('plain diagnosis preserves cause, receipt status and digest through 429 and 503 at step ' + step,
    async () => {
      const live = await checkDiagnosis(step)
      if (step === 8) {
        // Keep the checked-in examples reproducible as the SDK evolves.
        const reference = live.limited.diagnosis.body
        for (const result of [pairs.limited.sealed, pairs.limited.diagnosis, pairs.unavailable.diagnosis]) {
          assert.deepEqual(result.body.report, reference.report)
          assert.equal(result.body.sha256, reference.sha256)
        }
        assert.equal(pairs.limited.throttled.status, 429)
        assert.ok(Number(pairs.limited.throttled.retryAfter) > 0)
        assert.equal(pairs.unavailable.failed.status, 503)
      }
    })
}

test('preflight permits JSON POST without enabling credentials', async () => {
  const response = await fetch(server.origin + '/v1/qubi', {
    method: 'OPTIONS', headers: {
      origin: 'https://example.org', 'access-control-request-method': 'POST',
      'access-control-request-headers': 'content-type',
    },
  })
  assert.equal(response.status, 204)
  assert.equal(response.headers.get('access-control-allow-origin'), '*')
  assert.equal(response.headers.has('access-control-allow-credentials'), false)
  assert.match(response.headers.get('access-control-allow-methods'), /POST/)
  assert.match(response.headers.get('access-control-allow-headers'), /Content-Type/)
})

for (const { id } of scenarios) {
  test(id + ' replay, step scrubbing and POST inspection agree with the vendored SDK', async () => {
    const journal = replay(id)
    const full = (await api('/v1/replay/' + id)).data
    assert.equal(full.sha256, sha256(journal))
    assert.deepEqual(full.receipt, receipt(journal))
    for (let step = 1; step <= journal.events.length; step++) {
      const { data } = await api('/v1/replay/' + id + '?step=' + step)
      const submitted = (await api('/v1/inspect?step=' + step, post(JSON.stringify(journal, null, 2)))).data
      assert.deepEqual(data.decision, inspect(journal, step))
      assert.equal(data.submissions, 1)
      assert.equal(data.eventCount, step)
      assert.deepEqual(data.journal.events, journal.events.slice(0, step))
      assert.equal(data.sha256, sha256(data.journal))
      assert.deepEqual(data.receipt, receipt(journal, step))
      assert.deepEqual({ ...submitted, requestId: data.requestId }, data)
    }
  })
}

test('full evidence is validated, including events after a selected prefix', async () => {
  const stale = replay('refund')
  stale.events.at(-1).failure.recovery.settledAmount = '1'
  const { data } = await api('/v1/inspect?step=2', post(JSON.stringify(stale)), 422)
  assert.equal(data.error.code, 'INVALID_JOURNAL')
  const partial = disconnect(createJournal('retry'))
  const ordered = Object.fromEntries(Object.entries(partial).reverse())
  const result = (await api('/v1/inspect', post(JSON.stringify(ordered)))).data
  assert.equal(result.sha256, sha256(partial))
  assert.equal(result.decision.action, 'reconnect')
  assert.equal(result.receipt, null)
})

test('qubi seals a valid reconstructed journal using fresh keys and reports no secrets', async () => {
  const journal = replay('refund')
  const body = post(JSON.stringify(journal, null, 2))
  const first = (await api('/v1/qubi', body)).data
  assert.equal(first.qubiVersion, '0.1.2')
  assert.deepEqual(first.algorithms, { signature: 'ML-DSA-65', encapsulation: 'ML-KEM-768' })
  assert.equal(first.verified, true)
  assert.equal(first.tamperRejected, true)
  assert.equal(first.sha256, sha256(journal))
  assert.equal(first.plaintextBytes, Buffer.byteLength(JSON.stringify(journal)))
  assert.ok(first.sealedBytes > first.plaintextBytes)
  assert.match(first.acceptedDigest, /^[a-f0-9]{96}$/)
  assert.deepEqual(Object.keys(first).sort(), [
    'acceptedDigest', 'algorithms', 'mode', 'plaintextBytes', 'qubiVersion', 'requestId', 'sealedBytes', 'sha256', 'tamperRejected', 'verified',
  ])
  const second = (await api('/v1/qubi', body)).data
  assert.equal(second.sha256, first.sha256)
  assert.notEqual(second.acceptedDigest, first.acceptedDigest)
})

test('the incident digest and qubi audit cover the complete SDK report at the supplied step', async () => {
  const retry = replay('retry')
  for (const journal of [
    createJournal('million'), disconnect(createJournal('million')),
    { ...retry, events: retry.events.slice(0, 7) }, retry, replay('refund'),
  ]) {
    const unordered = Object.fromEntries(Object.entries(journal).reverse())
    const { data } = await api('/v1/incidents', post(JSON.stringify(unordered, null, 2)))
    const report = investigate(journal)
    assert.deepEqual(Object.keys(data).sort(), ['audit', 'mode', 'report', 'requestId', 'sha256'])
    assert.deepEqual(data.report, report)
    assert.equal(data.sha256, sha256(report))
    assert.notEqual(data.sha256, sha256(report.journal))
    assert.deepEqual(Object.keys(data.audit).sort(), [
      'acceptedDigest', 'algorithms', 'plaintextBytes', 'qubiVersion', 'sealedBytes', 'tamperRejected', 'verified',
    ])
    assert.equal(data.audit.plaintextBytes, Buffer.byteLength(JSON.stringify(report)))
    assert.ok(data.audit.sealedBytes > data.audit.plaintextBytes)
    assert.equal(data.audit.verified, true)
    assert.equal(data.audit.tamperRejected, true)
    assert.match(data.audit.acceptedDigest, /^[a-f0-9]{96}$/)
    assert.deepEqual(data.audit.algorithms, { signature: 'ML-DSA-65', encapsulation: 'ML-KEM-768' })
  }
})

test('incident logs expose only the request envelope and a bounded diagnosis summary', async t => {
  const logs = []
  const instance = await listen(createApp(5000, 60, line => logs.push(JSON.parse(line))))
  t.after(instance.close)
  const { data } = await api('/v1/incidents', post(JSON.stringify(replay('retry'))), 200, instance.origin)
  assert.equal(data.report.diagnosis.evidenceStep, 7)
  assert.equal(data.report.decision.state, 'delivered')
  const line = logs.find(entry => entry.requestId === data.requestId)
  assert.ok(line.elapsedMs >= 0)
  assert.deepEqual(line, {
    event: 'request', requestId: data.requestId, operation: 'incidents', status: 200, elapsedMs: line.elapsedMs,
    revision: process.env.VERCEL_GIT_COMMIT_SHA || process.env.RELEASE_COMMIT || 'development',
    scenario: 'retry', state: 'delivered', steps: 8, diagnosis: 'destination_gas',
  })
})

test('both audit routes share one per-instance budget and reject forged input before counting', async t => {
  for (const [first, second] of [['/v1/incidents', '/v1/qubi'], ['/v1/qubi', '/v1/incidents']]) {
    const limited = await listen(createApp(5000, 1))
    t.after(limited.close)
    const journal = replay('refund')
    const body = post(JSON.stringify(journal))
    journal.events.at(-1).failure.recovery.settledAmount = '1'
    await api('/v1/incidents', post(JSON.stringify(journal)), 422, limited.origin)
    await api(first, body, 200, limited.origin)
    const { data, headers } = await api(second, body, 429, limited.origin)
    assert.equal(data.error.code, 'RATE_LIMITED')
    assert.ok(Number(headers.get('retry-after')) > 0 && Number(headers.get('retry-after')) <= 60)
    await api('/v1/inspect', body, 200, limited.origin)
  }
})

test('only valid qubi requests consume the per-instance audit budget', async t => {
  const limited = await listen(createApp(5000, 1))
  t.after(limited.close)
  const journal = createJournal('million')
  const body = post(JSON.stringify(journal))
  const forged = post(JSON.stringify({ ...journal, quoteId: 'wrong' }))
  await api('/v1/qubi', forged, 422, limited.origin)
  await api('/v1/qubi', body, 200, limited.origin)
  const { data, headers } = await api('/v1/qubi', body, 429, limited.origin)
  assert.equal(data.error.code, 'RATE_LIMITED')
  assert.ok(Number(headers.get('retry-after')) > 0 && Number(headers.get('retry-after')) <= 60)
  await api('/v1/inspect', body, 200, limited.origin)
})

test('wrong methods, malformed identifiers and unexpected query fields give stable errors', async () => {
  for (const [url, method, status, code] of [
    ['/unknown', 'GET', 404, 'NOT_FOUND'],
    ['/health', 'PUT', 405, 'METHOD_NOT_ALLOWED'],
    ['/v1/inspect', 'GET', 405, 'METHOD_NOT_ALLOWED'],
    ['/v1/qubi', 'GET', 405, 'METHOD_NOT_ALLOWED'],
    ['/v1/incidents', 'GET', 405, 'METHOD_NOT_ALLOWED'],
    ['/v1/diagnose', 'GET', 405, 'METHOD_NOT_ALLOWED'],
    ['/v1/replay/prototype', 'GET', 404, 'SCENARIO_NOT_FOUND'],
    ['/v1/replay/%zz', 'GET', 400, 'INVALID_REQUEST'],
    ['/v1/qubi?step=1', 'POST', 400, 'INVALID_QUERY'],
    ['/v1/incidents?step=7', 'POST', 400, 'INVALID_QUERY'],
    ['/v1/diagnose?step=7', 'POST', 400, 'INVALID_QUERY'],
    ['/v1/replay/million?url=https://example.org', 'GET', 400, 'INVALID_QUERY'],
  ]) {
    const { data } = await api(url, { method }, status)
    assert.equal(data.error.code, code)
  }
  for (const value of ['0', '-1', '1.1', '3e0', '9', '2&step=3', '01', '']) {
    const { data } = await api('/v1/replay/million?step=' + value, {}, 400)
    assert.equal(data.error.code, 'INVALID_STEP')
  }
})

test('JSON validation and limits apply to all POST routes without reflecting the input', async () => {
  for (const route of ['/v1/inspect', '/v1/qubi', '/v1/incidents', '/v1/diagnose']) {
    for (const [params, status, code] of [
      [post(''), 400, 'INVALID_JSON'],
      [post('secret-example'), 400, 'INVALID_JSON'],
      [post(Buffer.from([255, 254])), 400, 'INVALID_JSON'],
      [post('{}'), 422, 'INVALID_JOURNAL'],
      [post('null'), 422, 'INVALID_JOURNAL'],
      [post('{"version":1,"scenario":"secret-example"}'), 422, 'INVALID_JOURNAL'],
      [post('x'.repeat(65_537)), 413, 'PAYLOAD_TOO_LARGE'],
      [post('{}', { 'content-type': 'text/plain' }), 415, 'UNSUPPORTED_MEDIA_TYPE'],
      [post('{}', { 'content-encoding': 'gzip' }), 415, 'UNSUPPORTED_MEDIA_TYPE'],
    ]) {
      const { data } = await api(route, params, status)
      assert.equal(data.error.code, code)
      assert.doesNotMatch(JSON.stringify(data), /secret-example/)
    }
  }
})

test('an unfinished request body times out with a structured response', { timeout: 3000 }, async t => {
  const slow = await listen(createApp(30))
  t.after(slow.close)
  const req = request(slow.origin + '/v1/inspect', {
    method: 'POST', headers: { 'content-type': 'application/json', 'content-length': '100' },
  })
  t.after(() => req.destroy())
  req.write('{')
  const [response] = await once(req, 'response')
  let body = ''
  for await (const chunk of response) body += chunk.toString()
  assert.equal(response.statusCode, 408)
  assert.equal(JSON.parse(body).error.code, 'REQUEST_TIMEOUT')
})

test('completed request telemetry correlates a retry without recording the journal or URL', async () => {
  const logs = []
  const instance = await listen(createApp(5000, 60, line => logs.push(JSON.parse(line))))
  try {
    const {data} = await api('/v1/inspect?step=7', post(JSON.stringify(replay('retry'))), 200, instance.origin)
    const line = logs.find(entry => entry.requestId === data.requestId)
    assert.equal(line.operation, 'inspect')
    assert.equal(line.status, 200)
    assert.equal(line.state, 'retrying')
    assert.equal(line.steps, 7)
    assert.ok(line.elapsedMs >= 0)
    assert.doesNotMatch(JSON.stringify(line), /step=|0x|quoteId|originTxHash|transactions/)
  } finally { instance.close() }
})

test('failed retry stops polling and gives the provider reference instead of the HTTP ID', async () => {
  const {data} = await api('/v1/recovery/failed')
  assert.deepEqual([data.decision.state,data.decision.action,data.decision.terminal,data.polling], ['failed','support',true,false])
  assert.equal(data.decision.zid, 'sim-007x-arb-01')
  assert.equal(data.decision.bridge, 'arbitrum_bridge')
  assert.equal(data.receipt, null)
  assert.equal(data.decision.submissions, 1)
  assert.match(data.walletText, /Do not send again.*0x support.*sim-007x-arb-01/)
  assert.ok(!data.walletText.includes(data.requestId))
  const again = (await api('/v1/recovery/failed')).data
  assert.notEqual(again.requestId, data.requestId)
  assert.equal(again.sha256,data.sha256)
})

test('every published recovery answer agrees with the SDK, submission count and digest', async () => {
  const schema = await (await fetch(server.origin + '/openapi.json')).json()
  const ids = schema.paths['/v1/recovery/{id}'].get.parameters[0].schema.enum
  assert.equal(ids.length,10)
  const expected = {
    failed: ['failed','support',true,false],
    'refund-incomplete': ['review','review',false,false],
    stargate: ['retrying','poll',false,false],
    xbridge: ['support','support',false,false],
    ambiguous: ['review','review',false,false],
    delivered: ['delivered','done',true,true],
    destination: ['delivered','done',true,true],
    unrelated: ['review','review',false,false],
    contradictory: ['review','review',false,false],
    'provider-only': ['review','review',false,false],
  }
  for (const id of ids) {
    const {data} = await api('/v1/recovery/'+id)
    const {requestId, mode, sha256: digest, ...report} = data
    const {decision:d,receipt:r} = report
    assert.equal(mode,'simulation')
    assert.equal(report.id,id)
    assert.equal(digest,sha256(report))
    assert.equal(report.polling,id==='stargate'||id==='xbridge')
    assert.equal(d.submissions,1)
    assert.deepEqual([d.state,d.action,d.terminal,Boolean(r)],expected[id],id)
    if (r) {
      assert.equal(r.txHash, '0x'+'b703'.repeat(16))
      assert.equal(r.amount,'250000')
    }
    if(id==='stargate') assert.match(report.walletText,/0x is retrying/)
    else assert.doesNotMatch(report.walletText,/0x is retrying/)
    if(id==='xbridge') assert.match(report.walletText,/0x support.*sim-007x-xbridge-02/)
    if(id==='delivered'||id==='stargate') assert.deepEqual(d,inspect(replay('retry'),id==='delivered'?8:7))
  }
  await api('/v1/recovery/unknown',undefined,404)
  await api('/v1/recovery/failed?step=7',undefined,400)
  await api('/v1/recovery/failed',{method:'POST'},405)
})

test('xBridge separates guidance from observation, preserves one reference and stops at either terminal outcome', async () => {
  const path = '/v1/recovery/xbridge'
  const zid = 'sim-007x-xbridge-02'
  for (const ending of ['', '', '', '?outcome=delivered', '?outcome=failed']) {
    const { data: { requestId, mode, sha256: hash, ...sample } } = await api(path + ending)
    const expected = ending.slice('?outcome='.length) || 'support'
    assert.equal(sha256(sample), hash)
    assert.equal(sample.decision.state, expected)
    assert.equal(sample.decision.zid, zid)
    assert.equal(sample.decision.submissions, 1)
    assert.equal(sample.decision.terminal, Boolean(ending))
    assert.equal(sample.polling, !ending)
    if (expected === 'delivered') {
      assert.match(sample.decision.reason, /receipt and ERC-20 Transfer/)
      assert.equal(sample.receipt.txHash, '0x' + 'b703'.repeat(16))
    } else {
      assert.equal(sample.receipt, null)
      assert.equal(sample.decision.action, 'support')
      assert.match(sample.walletText, /Do not send again.*sim-007x-xbridge-02/)
    }
  }
  for (const bad of ['?outcome=other', '?outcome=failed&outcome=delivered', '?step=7']) {
    await api(path + bad, undefined, 400)
  }
  await api('/v1/recovery/failed?outcome=delivered', undefined, 400)
})

test('health exposes the release identity and actual loaded engine for request correlation', async () => {
  const { release } = (await api('/health')).data
  const { readFile } = await import('node:fs/promises')
  const raw = await readFile(new URL('../vendor/manifest.json', import.meta.url))
  const expected = JSON.parse(raw)
  assert.equal(release.source, expected.source)
  assert.equal(release.tag, expected.tag)
  assert.equal(release.manifestSha256, createHash('sha256').update(raw).digest('hex'))
  assert.equal(release.wasmSha256, expected.sha256['recovery.wasm'])
  assert.equal((await api('/v1/recovery/failed')).headers.get('x-007x-revision'), release.revision)
})
