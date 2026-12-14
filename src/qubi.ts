import {
  auditBatch, batchDigest, decodeBatch, encodeBatch, inventoryDigest,
  issueInventory, keygen, openBatchItem, sealBatch, version,
} from '@qubi-protocol/sdk'
import type { IncidentReport, Journal } from '@qubi-protocol/007x'

/** Accept only a reconstructed fixture or the SDK report derived from it. */
export function verifyWithQubi(record: Journal | IncidentReport) {
  const owner = keygen('authority')
  const recipient = keygen('recipient')
  const algorithms = {
    signature: String(owner.publicKey.asymmetricKeyType).toUpperCase(),
    encapsulation: String(recipient.publicKey.asymmetricKeyType).toUpperCase(),
  }
  if (algorithms.signature !== 'ML-DSA-65' || algorithms.encapsulation !== 'ML-KEM-768') {
    throw new Error('Unexpected qubi key types')
  }
  const incident = 'journal' in record
  const scope = { id: incident ? '007x-incident' : '007x-simulation', epoch: 1 }
  const itemId = incident ? '007x-incident.json' : '007x-journal.json'
  const plaintext = Buffer.from(JSON.stringify(record))
  const items = [{ id: itemId, plaintext, recipientPublicKeys: [recipient.publicKey] }]
  const inventory = issueInventory({ ...scope, signingKey: owner.privateKey, items })
  const trust = {
    ...scope, authorityPublicKey: owner.publicKey,
    inventoryDigest: inventoryDigest(inventory.signedInventory),
  }
  const sealed = sealBatch({ inventory, trust, items })
  const expectedDigest = batchDigest(sealed)
  const delivery = encodeBatch(sealed)
  const batch = decodeBatch(delivery)
  const audit = auditBatch({
    batch, trust, inventory, expectedDigest, recipientPrivateKeys: [recipient.privateKey],
  })
  const item = audit.items[0]
  if (audit.itemCount !== 1 || item?.id !== itemId || item.recipientCount !== 1
      || item.plaintextBytes !== plaintext.length) throw new Error('Unexpected qubi audit coverage')

  const pins = { trust, expectedDigest, itemId, privateKey: recipient.privateKey }
  const restored = openBatchItem({ ...pins, batch })
  if (!restored.equals(plaintext)) throw new Error('Recovered record differs from the approved bytes')

  // An independent challenge within this request. Preserve the accepted digest.
  const changed = decodeBatch(delivery)
  const body = changed.items[0]!.envelope.body
  body[0] = body[0]! ^ 1
  let tamperRejected = false
  try {
    openBatchItem({ ...pins, batch: changed })
  } catch {
    tamperRejected = true
  }
  if (!tamperRejected) throw new Error('Modified batch was accepted')
  return {
    qubiVersion: version, algorithms, verified: true, tamperRejected,
    plaintextBytes: plaintext.length, sealedBytes: delivery.length,
    acceptedDigest: expectedDigest.toString('hex'),
  }
}
