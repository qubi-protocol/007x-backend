import { createJournal, scenarios } from '@qubi-protocol/007x'
import { cases } from './recovery.js'

const ref = (name: string) => ({ $ref: '#/components/schemas/' + name })
const object = (properties: Record<string, unknown>, required = Object.keys(properties)) => ({
  type: 'object', additionalProperties: false, properties, required,
})
const strings = (...values: string[]) => ({ type: 'string', enum: values })
const integer = { type: 'integer', minimum: 0 }
const text = { type: 'string' }
const amount = { type: 'string', pattern: '^[0-9]+$' }
const decimal = { type: 'string', pattern: '^[0-9]+([.][0-9]+)?$' }
const txHash = { type: 'string', pattern: '^0x[0-9a-f]{64}$' }
const sha256 = { type: 'string', pattern: '^[0-9a-f]{64}$' }
const scenario = strings(...scenarios.map(item => item.id))
const context = { requestId: { type: 'string', format: 'uuid' }, mode: { const: 'simulation' } }
const auditFields = {
  qubiVersion: text,
  algorithms: object({ signature: { const: 'ML-DSA-65' }, encapsulation: { const: 'ML-KEM-768' } }),
  verified: { const: true }, tamperRejected: { const: true }, plaintextBytes: integer,
  sealedBytes: integer, acceptedDigest: { type: 'string', pattern: '^[0-9a-f]{96}$' },
}
const step = {
  in: 'query', name: 'step', required: false,
  description: 'Include this many events, starting at one. Omit for all events. Cannot exceed this journal’s length.',
  schema: { type: 'integer', minimum: 1, maximum: 1024 },
}
const response = (name: string, description: string) => ({
  description,
  headers: { 'X-Request-ID': { schema: context.requestId } },
  content: { 'application/json': { schema: ref(name) } },
})
const errors = {
  400: response('Error', 'Invalid query, step or request encoding'),
  405: response('Error', 'Unsupported HTTP method'),
  500: response('Error', 'Unexpected server error'),
}
const requestBody = {
  required: true,
  content: { 'application/json': { schema: ref('Journal'), example: createJournal('million') } },
}
const journalErrors = {
  408: response('Error', 'Request body did not arrive in five seconds'),
  413: response('Error', 'Body exceeds 64 KiB'),
  415: response('Error', 'Unsupported media type or content encoding'),
  422: response('Error', 'Invalid simulation journal'), ...errors,
}
const auditErrors = {
  ...journalErrors,
  429: {
    ...response('Error', 'Shared audit budget exhausted'),
    headers: {
      'X-Request-ID': { schema: context.requestId },
      'Retry-After': { description: 'Seconds until an audit slot reopens', schema: integer },
    },
  },
}

export const openapi = {
  openapi: '3.1.0',
  info: {
    title: '007X Recovery API', version: '1.1.0',
    description: 'Read-only synthetic replay. No live transfers, credentials, or stored journals. Compare the reconstructed journal digest with the CLI.',
  },
  servers: [{ url: '/' }],
  paths: {
    '/health': { get: {
      summary: 'Verify that the Rust WebAssembly engine responds', operationId: 'health',
      responses: { 200: response('Health', 'Ready'), ...errors },
    } },
    '/v1/scenarios': { get: {
      summary: 'List simulation routes and quoted amounts', operationId: 'listScenarios',
      responses: { 200: response('Scenarios', 'Available scenarios'), ...errors },
    } },
    '/v1/recovery/{id}': { get: {
      summary: 'Inspect a simulated wallet decision, starting with permanent failure',
      description: 'All observations are synthetic. Poll only when polling is true. A support action can be terminal (failed) or unresolved (support). The 0x support reference is decision.zid. The digest covers compact JSON of id, decision, receipt, walletText, evidence and polling in that order.',
      operationId: 'getRecoveryCase',
      parameters: [{ in: 'path', name: 'id', required: true, schema: strings(...cases), example: 'failed' }],
      responses: { 200: response('RecoveryCase', 'Simulated observation and guidance'),
        404: response('Error', 'Unknown recovery case'), ...errors },
    } },
    '/v1/replay/{id}': { get: {
      summary: 'Replay a scenario through an optional step', operationId: 'replayScenario',
      parameters: [{ in: 'path', name: 'id', required: true, schema: scenario }, step],
      responses: {
        200: response('Report', 'Decision and evidence through the requested step'),
        404: response('Error', 'Unknown scenario'), ...errors,
      },
    } },
    '/v1/inspect': { post: {
      summary: 'Validate a complete 007X simulation journal and inspect an optional prefix',
      description: 'Supply just the journal as uncompressed UTF-8 JSON, at most 65,536 bytes. Every supplied event must match the fixture even when step is given.',
      operationId: 'inspectJournal', parameters: [step],
      requestBody,
      responses: {
        200: response('Report', 'Validated journal and decision'),
        ...journalErrors,
      },
    } },
    '/v1/qubi': { post: {
      summary: 'Seal, audit and reopen the canonical simulation journal with qubi',
      description: 'Local research-alpha audit with fresh keys, a one-byte tamper check and no stored artifacts. Shares 60 audits per rolling minute per instance with /v1/incidents.',
      operationId: 'auditSimulation', requestBody,
      responses: {
        200: response('Audit', 'Round trip and tamper check passed'),
        ...auditErrors,
      },
    } },
    '/v1/incidents': { post: {
      summary: 'Diagnose a simulated transfer and audit its complete incident report',
      description: 'Send only the journal, without query parameters. SHA-256 and the qubi audit cover the compact UTF-8 JSON of report, including its journal, decision, receipt, diagnosis and metrics. Shares 60 audits per rolling minute per instance with /v1/qubi.',
      operationId: 'investigateIncident', requestBody,
      responses: {
        200: response('Incident', 'SDK incident report with its digest and qubi audit'),
        ...auditErrors,
      },
    } },
  },
  components: {
    schemas: {
      Health: object({ ...context, status: { const: 'ok' }, service: { const: '007x-backend' }, version: text, engine: { const: 'rust-wasm' } }),
      Scenarios: object({ ...context, scenarios: { type: 'array', items: ref('Scenario') } }),
      Scenario: object({
        id: scenario, title: text, description: text, origin: text, destination: text,
        sellToken: text, buyToken: text, sellAmount: decimal, buyAmount: decimal,
      }),
      Journal: object({
        version: { const: 1 }, scenario, originChain: { const: 8453 }, originTxHash: txHash,
        quoteId: { type: 'string', pattern: '^0x[0-9a-f]{32}$' },
        events: { type: 'array', minItems: 1, maxItems: 1024, items: ref('Event') },
      }),
      Event: { oneOf: [
        object({ kind: strings('submitted', 'disconnected', 'reconnected'), at: integer }),
        object({
          kind: { const: 'status' }, at: integer,
          status: strings('origin_tx_pending', 'origin_tx_confirmed', 'bridge_pending', 'bridge_filled', 'bridge_failed'),
          txHash, settledBuyAmount: amount, failure: ref('Failure'), bridge: text, zid: text,
        }, ['kind', 'at', 'status']),
      ] },
      Failure: object({
        status: strings('refund_pending', 'refund_succeeded', 'manual_action_required'), reason: text,
        recovery: object({
          chainId: integer, token: text, settledAmount: { oneOf: [amount, { type: 'null' }] },
        }),
      }, ['status', 'reason']),
      Decision: object({
        state: strings('submitted', 'confirmed', 'bridging', 'disconnected', 'refunding', 'refunded', 'retrying', 'delivered', 'failed', 'support', 'review', 'unknown'),
        action: strings('poll', 'reconnect', 'done', 'support', 'review'), terminal: { type: 'boolean' },
        submissions: { const: 1 }, reason: text, bridge: text, zid: text,
      }, ['state', 'action', 'terminal', 'submissions', 'reason']),
      RecoveryCase: object({
        ...context, id: strings(...cases), decision: ref('Decision'),
        receipt: { oneOf: [ref('Receipt'), { type: 'null' }] },
        walletText: text, evidence: text, polling: { type: 'boolean' }, sha256,
      }),
      Receipt: object({ chain: text, chainId: integer, token: text, amount: decimal, txHash }),
      Audit: object({ ...context, sha256, ...auditFields }),
      IncidentAudit: object(auditFields),
      Diagnosis: object({
        code: strings('tracking', 'connection_lost', 'destination_gas', 'bridge_expired', 'delivered', 'refunded'),
        headline: text, detail: text, next: text,
        evidenceStep: { type: 'integer', minimum: 1, maximum: 1024 },
      }),
      Metrics: object({
        elapsedMs: integer, offlineMs: integer, lastStatusAgeMs: { oneOf: [integer, { type: 'null' }] },
        observations: integer,
      }),
      IncidentReport: object({
        version: { const: 1 }, journal: ref('Journal'), decision: ref('Decision'),
        receipt: { oneOf: [ref('Receipt'), { type: 'null' }] },
        diagnosis: ref('Diagnosis'), metrics: ref('Metrics'),
      }),
      Incident: object({
        ...context, report: ref('IncidentReport'), sha256, audit: ref('IncidentAudit'),
      }),
      Report: object({
        ...context, scenario, eventCount: { type: 'integer', minimum: 1, maximum: 1024 }, submissions: { const: 1 },
        decision: ref('Decision'), sha256,
        receipt: { oneOf: [ref('Receipt'), { type: 'null' }] }, journal: ref('Journal'),
      }),
      Error: object({ requestId: context.requestId, error: object({ code: text, message: text }) }),
    },
  },
}
