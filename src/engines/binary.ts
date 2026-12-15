export function requireValid(ok: unknown, reason = 'Invalid binary structure'): asserts ok {
  if (!ok) throw new Error(reason)
}
export const windowSize = 1024 * 1024

export async function read(blob: Blob, start: number, size: number) {
  requireValid(Number.isSafeInteger(start) && start >= 0 && Number.isSafeInteger(size)
    && size >= 0 && size <= windowSize && start <= blob.size - size, 'Invalid byte range')
  const bytes = await blob.slice(start, start + size).arrayBuffer()
  requireValid(bytes.byteLength === size, 'Incomplete file read')
  return new DataView(bytes)
}

export function ascii(view: DataView, start: number, length: number) {
  return new TextDecoder('latin1').decode(new Uint8Array(view.buffer, view.byteOffset + start, length))
}

export function uint64(view: DataView, offset: number) {
  const n = Number(view.getBigUint64(offset))
  requireValid(Number.isSafeInteger(n), 'Offset exceeds safe file range')
  return n
}
