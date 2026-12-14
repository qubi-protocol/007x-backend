// Type declarations for the runtime exports used from the JavaScript SDK 0.1.2.
declare module '@qubi-protocol/sdk' {
  import type { KeyObject } from 'node:crypto'

  interface Trust {
    id: string
    epoch: number
    authorityPublicKey: KeyObject
    inventoryDigest: Buffer
  }

  interface Item {
    id: string
    plaintext: Buffer
    recipientPublicKeys: KeyObject[]
  }

  interface Inventory {
    signedInventory: { payload: Buffer, signature: Buffer }
    opening: unknown
  }

  interface Batch {
    items: { id: string, envelope: { body: Buffer } }[]
  }

  interface Verification {
    batch: Batch
    trust: Trust
    expectedDigest: Buffer
  }

  export const version: string
  export function keygen(role: 'authority' | 'recipient'): { publicKey: KeyObject, privateKey: KeyObject }
  export function issueInventory(input: {
    id: string, epoch: number, signingKey: KeyObject, items: Item[]
  }): Inventory
  export function inventoryDigest(signed: Inventory['signedInventory']): Buffer
  export function sealBatch(input: { inventory: Inventory, trust: Trust, items: Item[] }): Batch
  export function encodeBatch(batch: Batch): Buffer
  export function decodeBatch(bytes: Buffer): Batch
  export function batchDigest(batch: Batch): Buffer
  export function auditBatch(input: Verification & {
    inventory: Inventory, recipientPrivateKeys: KeyObject[]
  }): { itemCount: number, items: { id: string, recipientCount: number, plaintextBytes: number }[] }
  export function openBatchItem(input: Verification & { itemId: string, privateKey: KeyObject }): Buffer
}
