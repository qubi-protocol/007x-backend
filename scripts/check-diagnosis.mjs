// Exercise real HTTP handlers on loopback. Never exhaust a live account's audit budget.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { investigate, replay } from '@qubi-protocol/007x'
import { createApp } from '../dist/index.js'

async function pair(audit, run) {
  const server = createApp(5000, 1, () => {}, audit).listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const origin = 'http://127.0.0.1:' + server.address().port
    return await run(async (route, journal, status) => {
      const response = await fetch(origin + route, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(journal),
      })
      assert.equal(response.status, status)
      const body = await response.json()
      assert.equal(body.requestId, response.headers.get('x-request-id'))
      const retryAfter = response.headers.get('retry-after')
      if (status === 429) assert.ok(Number(retryAfter) > 0 && Number(retryAfter) <= 60)
      else assert.equal(retryAfter, null)
      if (status === 200) {
        const report = investigate(journal)
        assert.deepEqual(body.report, report)
        assert.equal(body.sha256, createHash('sha256').update(JSON.stringify(report)).digest('hex'))
        assert.equal(body.report.diagnosis.code, 'destination_gas')
        assert.equal(body.report.diagnosis.evidenceStep, 7)
        assert.equal(body.report.decision.submissions, 1)
        if (route === '/v1/diagnose') assert.equal('audit' in body, false)
        else assert.equal(body.audit.verified && body.audit.tamperRejected, true)
      }
      return { route, status, retryAfter, body }
    })
  } finally {
    server.close()
    server.closeAllConnections()
  }
}

export async function checkDiagnosis(step) {
  const journal = replay('retry')
  journal.events = journal.events.slice(0, step)
  const limited = await pair(undefined, async post => {
    const baseline = await post('/v1/diagnose', journal, 200)
    const sealed = await post('/v1/incidents', journal, 200)
    const throttled = await post('/v1/incidents', journal, 429)
    assert.equal(throttled.body.error.code, 'RATE_LIMITED')
    const diagnosis = await post('/v1/diagnose', journal, 200)
    assert.equal(baseline.body.sha256, sealed.body.sha256)
    assert.equal(diagnosis.body.sha256, sealed.body.sha256)
    return { sealed, throttled, diagnosis }
  })
  let auditCalls = 0
  const unavailable = await pair(async () => {
    auditCalls++
    throw new Error('Internal audit details must stay private')
  }, async post => {
    const failed = await post('/v1/incidents', journal, 503)
    assert.equal(failed.body.error.code, 'AUDIT_UNAVAILABLE')
    assert.doesNotMatch(JSON.stringify(failed.body), /Internal audit details/)
    const diagnosis = await post('/v1/diagnose', journal, 200)
    assert.equal(auditCalls, 1)
    assert.equal(diagnosis.body.sha256, limited.sealed.body.sha256)
    return { failed, diagnosis }
  })
  assert.equal(Boolean(unavailable.diagnosis.body.report.receipt), step === 8)
  return { transport: 'loopback HTTP', scenario: 'retry', step, mode: 'simulation',
    auditLimit: 1, unavailableCause: 'Injected audit adapter exception', limited, unavailable }
}

if (import.meta.main) console.log(JSON.stringify(await checkDiagnosis(8), null, 2))
