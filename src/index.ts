import { createHash, randomUUID } from 'node:crypto'
import { loadedEngineBytes } from '@qubi-protocol/007x-core'
import pin from './release.lock.json' with { type: 'json' }
import express, { type ErrorRequestHandler, type Request, type Response } from 'express'
import {
  createJournal, inspect, investigate, receipt, replay, restore, scenarios, type IncidentReport, type Journal,
} from '@qubi-protocol/007x'
import { documentation } from './index-page.js'
import { openapi } from './openapi.js'
import archivedProof from './v14.json' with { type: 'json' }
import { cases, recoveryCase } from './recovery.js'

const limit = 65_536
const mode = 'simulation'
const release = {
  ...pin,
  wasmSha256: createHash('sha256').update(loadedEngineBytes()).digest('hex'),
  revision: process.env.VERCEL_GIT_COMMIT_SHA || process.env.RELEASE_COMMIT || 'development',
  environment: process.env.VERCEL_ENV || 'development',
  region: process.env.VERCEL_REGION || 'local',
}
const postRoutes = ['/v1/inspect', '/v1/qubi', '/v1/incidents', '/v1/diagnose']
type AuditResult = ReturnType<typeof import('./qubi.js').verifyWithQubi>
type Audit = (record: Journal | IncidentReport) => AuditResult | Promise<AuditResult>

// Preview deployments can lower the budget for a bounded saturation drill.
export function auditLimit(environment: NodeJS.ProcessEnv) {
  const limit = Number(environment.AUDIT_LIMIT)
  return environment.VERCEL_ENV === 'preview' && Number.isSafeInteger(limit) && limit > 0 && limit < 60 ? limit : 60
}

// Load the optional implementation only on an admitted audit. A failed import
// must not prevent this process from serving a replay or diagnosis.
const loadAndAudit: Audit = async record => (await import('./qubi.js')).verifyWithQubi(record)

function postOperation(req: Request) {
  const path = req.path.replace(/\/$/, '')
  return postRoutes.find(route => route === path)?.slice('/v1/'.length)
}

class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message)
  }
}

function fail(res: Response, issue: ApiError) {
  res.status(issue.status).json({
    requestId: res.locals.requestId,
    error: { code: issue.code, message: issue.message },
  })
}

function parseJournal(body: unknown): Journal {
  if (!Buffer.isBuffer(body) || body.length === 0) {
    throw new ApiError(400, 'INVALID_JSON', 'Send the journal as a JSON object.')
  }
  let json: string
  try {
    json = new TextDecoder('utf-8', { fatal: true }).decode(body)
  } catch {
    throw new ApiError(400, 'INVALID_JSON', 'Use UTF-8 JSON.')
  }
  try {
    // The SDK reconstructs the canonical fixture, validates each event and runs Rust.
    return restore(json)
  } catch (error) {
    if (error instanceof SyntaxError) throw new ApiError(400, 'INVALID_JSON', 'Check the JSON syntax.')
    throw new ApiError(422, 'INVALID_JOURNAL', 'Expected a 007X simulation journal with matching identifiers, amounts and event order.')
  }
}

function digest(record: Journal | IncidentReport | Awaited<ReturnType<typeof recoveryCase>>) {
  return createHash('sha256').update(JSON.stringify(record)).digest('hex')
}

function report(req: Request, res: Response, full: Journal) {
  const { step } = req.query
  const count = step === undefined ? full.events.length
    : typeof step === 'string' && /^[1-9]\d{0,3}$/.test(step) ? Number(step) : 0
  if (!count || count > full.events.length) {
    throw new ApiError(400, 'INVALID_STEP', 'Use a single whole step from 1 to ' + full.events.length + '.')
  }
  // Truncate before deriving every public field. Never leak a later outcome at an earlier step.
  const journal = { ...full, events: full.events.slice(0, count) }
  const decision = inspect(journal)
  const submissions = journal.events.filter(event => event.kind === 'submitted').length
  if (submissions !== 1 || decision.submissions !== submissions) {
    throw new Error('Submission count mismatch')
  }
  res.locals.outcome = { scenario: journal.scenario, steps: count, state: decision.state }
  res.json({
    requestId: res.locals.requestId, mode, scenario: journal.scenario,
    eventCount: count, submissions, decision, sha256: digest(journal), receipt: receipt(journal), journal,
  })
}

const handleError: ErrorRequestHandler = (error, req, res, next) => {
  if (res.writableEnded || req.destroyed && !req.complete) return
  if (res.headersSent) return next(error)
  if (error instanceof ApiError) return fail(res, error)
  if (error?.type === 'entity.too.large') {
    return fail(res, new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Limit the journal to 64 KiB.'))
  }
  if (error?.type === 'encoding.unsupported') {
    return fail(res, new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send uncompressed UTF-8 JSON.'))
  }
  if (error instanceof URIError || error?.status === 400) {
    return fail(res, new ApiError(400, 'INVALID_REQUEST', 'Check the request encoding and body length.'))
  }
  // Never log client payloads or send stack traces in responses.
  console.error(JSON.stringify({ event: 'engine_error', requestId: res.locals.requestId }))
  fail(res, new ApiError(500, 'INTERNAL_ERROR', 'The replay engine could not complete the request.'))
}

export function createApp(
  bodyTimeoutMs = 5_000, maxSealsPerMinute = auditLimit(process.env),
  trace: (line: string) => void = console.info,
  audit: Audit = loadAndAudit,
) {
  const app = express()
  // Bounded queue of timestamps only. This is local to each running instance.
  const recentSeals: number[] = []
  async function seal(res: Response, record: Journal | IncidentReport) {
    // Both audit operations share this per-instance quota. Input validation
    // always runs first. Plain diagnosis never enters this code path.
    const now = performance.now()
    while (recentSeals.length && recentSeals[0]! <= now - 60_000) recentSeals.shift()
    if (recentSeals.length >= maxSealsPerMinute) {
      res.set('Retry-After', String(Math.ceil((recentSeals[0]! + 60_000 - now) / 1_000)))
      throw new ApiError(429, 'RATE_LIMITED', 'Pause audit requests until Retry-After has elapsed.')
    }
    recentSeals.push(now)
    try {
      return await audit(record)
    } catch {
      throw new ApiError(503, 'AUDIT_UNAVAILABLE', 'Audit unavailable. Send the same journal to /v1/diagnose for a plain report.')
    }
  }
  app.disable('x-powered-by')
  app.disable('etag')
  app.enable('case sensitive routing')
  app.set('query parser', 'simple')
  app.use((req, res, next) => {
    res.locals.requestId = randomUUID()
    const started = performance.now()
    // Use only a fixed route template. Never log a raw request path, body or key material.
    res.once('finish', () => {
      const route: unknown = req.route?.path
      const operation = typeof route === 'string' ? route : postOperation(req) ?? 'other'
      trace(JSON.stringify({ event: 'request', requestId: res.locals.requestId,
        revision: release.revision,
        operation, status: res.statusCode, elapsedMs: +(performance.now() - started).toFixed(2),
        ...res.locals.outcome }))
    })
    res.set({
      'X-Request-ID': res.locals.requestId,
      'X-007X-Revision': release.revision,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers': 'X-Request-ID, X-007X-Revision, Retry-After',
      'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '600',
    })
    if (req.method === 'OPTIONS') return res.status(204).end()
    const permitsStep = req.path.startsWith('/v1/replay/') || /^\/v1\/inspect\/?$/.test(req.path)
    const permitsOutcome = /^\/v1\/recovery\/xbridge\/?$/.test(req.path)
    if (Object.keys(req.query).some(key => !(key === 'step' && permitsStep) && !(key === 'outcome' && permitsOutcome))) {
      throw new ApiError(400, 'INVALID_QUERY', 'Unexpected query parameter. See /openapi.json.')
    }
    next()
  })

  app.get('/', (_req, res) => res.type('html').send(documentation))
  app.get('/openapi.json', (_req, res) => res.json(openapi))
  app.get('/v1/proofs/v14', (_req, res) => {
    res.json({ requestId: res.locals.requestId, mode: 'archive', ...archivedProof })
  })
  app.get('/health', (_req, res) => {
    const smoke = inspect(createJournal('million'))
    if (smoke.state !== 'submitted' || smoke.submissions !== 1) throw new Error('Engine check failed')
    res.json({
      requestId: res.locals.requestId, status: 'ok', service: '007x-backend',
      version: openapi.info.version, mode, engine: 'rust-wasm', release,
    })
  })
  app.get('/v1/scenarios', (_req, res) => res.json({ requestId: res.locals.requestId, mode, scenarios }))
  app.get('/v1/recovery/:id', async (req, res) => {
    const id = cases.find(value => value === req.params.id)
    if (!id) throw new ApiError(404, 'CASE_NOT_FOUND', 'Choose a recovery case from /openapi.json.')
    const outcome = req.query.outcome
    if (outcome !== undefined && outcome !== 'delivered' && outcome !== 'failed') {
      throw new ApiError(400, 'INVALID_QUERY', 'Choose one simulated xBridge outcome, delivered or failed.')
    }
    const sample = await recoveryCase(id, outcome)
    res.locals.outcome = { scenario: id, state: sample.decision.state }
    res.json({ requestId: res.locals.requestId, mode, ...sample, sha256: digest(sample) })
  })
  app.get('/v1/replay/:id', (req, res) => {
    const scenario = scenarios.find(item => item.id === req.params.id)
    if (!scenario) throw new ApiError(404, 'SCENARIO_NOT_FOUND', 'Choose an ID from /v1/scenarios.')
    report(req, res, replay(scenario.id))
  })
  app.post(postRoutes,
    (req, res, next) => {
      if (!/^application\/json(?:\s*;\s*charset\s*=\s*(?:"utf-8"|utf-8))?$/i.test(req.get('content-type') ?? '')) {
        throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Use Content-Type application/json and UTF-8.')
      }
      const timer = setTimeout(() => {
        if (res.headersSent) return
        res.set('Connection', 'close')
        fail(res, new ApiError(408, 'REQUEST_TIMEOUT', 'The journal did not arrive in time.'))
      }, bodyTimeoutMs)
      timer.unref()
      res.once('close', () => clearTimeout(timer))
      res.once('finish', () => clearTimeout(timer))
      next()
    },
    express.raw({ type: 'application/json', limit, inflate: false }),
    async (req, res) => {
      if (res.headersSent) return
      const journal = parseJournal(req.body)
      const operation = postOperation(req)
      if (operation === 'inspect') return report(req, res, journal)
      if (operation === 'incidents' || operation === 'diagnose') {
        const incident = investigate(journal)
        res.locals.outcome = {
          scenario: journal.scenario, state: incident.decision.state,
          steps: journal.events.length, diagnosis: incident.diagnosis.code,
        }
        const plain = { requestId: res.locals.requestId, mode, report: incident, sha256: digest(incident) }
        if (operation === 'diagnose') return res.json(plain)
        return res.json({ ...plain, audit: await seal(res, incident) })
      }
      res.json({ requestId: res.locals.requestId, mode, sha256: digest(journal), ...await seal(res, journal) })
    },
  )

  app.all(['/', '/openapi.json', '/health', '/v1/proofs/v14', '/v1/scenarios', '/v1/replay/:id', '/v1/recovery/:id', ...postRoutes], (req, res) => {
    res.set('Allow', postOperation(req) ? 'POST, OPTIONS' : 'GET, HEAD, OPTIONS')
    throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Check the HTTP method in /openapi.json.')
  })
  app.use((_req, res) => fail(res, new ApiError(404, 'NOT_FOUND', 'See / for available routes.')))
  app.use(handleError)
  return app
}

export default createApp()
