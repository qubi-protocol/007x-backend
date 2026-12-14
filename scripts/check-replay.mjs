// Fixed local target, one request at a time, no redirects or external dependencies.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { Agent, get } from 'node:http'
import { performance } from 'node:perf_hooks'

const agent = new Agent({ keepAlive: true, maxSockets: 1 })
const endpoint = 'http://127.0.0.1:4100/v1/replay/retry'
const samples = 20

async function replay(step) {
  const start = performance.now()
  const response = await new Promise((resolve, reject) => {
    get(endpoint + '?step=' + step, { agent, signal: AbortSignal.timeout(5000) }, resolve).on('error', reject)
  })
  const chunks = []
  for await (const chunk of response) chunks.push(chunk)
  const ms = performance.now() - start
  const id = response.headers['x-request-id']
  assert.equal(response.statusCode, 200, `HTTP ${response.statusCode}, request ${id}`)
  const body = JSON.parse(Buffer.concat(chunks))
  assert.ok(id && body.requestId === id)
  assert.equal(body.mode, 'simulation')
  assert.equal(body.scenario, 'retry')
  assert.equal(body.eventCount, step)
  assert.equal(body.submissions, 1)
  assert.equal(body.sha256, createHash('sha256').update(JSON.stringify(body.journal)).digest('hex'))
  return { body, ms }
}

try {
  const { body: pending } = await replay(7)
  assert.equal(pending.decision.state, 'retrying')
  assert.equal(pending.decision.action, 'poll')
  assert.equal(pending.receipt, null)
  const { body: done } = await replay(8)
  assert.deepEqual(done.journal.events.slice(0, 7), pending.journal.events)
  assert.equal(done.journal.originTxHash, pending.journal.originTxHash)
  assert.equal(done.decision.state, 'delivered')
  assert.equal(done.receipt.amount, '250000')
  assert.equal(done.receipt.token, 'USDC')
  assert.equal(done.receipt.chainId, 42161)
  for (const report of [pending, done]) {
    console.log(`step ${report.eventCount}  ${report.decision.state}  request ${report.requestId}`)
  }
  const times = []
  for (let i = 0; i < samples; i++) {
    const { body, ms } = await replay(8)
    assert.equal(body.sha256, done.sha256)
    assert.deepEqual(body.decision, done.decision)
    assert.deepEqual(body.receipt, done.receipt)
    times.push(ms)
  }
  times.sort((a, b) => a - b)
  const quantile = p => times[Math.ceil(p * samples) - 1].toFixed(2)
  console.log(`Node ${process.version} ${process.platform}/${process.arch} · step 8 · ${samples} × HTTP 200`)
  console.log(`Loopback p50 ${quantile(0.5)} ms · p95 ${quantile(0.95)} ms`)
} finally {
  agent.destroy()
}
