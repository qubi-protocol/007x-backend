# Staging experiment for transfer diagnosis

Can a wallet still explain a completed transfer while the optional audit rejects work? The [measurement client](../scripts/measure-staging.mjs) sends a fixed eight-event simulation through a preview deployment. The transfer ran out of gas at step seven and delivered on the next observation. Every successful diagnosis must retain that cause, the receipt and the exact local SDK report digest.

## Targets set before measurement

| Phase | Route | Requests | Concurrent clients | p95 target |
| --- | --- | ---: | ---: | ---: |
| Replay | GET `/v1/replay/retry` | 20 | 3 | ≤ 1,000 ms |
| Plain diagnosis | POST `/v1/diagnose` | 20 | 3 | ≤ 1,000 ms |
| Report audit | POST `/v1/incidents` | 10 | 2 | ≤ 2,000 ms |
| Mixed audit probes | POST `/v1/incidents` | 8 | 2 | ≤ 2,000 ms across all responses |
| Mixed diagnosis | POST `/v1/diagnose` | 20 | 3 | ≤ 1,000 ms |

The error budget is zero throughout. All single-route requests and all plain diagnoses must succeed. At least one mixed audit probe must receive an application `429 RATE_LIMITED` with a valid `Retry-After` in seconds. A plain diagnosis started after a throttle must match the accepted audit's report SHA-256. The separate qubi batch digest covers encrypted bytes and changes with fresh keys.

These are end-to-end budgets for a small interactive demonstration. They include network latency. They cannot establish production capacity, an SLA or blockchain settlement time.

## Run once against a fresh preview

Use Node.js 26 and the committed dependencies from `npm ci`. Deploy this backend revision to Vercel **preview** with runtime `AUDIT_LIMIT=10` and the full backend commit in `RELEASE_COMMIT` when Git metadata is unavailable. Use its immutable deployment URL in `PREVIEW_URL`. Allow at least a minute between runs on the same preview. Each instance keeps its own rolling one-minute allowance.

```sh
node scripts/measure-staging.mjs "$PREVIEW_URL" > docs/staging-results.json
```

For a protected preview, supply [Vercel’s automation secret](https://vercel.com/docs/deployment-protection/methods-to-bypass-deployment-protection/protection-bypass-automation) through the environment variable `VERCEL_AUTOMATION_BYPASS_SECRET`. An authorized operator with an authenticated, linked [Vercel CLI](https://vercel.com/docs/cli/curl) can instead add `--vercel` before the output redirection. This obtains a temporary cookie for the deployment in memory. Credential setup is outside the timer. The requester never follows redirects and sends credentials only to the selected project deployment.

Exit code 0 means every target passed. Code 1 means the JSON contains a missed target or incomplete evidence. Preserve the result even on a miss. Code 2 means the client could not start the drill. Check deployment identity, preview access and release verification first. To exercise the client against loopback only, run `npm run build && node --test test/staging.test.mjs`.

## How to read the JSON

- The two unmeasured health checks bookend 78 fixed requests. Before the first batch the client checks the preview environment, service, backend revision, region, manifest digest, protocol source, tag and loaded engine fingerprint. Every response must match its request ID and the expected release revision header. The [CI verification](../scripts/verify-release.mjs) authenticates the signed manifest separately.
- The first three phases run in order. In the mixed phase two probe clients run alongside three diagnosis clients. One of the twenty diagnoses is reserved until both groups finish so it follows any observed throttle. No failed request is retried. Multiple instances can split traffic and prevent a throttle. That outcome fails the experiment.
- `elapsedMs` runs from the start of fetch through the last response byte, before JSON parsing. It includes connection setup where applicable. The health check may warm a process. All measured samples include their first request, with no separate route warm-up. Instance reuse and cold starts are unknown. The reported region comes from the API runtime.
- `p50Ms` and `p95Ms` use nearest rank among verified HTTP 200 results. They are null if none succeeded. `allP50Ms` and `allP95Ms` include throttles and errors. Rates are fractions of all requests in each phase. Valid application throttles are counted separately. Invalid bodies, mismatched IDs, bad digests, timeouts, and other HTTP failures count as errors.
- `evidence` includes an accepted audit, the first mixed throttle and a full successful diagnosis started after it. The paired records use the same input. The throttle itself carries a request ID, error code and retry delay. The report digest comes from the successful calls.
