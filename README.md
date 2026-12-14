# 007X Recovery API

A dropped connection leaves a question for a wallet developer. Did the transfer settle while the client was offline? This Express service replays synthetic transfer journals using the same Rust engine as the [007X browser app](https://github.com/qubi-protocol/007x-frontend). It can also use qubi to seal a journal, verify that it opens byte-for-byte and reject an altered delivery.

All routes operate on simulation fixtures. No wallet, private key, chain connection, 0x API key or database is needed. The service never initiates a transfer.

[Live API](https://007x-backend.vercel.app/) · [OpenAPI](https://007x-backend.vercel.app/openapi.json) · [Incident drill and loopback measurements](docs/incident.md)

## Run locally

Use Node.js 26.x with npm.

```sh
npm ci
npm test
npm start
```

Open [the API index](http://127.0.0.1:4100/) for examples or [the OpenAPI 3.1 document](http://127.0.0.1:4100/openapi.json) for the contract. Set `PORT` to override 4100. For a compile without running tests, use `npm run build`.

## Watch the outcome change

```sh
API=http://127.0.0.1:4100
curl -fsS "$API/v1/replay/million?step=3"
curl -fsS "$API/v1/replay/million"
```

At step three the connection is down, tracking is paused and the receipt is null. At completion the bridge reports delivery on Arbitrum. Both reports count one original submission. Try `refund` to see WETH exchanged before bridging and refunded in USDC on Base. Try `retry?step=7` for a pending destination retry.

| Method | Path | Response |
| --- | --- | --- |
| GET | `/` | HTML guide and links to example requests |
| GET | `/openapi.json` | JSON schemas and error contracts |
| GET | `/health` | One-event Rust engine readiness check |
| GET | `/v1/scenarios` | Scenario IDs, routes and display amounts |
| GET | `/v1/replay/:id` | Built-in journal and its evaluated decision |
| POST | `/v1/inspect` | Validated journal, decision, SHA-256 digest and optional receipt |
| POST | `/v1/qubi` | Local qubi audit, encrypted size, journal digest, accepted batch digest and tamper check |

Replay and inspection accept a single optional `step` query parameter, counting events from one. Inspection validates the entire input and then derives all public evidence from the selected prefix. No future receipt appears in a partial report. The SHA-256 input is the compact serialization of that reconstructed journal, matching the [007X CLI](https://github.com/qubi-protocol/007x/blob/main/docs/tools.md).

## Inspect and seal the same evidence

Send the standalone SDK journal from a browser export. To create a sample with curl and jq, extract only the `journal` field.

```sh
curl -fsS "$API/v1/replay/refund" | jq '.journal' > journal.json
curl -fsS "$API/v1/inspect" -H 'Content-Type: application/json' --data-binary @journal.json
curl -fsS "$API/v1/qubi" -H 'Content-Type: application/json' --data-binary @journal.json
```

The two responses should agree on `sha256`. The research-alpha [qubi SDK 0.1.2](https://www.npmjs.com/package/@qubi-protocol/sdk/v/0.1.2) generates a fresh ML-DSA-65 authority key and ML-KEM-768 recipient key for each request. The authority approves the validated journal. The service seals the reconstructed compact JSON, audits coverage with the recipient witness key and reopens the accepted delivery. It also changes one byte of ciphertext and checks that the original acceptance rejects it.

The `acceptedDigest` varies with every seal. `verified` and `tamperRejected` summarize checks performed within this server process. This is a local audit using ephemeral keys. It produces no public zero-knowledge proof and makes no claim about real settlement. The service receives plaintext synthetic data. It returns no keys, inventory, ciphertext or user-supplied plaintext on this route.

## Operational boundaries

- Send uncompressed UTF-8 `application/json` up to 64 KiB. The application allows five seconds for the request body. A platform may impose its own limits.
- The qubi route admits 60 validated requests per rolling minute per running instance, across all clients. The in-memory budget is shared only within that instance and resets on cold starts. Respect the `Retry-After` response header.
- The application keeps no journal history. It stores only recent audit timestamps in memory. Never send secrets or real financial data.
- CORS allows public, credential-free requests. All responses include `X-Request-ID` and disable caching. Errors use `{ requestId, error: { code, message } }`.
- Expect 400 for malformed requests, 404 for unknown scenarios, 405 for unsupported methods, 408 for slow bodies, 413 for oversized bodies, 415 for unsupported media, 422 for inconsistent evidence and 429 for audit rate limits. Unexpected errors return 500 with a request ID.

## Architecture and deployment

[The Express entry point](src/index.ts) exports the application for [Vercel's Express runtime](https://vercel.com/docs/frameworks/backend/express). Use this repository's root directory and [Node 26.x](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions). The local listener is in [src/local.ts](src/local.ts). No output directory override, environment secrets or routing configuration are required.

The [protocol repository](https://github.com/qubi-protocol/007x) supplies two paired npm archives in `vendor/`. The core contains the Rust interpreter compiled to WebAssembly. The TypeScript SDK owns scenario generation, validation and receipt derivation. Both archives are covered by lockfile integrity checks. Update both together and refresh the lockfile before running the HTTP tests.

The tests use temporary loopback servers. They compare every scenario prefix to the SDK, check CORS and failure responses, submit altered evidence, exercise the real qubi SDK and verify timeout and rate-limit behavior.
