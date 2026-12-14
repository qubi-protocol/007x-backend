export const documentation = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#11111b"><title>007X · Recovery API</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#11111b;color:#f7f3e9;font:16px/1.55 system-ui,sans-serif}
main{max-width:870px;padding:clamp(22px,6vw,60px) 22px;margin:auto}
header,footer,.row{display:flex;flex-wrap:wrap;align-items:center;gap:14px}
header,footer{justify-content:space-between}
header,.mono,code,footer{font:14px/1.6 ui-monospace,SFMono-Regular,Consolas,monospace}
strong{font:italic 1000 32px/.9 system-ui;letter-spacing:-2px}
i{color:#ff8168}a{color:#78efda;text-underline-offset:4px}a:hover,a:focus{color:#ffe0a9}
h1{font-size:clamp(46px,10vw,94px);letter-spacing:-.07em;line-height:.98;margin:58px 0 20px}
p{max-width:58ch;color:#c5c3d6}h2{letter-spacing:-.04em;margin:36px 0 12px}
.row{border-top:1px solid #373646;padding:15px 0}
.row b{font:700 13px/1.4 monospace;color:#ffad85;width:42px}
.row span{color:#c5c3d6;font-size:14px;margin-left:auto}
pre{overflow:auto;padding:18px;background:#1b1b2a;border-left:3px solid #ff8168;color:#dfdfef}
footer{border-top:1px solid #373646;margin-top:42px;padding-top:16px;color:#a3a2ba}
@media(max-width:620px){.row span{flex-basis:100%;margin-left:56px}.row{gap:5px 12px}code{font-size:13px}}
</style></head>
<body><main>
<header><strong>007<i>X</i></strong><span>RECOVERY API &nbsp;/&nbsp; V1</span></header>
<h1>Replay the<br>interruption<i>.</i></h1>
<p>See how one cross-chain transfer moves from a lost connection to a confirmed outcome. The Rust engine reads synthetic journals. No wallet, API key or real funds are involved.</p>
<h2>When recovery fails</h2>
<p>Stop polling on permanent failure. Share the provider’s <code>decision.zid</code> with 0x support. The HTTP request ID identifies only this API call. All ten <a href="https://007x-frontend.vercel.app/recovery">wallet examples</a> use simulated evidence.</p>
<div class="row"><b>GET</b><a href="/v1/recovery/failed"><code>/v1/recovery/failed</code></a><span>Permanent failure after a retry</span></div>
<div class="row"><b>GET</b><a href="/v1/recovery/xbridge"><code>/v1/recovery/xbridge</code></a><span>Unresolved delivery</span></div>
<div class="row"><b>GET</b><a href="/v1/recovery/unrelated"><code>/v1/recovery/unrelated</code></a><span>Transaction on a different leg</span></div>
<h2>Try a replay</h2>
<div class="row"><b>GET</b><a href="/v1/scenarios"><code>/v1/scenarios</code></a><span>Explore three scenarios</span></div>
<div class="row"><b>GET</b><a href="/v1/replay/million?step=3"><code>/v1/replay/million?step=3</code></a><span>Connection lost</span></div>
<div class="row"><b>GET</b><a href="/v1/replay/million"><code>/v1/replay/million</code></a><span>Original transfer delivered</span></div>
<div class="row"><b>GET</b><a href="/v1/replay/refund"><code>/v1/replay/refund</code></a><span>WETH in, USDC refunded</span></div>
<div class="row"><b>GET</b><a href="/v1/replay/retry?step=7"><code>/v1/replay/retry?step=7</code></a><span>Destination retry pending</span></div>
<div class="row"><b>POST</b><code>/v1/inspect</code><span>Validate a journal export</span></div>
<div class="row"><b>POST</b><code>/v1/diagnose</code><span>Full report, no audit required</span></div>
<div class="row"><b>POST</b><code>/v1/incidents</code><span>Diagnose a transfer and audit the report</span></div>
<div class="row"><b>POST</b><code>/v1/qubi</code><span>Seal, audit and open with qubi</span></div>
<h2>Check the same evidence</h2>
<p>Send the <code>journal</code> object from a replay or the browser’s exported JSON. Set <code>API</code> to this server's origin. Each decision includes a SHA-256 digest for comparison with the CLI.</p>
<pre><code>curl -fsS "$API/v1/replay/million" | jq '.journal' |
  curl -fsS "$API/v1/inspect" \\
    -H 'Content-Type: application/json' --data-binary @-</code></pre>
<h2>Investigate a transfer</h2>
<p><a href="https://007x-frontend.vercel.app/#incident">Open the incident demo</a> or send a simulation journal to <code>/v1/diagnose</code> without query parameters. At step 7, the retry scenario records a destination gas failure. Step 8 confirms delivery. The report retains the cause and the event that explains it.</p>
<pre><code>curl -fsS "$API/v1/replay/retry" | jq '.journal' |
  curl -fsS "$API/v1/diagnose" \\
    -H 'Content-Type: application/json' --data-binary @- |
  jq '{diagnosis: .report.diagnosis, receipt: .report.receipt, sha256}'</code></pre>
<p>For an optional qubi audit send the same journal to <code>/v1/incidents</code>. The report and SHA-256 stay identical. If the audit returns 429 or 503, use <code>/v1/diagnose</code> immediately. Wait for <code>Retry-After</code> before retrying a throttled audit.</p>
<h2>Post-quantum journal check</h2>
<p>Send the same journal to <code>/v1/qubi</code> or <a href="https://007x-frontend.vercel.app/#qubi">run the audit in your browser</a>. The qubi research SDK uses <a href="https://csrc.nist.gov/pubs/fips/204/final">ML-DSA-65</a> to sign the inventory and <a href="https://csrc.nist.gov/pubs/fips/203/final">ML-KEM-768</a> to establish a secret for the recipient.</p>
<p>One server process generates fresh keys, seals the journal, checks the recovered bytes and rejects a one-byte change. The response reports the key types and results. Keys and ciphertext stay on the server. This test covers journal delivery only. It provides no proof about a wallet, bridge or chain.</p>
<pre><code>curl -fsS "$API/v1/replay/million" | jq '.journal' |
  curl -fsS "$API/v1/qubi" \\
    -H 'Content-Type: application/json' --data-binary @- |
  jq '{algorithms, verified, tamperRejected, plaintextBytes, sealedBytes}'</code></pre>
<p>Use synthetic data only. Requests are limited to 64 KiB. Both audit routes share a limit of 60 requests per rolling minute per instance. The application keeps no journal history.</p>
<h2>Archived proof replay</h2>
<div class="row"><b>GET</b><a href="/v1/proofs/v14"><code>/v1/proofs/v14</code></a><span>Read the archived verifier result</span></div>
<p>Backend CI replays two qubi V14 receipts. Each passes for the original statement and fails for an alternate statement. This evidence covers the archived inputs only. No live 007X incident has a public proof here.</p>
<footer><a href="/openapi.json">OpenAPI 3.1</a><a href="/health">Engine health</a><a href="https://github.com/qubi-protocol/007x-backend">Source</a><span>007X / Simulation</span></footer>
</main></body></html>`
