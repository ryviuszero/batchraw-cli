import { ascii, requireValid } from './binary'

export type Field = { type: number; count: number; bytes: Uint8Array<ArrayBuffer>; values: number[] }
export type Fields = Map<number, Field>
const sizes = [0,1,1,2,4,8,1,1,2,4,8]

/** Offsets are relative to the TIFF header. Normalize individual numeric words to LE for output. */
export function directory(view: DataView, offset?: number) {
  const order = ascii(view, 0, 2)
  const le = order === 'II'
  requireValid((le || order === 'MM') && view.getUint16(2, le) === 42, 'Invalid TIFF header')
  const start = offset ?? view.getUint32(4, le)
  const n = view.getUint16(start, le)
  requireValid(start >= 8 && n <= 1024 && start + 2 + n * 12 <= view.byteLength, 'Invalid EXIF directory')
  const fields: Fields = new Map()
  let allocated = 0
  for (let i = 0; i < n; i++) {
    const p = start + 2 + i * 12
    const tag = view.getUint16(p, le)
    const type = view.getUint16(p + 2, le)
    const count = view.getUint32(p + 4, le)
    const size = sizes[type] * count
    if (!size || size > 65535 || type === 7) continue
    const at = size <= 4 ? p + 8 : view.getUint32(p + 8, le)
    if (at > view.byteLength - size) continue
    allocated += size
    requireValid(allocated <= 1024 * 1024, 'Overlapping TIFF data')
    const bytes = new Uint8Array(view.buffer, view.byteOffset + at, size).slice()
    const word = Math.min(4, sizes[type])
    if (!le && word > 1) for (let j = 0; j < size; j += word) bytes.subarray(j, j + word).reverse()
    const data = new DataView(bytes.buffer)
    const values: number[] = []
    for (let j = 0; j < size; j += sizes[type]) {
      const number = word === 1 ? bytes[j] : word === 2 ? data.getUint16(j, true) :
        type >= 9 ? data.getInt32(j, true) : data.getUint32(j, true)
      values.push(sizes[type] === 8 ? (data.getUint32(j + 4, true) ? number / data.getUint32(j + 4, true) : 0) : number)
    }
    fields.set(tag, { type, count, bytes, values })
  }
  return { fields, le }
}

export const value = (fields: Fields, tag: number) => fields.get(tag)?.values[0]
export type Capture = { main: Fields; photo: Fields; gps: Fields }
export type ExifSummary = {
  make?: string
  model?: string
  exposure?: string
  aperture?: string
  iso?: number
  focal?: string
  date?: string
  dateCompact?: string
  timeCompact?: string
  hasGps?: boolean
  gpsLat?: number
  gpsLon?: number
  gpsCoords?: string
  gpsAlt?: string
}
export function capture(): Capture {
  return { main: new Map(), photo: new Map(), gps: new Map() }
}
const textField = (fields: Fields, tag: number) => {
  const bytes = fields.get(tag)?.bytes
  if (!bytes?.length) return ''
  return new TextDecoder().decode(bytes).split('\0')[0].trim().slice(0, 100)
}
export function extractMake(meta: Capture) {
  return textField(meta.main, 271)
}
export function extractModel(meta: Capture) {
  return textField(meta.main, 272)
}
function dmsToDecimal(vals: number[] | undefined, ref: string) {
  if (!vals || vals.length < 3 || vals.some(v => !Number.isFinite(v))) return undefined
  const dec = vals[0] + vals[1] / 60 + vals[2] / 3600
  if (!Number.isFinite(dec)) return undefined
  return /^[SW]/i.test(ref) ? -Math.abs(dec) : Math.abs(dec)
}
export function summarizeExif(meta: Capture): ExifSummary | undefined {
  const summary: ExifSummary = {}
  const make = extractMake(meta)
  if (make) summary.make = make
  const model = extractModel(meta)
  if (model) summary.model = model
  const exp = value(meta.photo, 33434)
  if (typeof exp === 'number' && Number.isFinite(exp) && exp > 0) {
    summary.exposure = exp < 0.35
      ? '1/' + Math.max(1, Math.round(1 / exp)) + 's'
      : Number(exp.toFixed(exp < 10 ? 1 : 0)) + 's'
  }
  const fnum = value(meta.photo, 33437)
  if (typeof fnum === 'number' && Number.isFinite(fnum) && fnum > 0) {
    summary.aperture = 'f/' + Number(fnum.toFixed(1))
  }
  const iso = value(meta.photo, 34855)
  if (typeof iso === 'number' && Number.isFinite(iso) && iso > 0) {
    summary.iso = Math.round(iso)
  }
  const fl = value(meta.photo, 37386)
  if (typeof fl === 'number' && Number.isFinite(fl) && fl > 0) {
    summary.focal = Number(fl.toFixed(1)) + 'mm'
  }
  const rawDate = meta.photo.get(36867)?.bytes ?? meta.main.get(306)?.bytes
  if (rawDate?.length) {
    const text = new TextDecoder().decode(rawDate).split('\0')[0].trim()
    const match = /^(\d{4}):(\d{2}):(\d{2})\s+(\d{2}):(\d{2})(?::(\d{2}))?/.exec(text)
    if (match) {
      summary.date = `${match[1]}-${match[2]}-${match[3]} ${match[4]}:${match[5]}`
      summary.dateCompact = `${match[1]}${match[2]}${match[3]}`
      summary.timeCompact = `${match[4]}${match[5]}${match[6] ?? '00'}`
    }
  }
  if (meta.gps.has(2) || meta.gps.has(4) || meta.gps.size > 1) {
    summary.hasGps = true
    const latRef = textField(meta.gps, 1) || 'N'
    const lonRef = textField(meta.gps, 3) || 'E'
    const lat = dmsToDecimal(meta.gps.get(2)?.values, latRef)
    const lon = dmsToDecimal(meta.gps.get(4)?.values, lonRef)
    if (lat !== undefined && lon !== undefined) {
      summary.gpsLat = Number(lat.toFixed(6))
      summary.gpsLon = Number(lon.toFixed(6))
      summary.gpsCoords = `${Math.abs(lat).toFixed(5)}° ${lat < 0 ? 'S' : 'N'}, ${Math.abs(lon).toFixed(5)}° ${lon < 0 ? 'W' : 'E'}`
    }
    const alt = value(meta.gps, 6)
    if (typeof alt === 'number' && Number.isFinite(alt)) {
      const altRef = value(meta.gps, 5) === 1 ? -1 : 1
      summary.gpsAlt = Math.round(alt * altRef) + ' m'
    }
  }
  return Object.keys(summary).length ? summary : undefined
}
export function collect(meta: Capture, view: DataView, group: keyof Capture = 'main') {
  const { fields } = directory(view)
  const tags = { main: [271,272,306], photo: [33434,33437,34855,36867,37386], gps: [0,1,2,3,4,5,6,7,29] }
  for (const tag of tags[group]) {
    const field = fields.get(tag)
    if (field && field.count <= 256) meta[group].set(tag, field)
  }
  if (group === 'main') {
    for (const [pointer, name] of [[34665, 'photo'], [34853, 'gps']] as const) {
      const at = value(fields, pointer)
      if (at) {
        const sub = directory(view, at).fields
        for (const tag of tags[name]) {
          const field = sub.get(tag)
          if (field && field.count <= 256) meta[name].set(tag, field)
        }
      }
    }
  }
  return fields
}

// Rebuild selected capture fields. Never reuse offsets, orientation, maker notes or thumbnails.
export function exifSegment(meta: Capture) {
  const out = new Uint8Array(65537)
  out.set([255,225,0,0,69,120,105,102,0,0,73,73,42,0,8,0,0,0])
  const d = new DataView(out.buffer, 10)
  const put = (p: number, v: number) => d.setUint32(p, v, true)
  let cursor = 8
  function write(fields: Fields, children: [number,Fields][] = []) {
    const start = cursor
    const keys = [...fields.keys(), ...children.map(c => c[0])].sort((a,b) => a-b)
    d.setUint16(start, keys.length, true)
    cursor += 6 + keys.length * 12
    keys.forEach((tag,i) => {
      const p = start + 2 + 12*i
      d.setUint16(p, tag, true)
      const f = fields.get(tag)
      d.setUint16(p+2, f?.type ?? 4, true)
      put(p+4, f?.count ?? 1)
      if (!f) put(p+8, write(children.find(c => c[0] === tag)![1]))
      else if (f.bytes.length <= 4) out.set(f.bytes, 10+p+8)
      else {
        put(p+8, cursor)
        out.set(f.bytes, 10+cursor)
        cursor += f.bytes.length + f.bytes.length % 2
      }
    })
    return start
  }
  const children: [number,Fields][] = [[34665, meta.photo], [34853, meta.gps]]
  write(meta.main, children.filter(c => c[1].size))
  new DataView(out.buffer).setUint16(2, cursor + 8)
  return out.slice(0, cursor+10)
}
