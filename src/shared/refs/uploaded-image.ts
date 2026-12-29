import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { mimeTypeFromImageExt } from './image-formats'

export { REFERENCE_IMAGE_EXTENSIONS, mimeTypeFromImageExt } from './image-formats'

export function readUploadedImage(filePath: string): { name: string; mimeType: string; bytes: Buffer; base64: string } {
  const bytes = readFileSync(filePath)
  const mimeType = mimeTypeFromImageExt(filePath)
  return {
    name: basename(filePath),
    mimeType,
    bytes,
    base64: bytes.toString('base64')
  }
}
