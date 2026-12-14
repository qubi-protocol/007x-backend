# 007X · Recovery API

[<img src="https://github.com/qubi-protocol.png?size=48" alt="" width="22" height="22" align="absmiddle"> **qubi-protocol**](https://github.com/qubi-protocol) · [Protocol & SDK](https://github.com/qubi-protocol/007x) · **Express API** · [Simulator](https://github.com/qubi-protocol/007x-frontend)

[![Verify 007x-backend](https://github.com/qubi-protocol/007x-backend/actions/workflows/verify.yml/badge.svg?branch=main)](https://github.com/qubi-protocol/007x-backend/actions/workflows/verify.yml)

**The connection dropped. Did the money arrive?** 007X reconstructs a simulated transfer from the events a wallet recorded. This API lets you check the browser’s answer, inspect any point in the timeline and test whether an encrypted copy of the record survived delivery.

**[Launch the interactive demo](https://007x-frontend.vercel.app/)** · [Investigate an incident](https://007x-frontend.vercel.app/#incident) · [Try qubi](https://007x-frontend.vercel.app/#qubi) · [Open the API](https://007x-backend.vercel.app/) · [OpenAPI 3.1](https://007x-backend.vercel.app/openapi.json) · [Incident walkthrough](docs/incident.md)

## When recovery fails

[Read the permanent failure response](https://007x-backend.vercel.app/v1/recovery/failed) or [try all ten wallet cases](https://007x-frontend.vercel.app/recovery). These examples use fixed, synthetic provider and RPC responses. A support reference belongs to 0x. A request ID belongs to one HTTP call.

`GET /v1/recovery/{id}` runs the SDK against a fixed example. No caller can supply a chain endpoint, transaction or credentials. Use `decision.terminal` to distinguish a permanent failure from an open support case. Only `polling: true` calls for another automatic check. The SHA-256 covers compact JSON of `id`, `decision`, `receipt`, `walletText`, `evidence` and `polling`, in order.

| Choose an ID | What to check |
| --- | --- |
| `failed` | A retry ends in permanent failure. The latest `decision.zid` survives, one submission remains, and no receipt appears. |
| `refund-incomplete` | The refund amount is missing, so review stays open. |
| `stargate`, `delivered` | The two steps of the original successful retry example. |
| `xbridge`, `ambiguous` | An unresolved xBridge case goes to support. An unidentified bridge goes to review. |
| `destination` | Only a match to the simulated bridge leg and RPC transfer log produces this sample receipt. |
| `unrelated`, `contradictory`, `provider-only` | A swap hash, a different recipient or a provider assertion alone cannot establish delivery. |

[Full HTTP contract](https://007x-backend.vercel.app/openapi.json) · [Fixtures and calls to the SDK](src/recovery.ts) · [Regression tests](test/http.test.mjs)

## Try it without code

1. Open **The Missing Million** in the demo. Start the mission and choose **Kill connection** while the transfer is moving.
2. Reload and choose **Reconnect**. Watch for the receipt on Arbitrum. The original submission count should stay at one.
3. At the finish, the browser asks this API to replay the same journal, a file containing the event history. Expand the result to see the matching fingerprint. Choose **Run qubi audit** to check that an encrypted copy opens and a changed copy fails.

No wallet, credentials, API tokens or real funds are required. Every transfer is simulated. The service cannot sign or broadcast a transaction.

### What happens when you reconnect?

The browser saves a record of the transfer before the interruption. On reload it uses that record to continue following the original transfer. The server can check the result once the mission finishes.

```mermaid
sequenceDiagram
    autonumber
    actor You
    participant App as Simulator
    participant History as Saved history
    participant Rules as Recovery engine
    participant API as 007X server
    participant Q as qubi

    You->>App: Start The Missing Million
    App->>History: Save one transfer and its tracking details
    You->>App: Kill the connection
    App->>History: Record the interruption
    App-->>You: Tracking paused

    You->>App: Reload and reconnect
    App->>History: Find the original transfer
    History-->>App: Return its saved events
    App->>Rules: What happened to this transfer?
    alt Delivery is still pending
        Rules-->>App: Keep checking the same transfer
        App-->>You: Waiting for a receipt
    else Delivery is confirmed
        Rules-->>App: Receipt for 1,000,000 USDC on Arbitrum
        App->>API: Replay the completed history
        API-->>App: Return the result and its fingerprint
        App->>App: Compare with the local result
        App-->>You: Show the receipt and comparison
        opt You choose Run qubi audit
            You->>App: Check the encrypted copy
            App->>API: Send the simulated history
            API->>Q: Open the original and test a changed copy
            Q-->>API: Original recovered, changed copy rejected
            API-->>App: Return the audit summary
            App-->>You: Show what passed
        end
    end
```

To investigate a different outcome, open the [incident desk](https://007x-frontend.vercel.app/#incident). Select **Second Chance** and compare steps 7 and 8. The transfer goes from retrying to delivered. The report keeps the event that explains why the retry happened. If the optional audit is busy, the desk still offers a plain diagnosis. [Compare the paired responses](docs/diagnosis.json).

| Explore a sample directly | What the evidence shows |
| --- | --- |
| [Connection lost](https://007x-backend.vercel.app/v1/replay/million?step=3) → [Delivery confirmed](https://007x-backend.vercel.app/v1/replay/million) | The same transfer continues after an interruption. |
| [Refund on Base](https://007x-backend.vercel.app/v1/replay/refund) | WETH was exchanged before bridging, so the refund is in USDC. |
| [Destination retry](https://007x-backend.vercel.app/v1/replay/retry?step=7) → [Final receipt](https://007x-backend.vercel.app/v1/replay/retry) | Delivery is still pending at event 7. No second signature is needed. |

## Engineering guide

The [browser](https://github.com/qubi-protocol/007x-frontend) and this Express service run the same [Rust interpreter and TypeScript SDK](https://github.com/qubi-protocol/007x). The engine runs as WebAssembly. Comparing results checks whether both clients interpret the same history consistently. Neither client verifies live chain settlement.

### Run locally

From the backend checkout, use Node.js 26.x and npm. Tests build the service and use temporary loopback servers.

```sh
npm ci
npm test
PORT=4100 npm start
```

In a second terminal, use curl and jq to compare a pending retry with its final outcome. All four POST routes accept the raw journal object from the browser export.

```sh
API=http://127.0.0.1:4100
curl -fsS "$API/health" | jq '{status, engine, mode}'
curl -fsS "$API/v1/replay/retry?step=7" | jq '{decision, submissions, receipt}'
journal=$(curl -fsS "$API/v1/replay/retry" | jq -c '.journal')
curl -fsS "$API/v1/inspect" -H 'Content-Type: application/json' --data-binary "$journal" |
  jq '{requestId, decision, submissions, receipt, sha256}'
curl -fsS "$API/v1/qubi" -H 'Content-Type: application/json' --data-binary "$journal" |
  jq '{algorithms, verified, tamperRejected, sha256, acceptedDigest}'
```

Expect one submission, a null receipt at step 7 and 250,000 simulated USDC on Arbitrum at completion. The two POST responses should agree on `sha256`.

### Diagnose the incident and audit the report

Why did the destination need a retry? Send the same journal to `POST /v1/diagnose` without query parameters. To investigate an earlier point, send the journal from a replay through that event. Request a qubi audit separately with `POST /v1/incidents`.

```sh
curl -fsS "$API/v1/diagnose" -H 'Content-Type: application/json' --data-binary "$journal" |
  jq '{requestId, diagnosis: .report.diagnosis, receipt: .report.receipt, sha256}'
curl -fsS "$API/v1/incidents" -H 'Content-Type: application/json' --data-binary "$journal" |
  jq '{requestId, diagnosis: .report.diagnosis, state: .report.decision.state,
       metrics: .report.metrics, sha256, audit}'
```

The completed retry still points to `destination_gas` at event 7, even though event 8 shows `delivered`. The metrics use the simulated clock. The digest and qubi audit cover the compact UTF-8 serialization of `report`, including the journal, decision, receipt, diagnosis and metrics. The request ID and audit summary sit outside those bytes. Compare `sha256` with a local hash of `JSON.stringify(report)`. The journal-only digest from `/v1/inspect` covers different data.

**Audit unavailable?** Send the same journal immediately to `/v1/diagnose`. It returns the complete report and SHA-256 without loading the audit adapter or consuming a slot. For a 429 wait the number of seconds in `Retry-After` before another audit. A 503 means the audit could not finish. Preserve the diagnosis and skip any verification claim. [Reproduce both cases](docs/incident.md#work-through-a-busy-or-unavailable-audit).

### Follow a request through the service

Follow `GET` to replay a built-in scenario or `POST` to validate a submitted journal. Both paths feed the same interpreter. The two audit routes share a budget and seal different records. Dotted arrows mark early exits. The final logging step applies to every completed response.

```mermaid
flowchart TB
    subgraph ENTRY["01 · Express 5 on Node.js 26"]
        direction TB
        BROWSER["Browser simulator"] --> ID["Assign X-Request-ID<br/>Start request timer"]
        CLIENT["HTTP client"] --> ID
        ID --> HEADERS["Public CORS · no-store<br/>Register response log"]
        HEADERS -.-> PREFLIGHT["OPTIONS · 204"]
        HEADERS --> ROUTER{"Query, method<br/>and route"}
        ROUTER -.-> REJECT["400 · Invalid query<br/>404 · Unknown path<br/>405 · Wrong method"]
    end

    subgraph READ["02 · Built-in data"]
        direction TB
        INFO["GET / · GET /openapi.json<br/>GET /v1/scenarios<br/>GET /health · GET /v1/proofs/v14"]
        INFO --> INDEX["Guide, schema, mission list<br/>or Rust engine readiness"]
        GET["GET /v1/replay/:id"] --> PICK{"Known mission?"}
        PICK -.->|No| MISSING["404 · Unknown scenario"]
        PICK -->|Yes| FIXTURE["SDK replay<br/>Build the eight-event history"]
    end

    subgraph INPUT["03 · Submitted evidence"]
        direction TB
        POST["POST /v1/inspect<br/>POST /v1/qubi<br/>POST /v1/diagnose · POST /v1/incidents"]
        POST --> BODY["Uncompressed JSON<br/>64 KiB · five seconds"]
        BODY -.-> LIMIT["408 · Body timeout<br/>413 · Too large<br/>415 · Unsupported format"]
        BODY --> JSONDATA["Decode UTF-8<br/>Parse JSON"]
        JSONDATA -.-> MALFORMED["400 · Malformed body"]
        JSONDATA --> RESTORE["SDK restore<br/>Match IDs, amounts and events"]
        RESTORE --> VALIDATE["Rust via WebAssembly<br/>Check the full event sequence"]
        RESTORE -.-> INVALID["422 · Invalid journal"]
        VALIDATE -.-> INVALID
    end

    ENTRY -->|GET| READ
    ENTRY -->|POST| INPUT

    subgraph ENGINE["04 · Evaluate one transfer"]
        direction TB
        CURSOR["Select step 1 through N<br/>Default to the complete history"]
        CURSOR -.-> STEPERR["400 · Invalid step"]
        CURSOR --> PREFIX["Slice events before<br/>deriving public fields"]
        PREFIX --> RUST["Rust interpreter<br/>State, action and reason"]
        RUST --> COUNT["Count origin submissions<br/>Require exactly one"]
        COUNT --> RECEIPT["SDK derives receipt<br/>or null while pending"]
        RECEIPT --> REPORT["200 · Replay report<br/>Journal, decision and SHA-256"]
        INCIDENT["SDK investigate<br/>Build report with cause and timings"]
        INCIDENT -->|diagnose| PLAIN["200 · Full diagnosis and SHA-256"]
    end

    subgraph AUDIT["05 · qubi audit in one server process"]
        direction TB
        BUDGET["60 audits per rolling minute<br/>Shared per instance"]
        BUDGET -.-> BUSY["429 · Retry-After"]
        BUDGET -->|qubi| JOURNAL["Use validated journal"]
        JOURNAL --> KEYS["Fresh ephemeral keys<br/>ML-DSA-65 · ML-KEM-768"]
        BUDGET -->|incidents| KEYS
        KEYS -.-> UNAVAILABLE["503 · Audit unavailable"]
        KEYS --> SEAL["Sign approval, seal record<br/>and pin batch digest"]
        SEAL --> OPEN["Audit one item and recipient<br/>Recover the approved bytes"]
        OPEN --> ALTER["Change one ciphertext byte<br/>Require rejection"]
        ALTER --> SUMMARY["200 · Audit and record digest<br/>Incidents also return the report"]
    end

    READ -->|Replay| ENGINE
    INPUT -->|Inspect| ENGINE
    INPUT -->|Diagnose or investigate| INCIDENT
    INPUT -->|Journal audit| BUDGET
    INCIDENT -->|Optional incident audit| BUDGET

    subgraph TRACE["06 · Response and observability"]
        direction TB
        FAILURE["Unexpected failure<br/>Log engine_error · return 500"]
        FINISH["Response finished<br/>Record operation, ID, status and time"]
        FINISH --> LOG["Replay logs mission, steps and state<br/>Incidents also log diagnosis code<br/>No payloads or keys"]
        FAILURE --> FINISH
    end

    ENGINE --> TRACE
    AUDIT --> TRACE

    classDef layer fill:#f1f4fb,stroke:#93a4c3,color:#172544
    class ENTRY,READ,INPUT,ENGINE,AUDIT,TRACE layer
    classDef endpoint fill:#24233e,stroke:#9b97d3,color:#f8f6ff
    classDef success fill:#103d3c,stroke:#50c9b0,color:#e0fff7
    classDef fault fill:#482939,stroke:#dc849b,color:#fff3f7
    class INFO,GET,POST,RUST,VALIDATE,INCIDENT,KEYS endpoint
    class INDEX,REPORT,SUMMARY,LOG,PLAIN success
    class REJECT,MISSING,LIMIT,MALFORMED,INVALID,STEPERR,BUSY,UNAVAILABLE,FAILURE fault
```

`GET /v1/scenarios` lists fixtures. `GET /v1/replay/:id` and `POST /v1/inspect` accept one optional `step`, counting from 1. Inspection validates every supplied event before selecting the prefix. The response derives its receipt and hash only from the selected events. Compare SHA-256 values for the same reconstructed journal and step.

The [Express handler](src/index.ts) returns errors as `{ requestId, error: { code, message } }`. Unknown routes or scenarios return 404, unsupported methods return 405 and unexpected failures return 500. Match `X-Request-ID` to the structured request log for status and elapsed time. See the [schema](src/openapi.ts), [HTTP tests](test/http.test.mjs) and [local replay measurements](docs/incident.md#check-local-response-time).

### What the qubi audit verifies

Both endpoints take a raw journal. Express reconstructs the evidence before choosing what to protect. The distinct inventory scopes and item IDs keep a journal audit separate from a report audit.

| Endpoint | Object covered by SHA-256 and qubi | Inventory scope | Item ID |
| --- | --- | --- | --- |
| `POST /v1/qubi` | Reconstructed journal | `007x-simulation` | `007x-journal.json` |
| `POST /v1/incidents` | Complete SDK incident report | `007x-incident` | `007x-incident.json` |

```mermaid
sequenceDiagram
    autonumber
    actor C as API client
    participant A as Express
    participant S as 007X SDK
    participant R as Rust engine
    participant V as Audit adapter
    participant Q as qubi SDK

    C->>A: POST a simulation journal without query parameters
    A->>S: restore the supplied JSON
    S->>R: Evaluate the reconstructed events
    R-->>S: Decision or invalid transition
    S-->>A: Validated journal or error
    alt Inconsistent simulation evidence
        A-->>C: 422 INVALID_JOURNAL
    else POST /v1/diagnose
        A->>S: Investigate the journal
        S-->>A: Report with cause, evidence step and timings
        A-->>C: 200 Report and SHA-256
    else Shared audit budget exhausted
        A-->>C: 429 RATE_LIMITED with Retry-After
    else Valid journal and available slot
        alt POST /v1/incidents
            A->>S: investigate the full journal
            S->>R: Evaluate the transfer
            R-->>S: Current decision
            S-->>A: Report with cause, evidence step and timings
            A->>A: Reserve one audit slot
            A->>V: Protect the incident report
        else POST /v1/qubi
            A->>A: Reserve one audit slot
            A->>V: Protect the reconstructed journal
        end
        V->>Q: Generate owner and recipient keys
        Q-->>V: ML-DSA-65 and ML-KEM-768 key pairs
        V->>Q: Sign inventory and seal compact UTF-8 JSON
        Q-->>V: Sealed batch and expected digest
        V->>Q: Audit coverage and open the accepted batch
        Q-->>V: Recovered bytes
        alt Audit coverage or original bytes differ
            V-->>A: Raise verification error
            A-->>C: 503 AUDIT_UNAVAILABLE with request ID
        else Original matches byte for byte
            V->>Q: Open a one-byte alteration with the same digest
            alt Changed batch opens
                Q-->>V: Unexpected acceptance
                V-->>A: Raise verification error
                A-->>C: 503 AUDIT_UNAVAILABLE with request ID
            else Changed batch is rejected
                Q-->>V: Reject the changed copy
                V-->>A: Verification results, key types, sizes and digest
                A-->>C: 200 SHA-256 and audit, plus report for incidents
            end
        end
    end
```

The [audit adapter](src/qubi.ts) uses the research-alpha [qubi SDK 0.1.2](https://www.npmjs.com/package/@qubi-protocol/sdk/v/0.1.2). It checks the generated key types and reports them in `algorithms.signature` (**ML-DSA-65**) and `algorithms.encapsulation` (**ML-KEM-768**). Fresh keys and sealing randomness change `acceptedDigest` across requests. SHA-256 stays stable for identical plaintext bytes.

**Scope.** This post-quantum experiment checks journal or report delivery within one server process. It provides no public proof, blockchain signature protection or settlement guarantee. Send synthetic data only. The application keeps no journal history and returns no keys or ciphertext. Both `/v1/qubi` and `/v1/incidents` draw from the same 60 audit slots per rolling minute per instance. Honor `Retry-After` when the budget is exhausted.

### Verify the archived qubi proof

[Read the public result](https://007x-backend.vercel.app/v1/proofs/v14) · [Check the committed result](src/v14.json) · [See the pinned source and inputs](https://github.com/qubi-protocol/protocol/tree/1dfb060e777ef41011745008b9a9222dc17c20a6/research/v14)

The [backend CI job](.github/workflows/verify.yml) builds the native verifier from the pinned research commit with its locked Cargo dependencies. The verifier checks the archived guest image and two receipts. For each receipt the original public statement passes and a different signed statement fails. No proving or native replay runs during diagnosis.

Run the [same verification](scripts/replay-proof.mjs) from this checkout with Node 26, Rust 1.96.0, Git, tar and a POSIX shell.

```sh
node scripts/replay-proof.mjs
```

The command fails if the verified result differs from `src/v14.json`. It checks the file hashes in the pinned archive, records SHA-256 over each decoded proof and receipt file, and hashes the compact JSON of the primary and alternate objects in original key order. The public result also identifies the verifier sources, dependency lockfile, guest ELF, image ID and complete public input. The platform-specific executable digest and compiler details appear separately in the CI summary and the `qubi-v14-verification` artifact.

The statement concerns archived research inputs. The explicit `incidentReportSha256: null` means this verification makes no public proof claim for any 007X incident. A live qubi audit performs a fresh round trip on a journal or a report.

### Maintain the service

Use [src/index.ts](src/index.ts) as the Express entry point and [src/local.ts](src/local.ts) for local development. The [protocol repository](https://github.com/qubi-protocol/007x) supplies the paired core and SDK archives in `vendor/`. Update both together, refresh the lockfile and rerun `npm test`.
