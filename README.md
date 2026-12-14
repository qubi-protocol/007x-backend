# 007X · Recovery API

[<img src="https://github.com/qubi-protocol.png?size=48" alt="" width="22" height="22" align="absmiddle"> **qubi-protocol**](https://github.com/qubi-protocol) · [Protocol & SDK](https://github.com/qubi-protocol/007x) · **Express API** · [Simulator](https://github.com/qubi-protocol/007x-frontend)

[![Verify 007x-backend](https://github.com/qubi-protocol/007x-backend/actions/workflows/verify.yml/badge.svg?branch=main)](https://github.com/qubi-protocol/007x-backend/actions/workflows/verify.yml)

**The connection dropped. Did the money arrive?** 007X reconstructs a simulated transfer from the events a wallet recorded. This API lets you check the browser’s answer, inspect any point in the timeline and test whether an encrypted copy of the record survived delivery.

**[Launch the interactive demo](https://007x-frontend.vercel.app/)** · [Try qubi](https://007x-frontend.vercel.app/#qubi) · [Open the API](https://007x-backend.vercel.app/) · [OpenAPI 3.1](https://007x-backend.vercel.app/openapi.json) · [Incident walkthrough](docs/incident.md)

## Try it without code

1. Open **The Missing Million** in the demo. Start the mission and choose **Kill connection** while the transfer is moving.
2. Reload and choose **Reconnect**. Watch for the receipt on Arbitrum. The original submission count should stay at one.
3. At the finish, the browser asks this API to replay the same journal, a file containing the event history. Expand the result to see the matching fingerprint. Choose **Run qubi audit** to check that an encrypted copy opens and a changed copy fails.

No wallet, credentials, API tokens or real funds are required. Every transfer is simulated. The service cannot sign or broadcast a transaction.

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

In a second terminal, use curl and jq to compare a pending retry with its final outcome. Both POST routes accept the raw journal object from the browser export.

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

### Follow a request through the service

Follow `GET` to replay a built-in scenario or `POST` to validate a submitted journal. Both paths feed the same interpreter. The qubi audit always uses the entire validated journal. Dotted arrows mark early exits. The final logging step applies to every completed response.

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
        INFO["GET / · GET /openapi.json<br/>GET /v1/scenarios<br/>GET /health"]
        INFO --> INDEX["Guide, schema, mission list<br/>or Rust engine readiness"]
        GET["GET /v1/replay/:id"] --> PICK{"Known mission?"}
        PICK -.->|No| MISSING["404 · Unknown scenario"]
        PICK -->|Yes| FIXTURE["SDK replay<br/>Build the eight-event history"]
    end

    subgraph INPUT["03 · Submitted evidence"]
        direction TB
        POST["POST /v1/inspect<br/>POST /v1/qubi"]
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
    end

    subgraph AUDIT["05 · qubi audit in one server process"]
        direction TB
        BUDGET["60 audits per rolling minute<br/>Shared per instance"]
        BUDGET -.-> BUSY["429 · Retry-After"]
        BUDGET --> KEYS["Fresh ephemeral keys<br/>ML-DSA-65 · ML-KEM-768"]
        KEYS --> SEAL["Sign approval, seal journal<br/>and pin batch digest"]
        SEAL --> OPEN["Audit one item and recipient<br/>Recover the approved bytes"]
        OPEN --> ALTER["Change one ciphertext byte<br/>Require rejection"]
        ALTER --> SUMMARY["200 · Audit summary<br/>Algorithms, sizes and digests"]
    end

    READ -->|Replay| ENGINE
    INPUT -->|Inspect| ENGINE
    INPUT -->|Audit| AUDIT

    subgraph TRACE["06 · Response and observability"]
        direction TB
        FAILURE["Unexpected failure<br/>Log engine_error · return 500"]
        FINISH["Response finished<br/>Record operation, ID, status and time"]
        FINISH --> LOG["Structured log without payloads or keys<br/>Replay adds mission, step count and state"]
        FAILURE --> FINISH
    end

    ENGINE --> TRACE
    AUDIT --> TRACE

    classDef layer fill:#f1f4fb,stroke:#93a4c3,color:#172544
    class ENTRY,READ,INPUT,ENGINE,AUDIT,TRACE layer
    classDef endpoint fill:#24233e,stroke:#9b97d3,color:#f8f6ff
    classDef success fill:#103d3c,stroke:#50c9b0,color:#e0fff7
    classDef fault fill:#482939,stroke:#dc849b,color:#fff3f7
    class INFO,GET,POST,RUST,VALIDATE,KEYS endpoint
    class INDEX,REPORT,SUMMARY,LOG success
    class REJECT,MISSING,LIMIT,MALFORMED,INVALID,STEPERR,BUSY,FAILURE fault
```

`GET /v1/scenarios` lists fixtures. `GET /v1/replay/:id` and `POST /v1/inspect` accept one optional `step`, counting from 1. Inspection validates every supplied event before selecting the prefix. The response derives its receipt and hash only from the selected events. Compare SHA-256 values for the same reconstructed journal and step.

The [Express handler](src/index.ts) returns errors as `{ requestId, error: { code, message } }`. Unknown routes or scenarios return 404, unsupported methods return 405 and unexpected failures return 500. Match `X-Request-ID` to the structured request log for status and elapsed time. See the [schema](src/openapi.ts), [HTTP tests](test/http.test.mjs) and [local replay measurements](docs/incident.md#check-local-response-time).

### What the qubi audit verifies

```mermaid
sequenceDiagram
    participant C as Client
    participant A as Express
    participant Q as qubi SDK in the same process
    C->>A: POST /v1/qubi with plaintext simulation journal
    A->>Q: Canonical journal bytes
    Q->>Q: Generate ephemeral owner and recipient keys
    Q->>Q: Sign approval, seal one item and pin batch digest
    Q->>Q: Audit coverage and open with recipient key
    Q-->>A: Recovered bytes
    A->>A: Require exact equality with original bytes
    A->>Q: Change one ciphertext byte and keep original digest
    Q-->>A: Reject modified delivery
    A-->>C: Verification summary, algorithms, sizes and digests
```

The [audit adapter](src/qubi.ts) uses the research-alpha [qubi SDK 0.1.2](https://www.npmjs.com/package/@qubi-protocol/sdk/v/0.1.2). It reports the generated key types in `algorithms.signature` (**ML-DSA-65**) and `algorithms.encapsulation` (**ML-KEM-768**). Fresh keys and sealing randomness change `acceptedDigest` across requests. The plaintext journal’s SHA-256 stays stable.

**Scope.** This post-quantum experiment covers journal delivery within one server process. It provides no public proof, blockchain signature protection or settlement guarantee. Send synthetic data only. The application keeps no journal history and returns no keys or ciphertext. Each running instance shares 60 audit slots per rolling minute across clients. Honor `Retry-After` when the budget is exhausted.

### Maintain the service

Use [src/index.ts](src/index.ts) as the Express entry point and [src/local.ts](src/local.ts) for local development. The [protocol repository](https://github.com/qubi-protocol/007x) supplies the paired core and SDK archives in `vendor/`. Update both together, refresh the lockfile and rerun `npm test`.
