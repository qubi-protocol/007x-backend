# Incident drill · Is a second signature required?

**Decision at event 7 — keep tracking the original transfer.** In the synthetic `retry` mission, the destination call runs out of gas after the origin transaction succeeds. The client also loses connectivity earlier in the run. The journal separates these two events.

## Reproduce locally

Run from the backend checkout with Node.js 26.x. The first terminal starts the [loopback listener](../src/local.ts).

```sh
npm ci
npm run build
PORT=4100 npm start
```

In a second terminal, inspect four points in the same fixed replay with curl and jq.

```sh
API=http://127.0.0.1:4100
curl -fsS "$API/health" | jq '{status, engine, mode}'
for step in 3 5 7 8; do
  curl -fsS "$API/v1/replay/retry?step=$step" |
    jq '{requestId, eventCount, submissions, decision, receipt, last: .journal.events[-1]}'
done
```

| Event | Evidence | Wallet action |
| --- | --- | --- |
| 3 · 4 s | Client disconnected. No receipt. | Reconnect with the original transaction reference. |
| 5 · 8 s | Base confirmed execution. No destination receipt. | Keep polling. |
| 7 · 12 s | `bridge_failed`, `manual_action_required`, `out_of_gas` | Show “Retrying delivery”. No signature prompt. |
| 8 · 14 s | `bridge_filled`, 250,000 USDC on Arbitrum | Display the receipt and stop polling. |

Times are simulated. The [0x recovery guide](https://docs.0x.org/cross-chain/cross-chain-api/key-concepts/handling-failures-and-recovery) assigns this destination retry to 0x. A wallet that treats every `bridge_failed` as terminal could invite a second purchase. Branch on the typed decision and reserve the completion screen for settlement evidence.

## Triage a contradictory result

Reinspect the raw journal through the same API used by the browser.

```sh
curl -fsS "$API/v1/replay/retry" | jq '.journal' |
  curl -fsS -H 'Content-Type: application/json' --data-binary @- "$API/v1/inspect" |
  jq '{requestId, sha256, submissions, receipt}'
```

- **HTTP 422** means the submitted journal failed fixture validation. Keep the original export. Check its scenario, identifiers and ordered events.
- **HTTP 200** describes a successful API request. Verify one submission, a null receipt at step 7 and the final Arbitrum amount at step 8. Compare digests only for identical event histories. A browser run can disconnect at a different point.
- **Unexpected outcome** warrants preserving the journal and request ID. Run `npm test` to exercise the [HTTP and SDK comparisons](../test/http.test.mjs). If replay and inspection agree, compare the UI cursor with the report's `eventCount`.

The [Express handler](../src/index.ts) creates a fresh `X-Request-ID` matching the JSON `requestId` for each request. A local step 7 example was `6978c3a6-c681-4e36-bcc4-fc01e8e36170`. Unexpected server failures emit `engine_error` with that request's ID. Search the server logs for this ID. Each completed request emits a JSON record with an operation, HTTP status and elapsed milliseconds. Replay and inspection also report the scenario, number of steps and decision state. Payloads, raw URLs and keys stay out of these records. These logs cover the HTTP service only. The journal is the client event trace.

## Work through a busy or unavailable audit

Submit the raw journal to `POST /v1/diagnose`. This path validates the complete simulation and returns a report without importing the qubi adapter. Use `POST /v1/incidents` for the optional audit. The same journal produces the same report digest on both routes.

```sh
API=https://007x-backend.vercel.app
journal=$(curl -fsS "$API/v1/replay/retry" | jq -c '.journal')
for route in diagnose incidents; do
  curl -sS "$API/v1/$route" -H 'Content-Type: application/json' --data-binary "$journal" |
    jq '{requestId, sha256, error, cause: .report.diagnosis.code, evidence: .report.diagnosis.evidenceStep, state: .report.decision.state, receipt: .report.receipt, audit: .audit.verified}'
done
```

The [captured pairs](diagnosis.json) use loopback HTTP and the complete synthetic retry journal. Every successful diagnosis shows `destination_gas` at step 7 and delivery at step 8. The source journal and the complete report are included in the file.

| Test condition | Audit outcome | Plain diagnosis using the same journal |
| --- | --- | --- |
| First request with one audit slot | 200, verified | 200, identical report and SHA-256 |
| Slot exhausted | 429, `Retry-After` in seconds | 200 immediately, identical report and SHA-256 |
| Audit adapter throws an exception | 503, `AUDIT_UNAVAILABLE` | 200 immediately, identical report and SHA-256 |

Run the [isolated drill](../scripts/check-diagnosis.mjs) after `npm ci` and `npm run build`. It opens ephemeral loopback servers, checks the captured report against the SDK and recreates both failure conditions. Request IDs and sealed batch digests vary with each run.

```sh
node scripts/check-diagnosis.mjs
```

The [HTTP tests](../test/http.test.mjs) also check step 7 before the receipt exists. The production cap is 60 audits per rolling minute per instance. A preview deployment can use `AUDIT_LIMIT` from 1 to 59 to exercise throttling with fewer requests. This budget protects admission to the audit operation. It does not isolate CPU resources or impose a fleet-wide quota.

## Check local response time

```sh
node scripts/check-replay.mjs
```

The [check](../scripts/check-replay.mjs) verifies steps 7 and 8, then times 20 sequential step 8 reads on loopback. One run with Node 26.3.0 on macOS arm64 returned **20 HTTP 200 responses, p50 0.69 ms and p95 1.06 ms**. Nearest-rank timings cover the request through the last response byte and exclude client-side JSON parsing and checks. This small local sample measures neither hosted latency nor bridge settlement time.
