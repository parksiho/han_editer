import type { DocumentChange, PatchOp } from '../types'
import { HwpxPackage, saveHwpxPackage } from './package'
import { applyOps, dryRunOps, PatchError } from './patcher'
import { indexHwpxPackage } from './indexer'
import type { DocumentIndex, PatchPreview } from '../types'

export interface PatchTransaction {
  id: string
  ops: PatchOp[]
  changes: DocumentChange[]
  beforeBytes: Buffer
  afterBytes: Buffer
}

export class PatchHistory {
  private undoStack: PatchTransaction[] = []
  private redoStack: PatchTransaction[] = []
  current: HwpxPackage
  private originalBytes: Buffer
  private revisionValue = 0

  constructor(pkg: HwpxPackage, originalBytes: Buffer) {
    this.current = pkg
    this.originalBytes = originalBytes
  }

  get revision(): number {
    return this.revisionValue
  }

  get undoCount(): number {
    return this.undoStack.length
  }

  get redoCount(): number {
    return this.redoStack.length
  }

  index(): DocumentIndex {
    return indexHwpxPackage(this.current)
  }

  preview(ops: PatchOp[]): PatchPreview[] {
    return dryRunOps(this.current, ops)
  }

  async applyTurn(ops: PatchOp[]): Promise<PatchTransaction> {
    this.revisionValue += 1
    const beforeBytes = await saveHwpxPackage(this.current)
    const working = this.current.clone()
    try {
      dryRunOps(working, ops)
      const changes = applyOps(working, ops)
      const afterBytes = await saveHwpxPackage(working)
      const tx: PatchTransaction = {
        id: `tx-${Date.now()}-${this.undoStack.length + 1}`,
        ops,
        changes,
        beforeBytes,
        afterBytes
      }
      this.current = working
      this.undoStack.push(tx)
      this.redoStack = []
      return tx
    } catch (error) {
      this.current = await restorePackage(beforeBytes)
      throw error instanceof Error ? error : new PatchError(String(error))
    }
  }

  async undo(): Promise<PatchTransaction | null> {
    const tx = this.undoStack.pop()
    if (!tx) return null
    this.revisionValue += 1
    this.current = await restorePackage(tx.beforeBytes)
    this.redoStack.push(tx)
    return tx
  }

  async redo(): Promise<PatchTransaction | null> {
    const tx = this.redoStack.pop()
    if (!tx) return null
    this.revisionValue += 1
    this.current = await restorePackage(tx.afterBytes)
    this.undoStack.push(tx)
    return tx
  }

  allChanges(): DocumentChange[] {
    return this.undoStack.flatMap((tx) => tx.changes)
  }

  original(): Buffer {
    return this.originalBytes
  }
}

async function restorePackage(bytes: Buffer): Promise<HwpxPackage> {
  const { loadHwpxPackage } = await import('./package')
  return loadHwpxPackage(bytes)
}
