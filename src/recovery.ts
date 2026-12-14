import {
  checkTransfer, evaluate, readStatus, receipt, recheckDelayMs, replay, walletGuidance,
  type Decision, type Receipt, type RecoveryEvent,
} from '@qubi-protocol/007x'

// Deterministic samples. The only transport used here is the in-memory reader below.
// Nothing in a public request can select credentials, providers or RPC endpoints.
export const cases = [
  'failed', 'refund-incomplete', 'stargate', 'xbridge', 'ambiguous', 'delivered',
  'destination', 'unrelated', 'contradictory', 'provider-only',
] as const
export type RecoveryId = typeof cases[number]

function answer(id: RecoveryId, decision: Decision, evidence: string, settlement: Receipt | null = null) {
  if (decision.submissions !== 1 || (decision.state === 'delivered') !== Boolean(settlement)) {
    throw new Error('Inconsistent recovery result')
  }
  return {
    id, decision, receipt: settlement, walletText: walletGuidance(decision), evidence,
    polling: recheckDelayMs(decision) !== null,
  }
}

const ref = { originChain: 8453, originTxHash: '0x' + 'a703'.repeat(16), quoteId: 'sim-007x-recovery' }
const origin = { chainId: ref.originChain, txHash: ref.originTxHash }
const dest = { chainId: 42161, txHash: '0x' + 'b703'.repeat(16) }
const other = { chainId: 42161, txHash: '0x' + 'c703'.repeat(16) }
const token = '0x' + 'ab'.repeat(20)
const recipient = '0x' + 'cd'.repeat(20)
const baseUnits = '250000000000'
const xbridgeRef = 'sim-007x-xbridge-02'
const rpcUrl = 'https://origin.invalid/'
const destinationUrl = 'https://destination.invalid/'
const apiKey = 'simulation'
const transferTopic = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'

function simulator(status: object, wrongRecipient = false): typeof fetch {
  return async (url, init) => {
    if (init?.method === 'GET') return Response.json(status)
    if (String(url) !== destinationUrl && String(url) !== rpcUrl) throw new Error('Unexpected fixture URL')
    const destination = String(url) === destinationUrl
    const { id, method, params } = JSON.parse(String(init?.body))
    const tx = destination ? dest : origin
    const response = (result: unknown) => Response.json({ jsonrpc: '2.0', id, result })
    if (method === 'eth_chainId') return response('0x' + tx.chainId.toString(16))
    if (method !== 'eth_getTransactionReceipt') throw new Error('Unexpected RPC method')
    if (params[0] !== tx.txHash) return response(null)
    const to = wrongRecipient ? 'ee'.repeat(20) : recipient.slice(2)
    return response({
      transactionHash: tx.txHash, status: '0x1', blockNumber: destination ? '0x2' : '0x1',
      logs: destination ? [{
        address: token, topics: [transferTopic, '0x' + '00'.repeat(12) + '11'.repeat(20), '0x' + '00'.repeat(12) + to],
        data: '0x' + BigInt(baseUnits).toString(16).padStart(64, '0'),
      }] : [],
    })
  }
}

async function destinationCase(id: 'destination' | 'unrelated' | 'contradictory' | 'provider-only' | 'xbridge',
  history?: RecoveryEvent[]) {
  const bridge = id === 'xbridge' ? 'xbridge' : 'stargate'
  const linked = id !== 'unrelated'
  // The last transaction is a swap on the correct network, never a bridge receipt.
  const raw = {
    status: 'bridge_filled', bridge, zid: id === 'xbridge' ? xbridgeRef : 'sim-007x-route-03', failure: null,
    transactions: linked ? [origin, dest, other] : [origin, other],
    steps: [
      { type: 'bridge', bridge, originChainId: 8453, destinationChainId: 42161,
        buyToken: token, settledBuyAmount: baseUnits, transactions: linked ? [origin, dest] : [origin] },
      { type: 'swap', chainId: 42161, transactions: [other] },
    ],
  }
  const { observation, decision, destination } = await checkTransfer(ref, {
    apiKey, rpcUrl, fetch: simulator(raw, id === 'contradictory'),
    destination: { chainId: 42161, token, recipient, bridge,
      ...(id === 'provider-only' ? {} : { rpcUrl: destinationUrl }) },
  })
  const note = {
    'provider-only': 'The provider reports delivery. There is no separate destination receipt check.',
    unrelated: 'The only Arbitrum hash belongs to a swap. The bridge step has no destination hash.',
    contradictory: 'The destination transaction succeeded, but its token transfer names a different recipient.',
    destination: 'Simulated RPC evidence matches the bridge leg, network, token, recipient and amount. The separate swap is ignored.',
    xbridge: 'A later check matched the xBridge delivery against the simulated Arbitrum receipt and recipient. No second payment was sent.',
  }[id]
  if (destination.status !== 'matched') return answer(id, decision, note)
  if (history) {
    const final = evaluate([...history, { kind: 'status', at: 7000, ...observation }])
    if (final.state !== decision.state || final.submissions !== 1) throw new Error('Invalid recovery history')
  }
  if (destination.txHash !== dest.txHash || destination.settledBuyAmount !== baseUnits
      || (id !== 'destination' && id !== 'xbridge')) {
    throw new Error('Unexpected sample settlement')
  }
  return answer(id, decision, note, {
    chain: 'Arbitrum', chainId: 42161, token: 'USDC', amount: (BigInt(baseUnits) / 1_000_000n).toString(),
    txHash: destination.txHash,
  })
}

export async function recoveryCase(id: RecoveryId, outcome?: 'delivered' | 'failed') {
  if (id === 'destination' || id === 'unrelated' || id === 'provider-only' || id === 'contradictory') {
    return destinationCase(id)
  }
  if (id === 'delivered' || id === 'stargate') {
    const journal = replay('retry')
    if (id === 'stargate') journal.events.pop()
    const evidence = id === 'stargate'
      ? 'Stargate reported a gas failure on the destination. The retry has no delivery receipt yet.'
      : 'The simulated Stargate retry delivered 250,000 USDC on Arbitrum. The sender submitted once.'
    return answer(id, evaluate(journal.events), evidence, receipt(journal))
  }

  const events: RecoveryEvent[] = [{ kind: 'submitted', at: 0 }]
  async function observe(fields: object) {
    const raw = { status: 'bridge_failed', transactions: [origin], ...fields }
    const observation = await readStatus(ref, { apiKey, fetch: simulator(raw) })
    events.push({ kind: 'status', at: events.length * 2000, ...observation })
  }
  const manual = { status: 'manual_action_required', reason: 'out_of_gas' }
  switch (id) {
    case 'failed':
      await observe({ bridge: 'arbitrum_bridge', zid: 'sim-007x-arb-00', failure: manual })
      await observe({ bridge: 'arbitrum_bridge', zid: 'sim-007x-arb-01', failure: { status: 'failed', reason: 'out_of_gas' } })
      return answer(id, evaluate(events), 'An Arbitrum Bridge retry was followed by a permanent failure. Automatic tracking has stopped.')
    case 'xbridge':
      // 0x does not expose a unique rejection flag. A rejection can still look like manual recovery.
      await observe({ bridge: 'xbridge', zid: xbridgeRef, failure: { status: 'manual_action_required', reason: 'internal' } })
      if (outcome === 'delivered') return destinationCase(id, events)
      if (outcome === 'failed') {
        // This update omits the reference. Preserve the last one for this same transfer.
        await observe({ bridge: 'xbridge', failure: { status: 'failed', reason: 'internal' } })
        return answer(id, evaluate(events), 'The next simulated status reports permanent failure. Tracking has stopped.')
      }
      return answer(id, evaluate(events), 'xBridge may still deliver or reject the message. Check the original transfer again and keep the support reference.')
    case 'ambiguous':
      await observe({ zid: 'sim-007x-unknown-04', failure: manual })
      return answer(id, evaluate(events), 'The provider did not identify the bridge. This status alone cannot confirm a retry.')
    case 'refund-incomplete':
      await observe({ bridge: 'across_v4', zid: 'sim-007x-across-05', failure: {
        status: 'refund_succeeded', reason: 'expired', recovery: { token, chainId: 8453, settledAmount: null },
      } })
      return answer(id, evaluate(events), 'The provider reports a refund but has not supplied the amount returned. The case stays open.')
  }
}
