import { ascii, read, requireValid, uint64 } from './binary'
import { capture, collect, extractMake, extractModel, summarizeExif, value } from './tiff'

export type IsoBmffInfo = {
  format: 'HEIC' | 'AVIF'
  width: number
  height: number
  orientation: number
  hasAlpha: boolean
  animated: boolean
  model: string
  make: string
  meta: ReturnType<typeof capture>
  exif: ReturnType<typeof summarizeExif>
  segments: string[]
  exifOffset?: number
  exifLength?: number
}

function readUintN(v: DataView, at: number, bytes: number): number {
  if (bytes === 0) return 0
  if (bytes === 4) return v.getUint32(at)
  if (bytes === 8) return uint64(v, at)
  if (bytes === 2) return v.getUint16(at)
  if (bytes === 1) return v.getUint8(at)
  throw Error('Unsupported integer size in ISO BMFF')
}

export async function inspectISOBMFF(file: Blob): Promise<IsoBmffInfo> {
  requireValid(file.size >= 16, 'Truncated image container.')
  const head = await read(file, 0, Math.min(file.size, 64))
  const ftypSize = head.getUint32(0)
  requireValid(ascii(head, 4, 4) === 'ftyp' && ftypSize >= 16 && ftypSize <= Math.min(file.size, 4096),
    'Not a valid HEIC or AVIF file.')
  const ftyp = ftypSize <= 64 ? head : await read(file, 0, ftypSize)
  const major = ascii(ftyp, 8, 4)
  const brands = new Set<string>([major])
  for (let p = 16; p + 4 <= ftypSize; p += 4) brands.add(ascii(ftyp, p, 4))

  const isHeic = ['heic', 'heix', 'hevc', 'hevx'].some(b => brands.has(b))
  const isAvif = ['avif', 'avis'].some(b => brands.has(b))
  requireValid(isHeic || isAvif, 'Select a valid HEIC or AVIF image.')
  const format: 'HEIC' | 'AVIF' = isAvif && !isHeic ? 'AVIF' : 'HEIC'
  const animated = major === 'avis' || major === 'hevc' || brands.has('msf1')

  // Walk top-level boxes to locate `meta` cleanly without touching `mdat`.
  let pos = ftypSize, boxes = 0
  let metaSpan: { offset: number; length: number } | undefined
  while (pos + 8 <= file.size) {
    requireValid(++boxes <= 1024, 'Too many container boxes.')
    const bh = await read(file, pos, Math.min(16, file.size - pos))
    const rawSize = bh.getUint32(0)
    const type = ascii(bh, 4, 4)
    const hdrLen = rawSize === 1 ? 16 : 8
    const boxSize = rawSize === 1 ? uint64(bh, 8) : rawSize || (file.size - pos)
    requireValid(boxSize >= hdrLen && pos + boxSize <= file.size, 'Invalid container box size.')
    if (type === 'meta') {
      metaSpan = { offset: pos + hdrLen, length: boxSize - hdrLen }
      break
    }
    pos += boxSize
  }
  requireValid(metaSpan && metaSpan.length >= 12 && metaSpan.length <= 4 * 1024 * 1024,
    'Missing metadata box in ' + format + ' image.')

  const metaBuf = await read(file, metaSpan.offset, metaSpan.length)
  let primaryId = 0
  const itemTypes = new Map<number, string>()
  const mimeTypes = new Map<number, string>()
  const itemLocs = new Map<number, { method: number; offset: number; length: number }>()
  let idatOffset = 0
  let hasAlpha = false
  let hasXmp = false
  let hasIcc = false
  const propList: { type: string; width?: number; height?: number; angle?: number; axis?: number }[] = []
  const itemProps = new Map<number, number[]>()

  function parseMetaChildren(start: number, end: number) {
    let p = start
    while (p + 8 <= end) {
      const sz = metaBuf.getUint32(p)
      const tp = ascii(metaBuf, p + 4, 4)
      const hLen = sz === 1 ? 16 : 8
      const bLen = sz === 1 ? uint64(metaBuf, p + 8) : sz || (end - p)
      if (bLen < hLen || p + bLen > end) break
      const cStart = p + hLen, cEnd = p + bLen
      if (tp === 'pitm' && cEnd - cStart >= 6) {
        const ver = metaBuf.getUint8(cStart)
        primaryId = ver === 0 ? metaBuf.getUint16(cStart + 4) : metaBuf.getUint32(cStart + 4)
      } else if (tp === 'idat') {
        idatOffset = metaSpan!.offset + cStart
      } else if (tp === 'iinf' && cEnd - cStart >= 6) {
        const ver = metaBuf.getUint8(cStart)
        const count = ver === 0 ? metaBuf.getUint16(cStart + 4) : metaBuf.getUint32(cStart + 4)
        let ip = cStart + (ver === 0 ? 6 : 8)
        for (let k = 0; k < Math.min(count, 4096) && ip + 8 <= cEnd; k++) {
          const isz = metaBuf.getUint32(ip)
          const itp = ascii(metaBuf, ip + 4, 4)
          if (isz < 8 || ip + isz > cEnd) break
          if (itp === 'infe' && isz >= 16) {
            const iv = metaBuf.getUint8(ip + 8)
            if (iv === 2 || iv === 3) {
              const id = iv === 2 ? metaBuf.getUint16(ip + 12) : metaBuf.getUint32(ip + 12)
              const tOff = iv === 2 ? ip + 16 : ip + 18
              if (tOff + 4 <= ip + isz) {
                const itype = ascii(metaBuf, tOff, 4)
                itemTypes.set(id, itype)
                if (itype === 'mime') {
                  const rest = ascii(metaBuf, tOff + 4, ip + isz - (tOff + 4))
                  mimeTypes.set(id, rest)
                  if (rest.includes('rdf+xml')) hasXmp = true
                }
              }
            }
          }
          ip += isz
        }
      } else if (tp === 'iloc' && cEnd - cStart >= 8) {
        const ver = metaBuf.getUint8(cStart)
        const b4 = metaBuf.getUint8(cStart + 4), b5 = metaBuf.getUint8(cStart + 5)
        const offSz = b4 >> 4, lenSz = b4 & 0xf, baseSz = b5 >> 4, idxSz = ver >= 1 ? (b5 & 0xf) : 0
        const count = ver < 2 ? metaBuf.getUint16(cStart + 6) : metaBuf.getUint32(cStart + 6)
        let lp = cStart + (ver < 2 ? 8 : 10)
        for (let k = 0; k < Math.min(count, 4096) && lp + 6 <= cEnd; k++) {
          const id = ver < 2 ? metaBuf.getUint16(lp) : metaBuf.getUint32(lp)
          lp += ver < 2 ? 2 : 4
          const method = ver === 1 || ver === 2 ? (metaBuf.getUint16(lp) & 0xf) : 0
          if (ver === 1 || ver === 2) lp += 2
          lp += 2 // data_reference_index
          if (lp + baseSz + 2 > cEnd) break
          const baseOff = readUintN(metaBuf, lp, baseSz)
          lp += baseSz
          const extCount = metaBuf.getUint16(lp)
          lp += 2
          let firstOff = 0, firstLen = 0
          for (let e = 0; e < extCount && lp + idxSz + offSz + lenSz <= cEnd; e++) {
            lp += idxSz
            const eo = readUintN(metaBuf, lp, offSz)
            lp += offSz
            const el = readUintN(metaBuf, lp, lenSz)
            lp += lenSz
            if (e === 0) { firstOff = baseOff + eo; firstLen = el }
          }
          if (firstLen > 0) itemLocs.set(id, { method, offset: firstOff, length: firstLen })
        }
      } else if (tp === 'iprp') {
        parseIprp(cStart, cEnd)
      }
      p += bLen
    }
  }

  function parseIprp(start: number, end: number) {
    let p = start
    while (p + 8 <= end) {
      const sz = metaBuf.getUint32(p)
      const tp = ascii(metaBuf, p + 4, 4)
      if (sz < 8 || p + sz > end) break
      if (tp === 'ipco') {
        let q = p + 8
        while (q + 8 <= p + sz) {
          const psz = metaBuf.getUint32(q)
          const ptp = ascii(metaBuf, q + 4, 4)
          if (psz < 8 || q + psz > p + sz) break
          if (ptp === 'ispe' && psz >= 20) {
            propList.push({ type: 'ispe', width: metaBuf.getUint32(q + 12), height: metaBuf.getUint32(q + 16) })
          } else if (ptp === 'irot' && psz >= 9) {
            propList.push({ type: 'irot', angle: metaBuf.getUint8(q + 8) & 3 })
          } else if (ptp === 'imir' && psz >= 9) {
            propList.push({ type: 'imir', axis: metaBuf.getUint8(q + 8) & 1 })
          } else if (ptp === 'auxC' && psz > 12) {
            const urn = ascii(metaBuf, q + 12, psz - 12)
            if (/alpha|auxid:1/i.test(urn)) hasAlpha = true
            propList.push({ type: ptp })
          } else if (ptp === 'colr' && psz >= 12) {
            const cType = ascii(metaBuf, q + 8, 4)
            if (cType === 'prof' || cType === 'rICC') hasIcc = true
            propList.push({ type: ptp })
          } else {
            propList.push({ type: ptp })
          }
          q += psz
        }
      } else if (tp === 'ipma' && sz >= 16) {
        const ver = metaBuf.getUint8(p + 8), flags = metaBuf.getUint8(p + 11)
        const count = metaBuf.getUint32(p + 12)
        let mp = p + 16
        for (let k = 0; k < Math.min(count, 4096) && mp + 3 <= p + sz; k++) {
          const id = ver < 1 ? metaBuf.getUint16(mp) : metaBuf.getUint32(mp)
          mp += ver < 1 ? 2 : 4
          if (mp >= p + sz) break
          const assocCount = metaBuf.getUint8(mp++)
          const indices: number[] = []
          for (let a = 0; a < assocCount && mp < p + sz; a++) {
            if (flags & 1) {
              if (mp + 2 > p + sz) break
              indices.push(metaBuf.getUint16(mp) & 0x7fff)
              mp += 2
            } else {
              indices.push(metaBuf.getUint8(mp++) & 0x7f)
            }
          }
          itemProps.set(id, indices)
        }
      }
      p += sz
    }
  }

  parseMetaChildren(4, metaBuf.byteLength)

  let rawW = 0, rawH = 0, irotAngle = 0
  const primaryIndices = itemProps.get(primaryId) ?? []
  for (const idx of primaryIndices) {
    const prop = propList[idx - 1]
    if (!prop) continue
    if (prop.type === 'ispe' && prop.width && prop.height) {
      rawW = prop.width
      rawH = prop.height
    } else if (prop.type === 'irot' && prop.angle !== undefined) {
      irotAngle = prop.angle
    }
  }
  if (!rawW || !rawH) {
    const firstIspe = propList.find(pr => pr.type === 'ispe' && pr.width && pr.height)
    if (firstIspe) { rawW = firstIspe.width!; rawH = firstIspe.height! }
  }
  requireValid(rawW > 0 && rawH > 0, 'Missing image dimensions in ' + format + ' container.')

  const meta = capture()
  let exifOrientation = 1
  let exifOffset: number | undefined
  let exifLength: number | undefined
  for (const [id, tp] of itemTypes) {
    if (tp !== 'Exif') continue
    const loc = itemLocs.get(id)
    if (!loc || loc.length > 262144) continue
    const absOffset = loc.method === 1 ? idatOffset + loc.offset : loc.offset
    if (absOffset + loc.length > file.size || loc.length < 12) continue
    exifOffset = absOffset
    exifLength = loc.length
    const exifView = await read(file, absOffset, loc.length)
    const tiffOffsetPrefix = exifView.getUint32(0)
    let start = 4 + tiffOffsetPrefix
    if (start + 8 > exifView.byteLength) {
      const bytes = new Uint8Array(exifView.buffer, exifView.byteOffset, exifView.byteLength)
      const idx = bytes.findIndex((_, i) => i + 8 <= bytes.length &&
        ((bytes[i] === 0x4d && bytes[i + 1] === 0x4d && bytes[i + 2] === 0 && bytes[i + 3] === 0x2a) ||
         (bytes[i] === 0x49 && bytes[i + 1] === 0x49 && bytes[i + 2] === 0x2a && bytes[i + 3] === 0)))
      start = idx >= 0 ? idx : -1
    }
    if (start >= 0 && start + 8 <= exifView.byteLength) {
      try {
        const fields = collect(meta, new DataView(exifView.buffer, exifView.byteOffset + start, exifView.byteLength - start))
        exifOrientation = value(fields, 274) ?? 1
      } catch { /* ignore malformed optional EXIF item */ }
    }
    break
  }

  // `irot` (CCW 90 * angle) defines the physical display rotation of the coded grid:
  // angle 1 (90° CCW) = EXIF 8, angle 2 (180°) = EXIF 3, angle 3 (270° CCW / 90° CW) = EXIF 6.
  const irotOrient = irotAngle === 1 ? 8 : irotAngle === 2 ? 3 : irotAngle === 3 ? 6 : 1
  const swap = irotOrient >= 5
  const width = swap ? rawH : rawW
  const height = swap ? rawW : rawH
  const exif = summarizeExif(meta)
  const segments: string[] = []
  if (exifLength) segments.push('EXIF')
  if (exif?.hasGps) segments.push('GPS')
  if (hasXmp) segments.push('XMP')
  if (hasIcc) segments.push('ICC Profile')

  return {
    format,
    width,
    height,
    orientation: irotAngle ? 1 : (exifOrientation >= 1 && exifOrientation <= 8 ? exifOrientation : 1),
    hasAlpha,
    animated,
    make: extractMake(meta),
    model: extractModel(meta),
    meta,
    exif,
    segments,
    exifOffset,
    exifLength
  }
}
