import { read, requireValid, ascii, windowSize } from './binary'
import { capture, collect, value, type Capture, exifSegment } from './tiff'

/** Walk markers through every entropy-coded scan, including stuffed FF and restart markers. */
export async function inspectJPEG(blob: Blob) {
  requireValid((await read(blob, 0, 2)).getUint16(0) === 0xffd8, 'Missing JPEG SOI')
  let at = 2, width = 0, height = 0, scans = 0, orientation = 0, markers = 0
  let quant = false, huffman = false, iccParts = 0, iccTotal = 0
  const meta = capture()
  const remove: [number, number][] = []
  while (at < blob.size) {
    requireValid(++markers <= 4096, 'Too many JPEG segments')
    const start = at
    const head = await read(blob, at, Math.min(blob.size-at, 64))
    let i = 0
    while (head.getUint8(i) === 255) i++
    requireValid(i > 0, 'Invalid JPEG marker')
    const code = head.getUint8(i++)
    at += i
    if (code === 217) {
      requireValid(at === blob.size && scans && width && height && quant && huffman && iccParts === iccTotal,
        'Incomplete JPEG or trailing data')
      return { width, height, orientation, meta, remove }
    }
    const length = head.getUint16(i)
    requireValid(length >= 2 && at <= blob.size-length, 'Truncated JPEG segment')
    const segment = await read(blob, at+2, length-2)
    const size = segment.byteLength
    const starts = (s: string) => size >= s.length && ascii(segment,0,s.length) === s
    at += length
    if ([192,193,194].includes(code)) {
      requireValid(!width && segment.getUint8(0) === 8, 'Unsupported JPEG precision')
      height = segment.getUint16(1)
      width = segment.getUint16(3)
      const components = segment.getUint8(5)
      requireValid(width && height && [1,3,4].includes(components) && size === 6 + 3*components, 'Invalid SOF')
    } else if (code === 219) {
      requireValid(size >= 65, 'Invalid quantization table')
      quant = true
    } else if (code === 196) {
      requireValid(size >= 18, 'Invalid Huffman table')
      huffman = true
    } else if (code === 218) {
      requireValid(width && size === 4 + 2*segment.getUint8(0) && size >= 6, 'Invalid scan')
      scans++
      const entropy = at
      while (at < blob.size) {
        const chunk = await read(blob, at, Math.min(windowSize, blob.size-at))
        const bytes = new Uint8Array(chunk.buffer)
        let p = 0
        for (; p < bytes.length; p++) {
          if (bytes[p] !== 255) continue
          const next = p+1 < bytes.length ? bytes[p+1] : (await read(blob, at+p+1,1)).getUint8(0)
          if (next !== 0 && !(next >= 208 && next <= 215)) break
          p++
        }
        at += p
        if (p < bytes.length) break
      }
      requireValid(at > entropy, 'Empty scan')
    } else if (code === 254 || (code >= 224 && code <= 239)) {
      if (code === 225 && starts('Exif\0\0')) {
        const fields = collect(meta, new DataView(segment.buffer, 6))
        const tag = value(fields, 274)
        if (tag !== undefined) {
          requireValid(tag >= 1 && tag <= 8 && (!orientation || tag === orientation), 'Invalid orientation')
          orientation = tag
        }
      }
      if (code === 226 && starts('ICC_PROFILE\0')) {
        const seq = segment.getUint8(12), total = segment.getUint8(13)
        requireValid(seq === ++iccParts && total >= seq && (!iccTotal || iccTotal === total)
          && (seq !== 1 || (size >= 142 && ascii(segment,50,4) === 'acsp')), 'Invalid ICC profile')
        iccTotal = total
      } else if (code === 226 && starts('MPF\0')) throw Error('Compound JPEG is unsupported')
      else if (!(code === 224 && starts('JFIF\0') && size === 14 && segment.getUint16(12) === 0) &&
               !(code === 238 && starts('Adobe') && size === 12)) remove.push([start,at])
    } else requireValid(code === 221 && size === 2, 'Unsupported JPEG marker')
  }
  throw Error('Missing JPEG EOI')
}

export async function verifiedJPEG(blob: Blob, width: number, height: number, strip = false, keep?: Capture) {
  const check = async (file: Blob) => {
    const info = await inspectJPEG(file)
    requireValid(info.width === width && info.height === height, 'Unexpected output dimensions')
    return info
  }
  const info = await check(blob)
  if (!strip && !keep) return blob.slice(0, blob.size, 'image/jpeg')
  requireValid(info.orientation <= 1, 'Rotate the photo before removing orientation')
  const parts: BlobPart[] = [blob.slice(0,2)]
  if (keep) parts.push(exifSegment(keep))
  let from = 2
  for (const [start,end] of info.remove) {
    parts.push(blob.slice(from,start))
    from = end
  }
  parts.push(blob.slice(from))
  const output = new Blob(parts, { type: 'image/jpeg' })
  const final = await check(output)
  if (strip) requireValid(!final.remove.length && !final.meta.gps.size, 'Metadata verification failed')
  return output
}
