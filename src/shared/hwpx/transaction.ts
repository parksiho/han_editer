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
  private mutationChain: Promise<void> = Promise.resolve()

  constructor(pkg: HwpxPackage, originalBytes: Buffer) {
    this.current = pkg
    this.originalBytes = originalBytes
  }

  get revision(): number {
    return this.revisionValue
  }

  async waitForIdle(): Promise<void> {
    await this.mutationChain
  }

  private enqueueMutation<T>(work: () => Promise<T>): Promise<T> {
    const run = this.mutationChain.then(work, work)
    this.mutationChain = run.then(
      () => undefined,
      () => undefined
    )
    return run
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
    return this.enqueueMutation(() => this.applyTurnNow(ops))
  }

  async undo(): Promise<PatchTransaction | null> {
    return this.enqueueMutation(() => this.undoNow())
  }

  async redo(): Promise<PatchTransaction | null> {
    return this.enqueueMutation(() => this.redoNow())
  }

  private async applyTurnNow(ops: PatchOp[]): Promise<PatchTransaction> {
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
      this.revisionValue += 1
      this.undoStack.push(tx)
      this.redoStack = []
      return tx
    } catch (error) {
      this.current = await restorePackage(beforeBytes)
      throw error instanceof Error ? error : new PatchError(String(error))
    }
  }

  private async undoNow(): Promise<PatchTransaction | null> {
    const tx = this.undoStack[this.undoStack.length - 1]
    if (!tx) return null
    const restored = await restorePackage(tx.beforeBytes)
    this.undoStack.pop()
    this.current = restored
    this.revisionValue += 1
    this.redoStack.push(tx)
    return tx
  }

  private async redoNow(): Promise<PatchTransaction | null> {
    const tx = this.redoStack[this.redoStack.length - 1]
    if (!tx) return null
    const restored = await restorePackage(tx.afterBytes)
    this.redoStack.pop()
    this.current = restored
    this.revisionValue += 1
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
