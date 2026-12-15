import { ascii, read, requireValid, uint64, windowSize } from './binary'
import { capture, collect, directory, value } from './tiff'
import { inspectJPEG } from './jpeg-exif'
import { identifyRaster, type Raster } from './raw-sensor-decode'

type Span = { offset: number; length: number; craw?: boolean }
type Box = Span & { name: string }
type Preview = Span & { width: number; height: number; orientation: number; cleanLength: number }
export type Status = 'full_preview' | 'reduced_preview' | 'missing_or_corrupt'
export type Inspection = Awaited<ReturnType<typeof parseCR3>>

async function boxAt(file: Blob, start: number, end: number): Promise<Box> {
  const v = await read(file,start,Math.min(end-start,16))
  const name = ascii(v,4,4)
  const n = v.getUint32(0)
  const header = n === 1 ? 16 : 8
  const size = n === 1 ? uint64(v,8) : n || end-start
  requireValid(size >= header && size <= end-start, 'Invalid ' + name + ' box size')
  return { name, offset: start+header, length: size-header }
}

// A chunk can contain multiple samples, and stsc may change the active description.
async function samples(file: Blob, tables: Map<string,Box>) {
  async function table(name: string) {
    const box = tables.get(name)
    requireValid(box, 'Missing ' + name)
    return read(file,box.offset,box.length)
  }
  if (!tables.has('stsd')) return []
  const descriptions = await table('stsd')
  const count = descriptions.getUint32(4)
  requireValid(count <= 128)
  const jpeg = new Set<number>(), craw = new Set<number>()
  for (let i=1,p=8; i<=count; i++) {
    const size = descriptions.getUint32(p)
    const name = ascii(descriptions,p+4,4)
    requireValid(size >= 8 && p + size <= descriptions.byteLength)
    // Canon also uses CRAW sample entries for JPEG tracks; the payload must pass JPEG validation.
    if (['jpeg','JPEG','mjpg','CRAW'].includes(name)) jpeg.add(i)
    if (name==='CRAW') craw.add(i)
    p += size
  }
  if (!jpeg.size) return []
  const sizes = await table('stsz')
  const mapping = await table('stsc')
  const wide = tables.has('co64')
  const offsets = await table(wide ? 'co64' : 'stco')
  const chunks = offsets.getUint32(4), maps = mapping.getUint32(4)
  const fixed = sizes.getUint32(4), total = sizes.getUint32(8)
  requireValid(maps > 0 && maps <= chunks && mapping.byteLength >= 8+12*maps &&
    mapping.getUint32(8) === 1 && total <= 512 && chunks <= total &&
    offsets.byteLength >= 8+chunks*(wide?8:4) && (fixed || sizes.byteLength >= 12+4*total),
    'Invalid JPEG sample table')
  const spans: Span[] = []
  let sample = 0, row = 0
  for (let chunk=1; chunk<=chunks; chunk++) {
    if (row+1 < maps && mapping.getUint32(8+12*(row+1)) === chunk) row++
    const n = mapping.getUint32(12+12*row)
    const desc = mapping.getUint32(16+12*row)
    requireValid(n && sample+n <= total && desc && desc <= count)
    let offset = wide ? uint64(offsets,8+8*(chunk-1)) : offsets.getUint32(8+4*(chunk-1))
    for (let i=0;i<n;i++,sample++) {
      const length = fixed || sizes.getUint32(12+4*sample)
      requireValid(length > 0 && offset <= file.size-length, 'Sample outside file')
      if (jpeg.has(desc)) spans.push({ offset,length,craw:craw.has(desc) })
      offset += length
    }
  }
  requireValid(sample === total && row+1 === maps, 'Inconsistent sample mapping')
  return spans
}

export async function parseCR3(file: Blob) {
  const first = await boxAt(file,0,file.size)
  requireValid(first.name === 'ftyp' && first.length >= 8 &&
    ascii(await read(file,first.offset,4),0,4) === 'crx ', 'Choose a Canon CR3 file (crx brand).')
  const meta = capture()
  const tracks: Span[] = [], media: Span[] = [], previews: Span[] = []
  let width = 0, height = 0, orientation = 0, model = '', boxes = 0
  let raster: Raster | undefined
  async function visit(start: number, end: number, depth: number, parent = '') {
    requireValid(depth <= 12, 'Excessive box nesting')
    const tables = new Map<string,Box>()
    while (start < end) {
      requireValid(++boxes <= 8192, 'Too many boxes')
      const box = await boxAt(file,start,end)
      const { name, offset, length } = box
      start = offset+length
      if ((name==='moov' && depth===0) || (name==='trak' && parent==='moov') ||
          (name==='mdia' && parent==='trak') || (name==='minf' && parent==='mdia') ||
          (name==='stbl' && parent==='minf')) {
        await visit(offset,start,depth+1,name)
      } else if (name === 'uuid' && length >= 24) {
        const u = await read(file,offset,Math.min(length,32))
        const canon = u.getBigUint64(0) === 0x85c0b687820f11e0n && u.getBigUint64(8) === 0x8111f4ce462b6a48n
        if (canon || ['CMT1','CNCV','THMB','PRVW'].includes(ascii(u,20,4)))
          await visit(offset+16,start,depth+1,name)
        else if (length >= 32 && ascii(u,28,4) === 'PRVW') await visit(offset+24,start,depth+1,name)
      } else if (parent === 'stbl') {
        if (['stsd','stsz','stsc','stco','co64'].includes(name)) {
          requireValid(!tables.has(name), 'Duplicate sample table')
          tables.set(name,box)
        }
      } else if (name === 'mdat' && depth === 0) media.push(box)
      else if (/^CMT[1-4]$/.test(name)) {
        const v = await read(file,offset,Math.min(length,windowSize))
        const tags = name === 'CMT3' ? directory(v).fields :
          collect(meta,v,name === 'CMT2' ? 'photo' : name === 'CMT4' ? 'gps' : 'main')
        if (name === 'CMT1') {
          width = value(tags,256) ?? width
          height = value(tags,257) ?? height
          orientation = value(tags,274) ?? orientation
          model = new TextDecoder().decode(tags.get(272)?.bytes).split('\0')[0].slice(0,100)
          raster = identifyRaster(v,offset,length) ?? raster
        } else if (name === 'CMT2') {
          width ||= value(tags,40962) ?? 0
          height ||= value(tags,40963) ?? 0
        } else if (name === 'CMT3') {
          const sensor = tags.get(0xe0)?.values
          width ||= sensor?.[1] ?? value(tags,256) ?? 0
          height ||= sensor?.[2] ?? value(tags,257) ?? 0
        }
      } else if (name === 'PRVW' || name === 'THMB') {
        const v = await read(file,offset,Math.min(32,length))
        // Only accept defined payload starts, never hunt for an SOI across the file.
        for (const header of [16,12,0]) {
          if (header+2 > v.byteLength || v.getUint16(header) !== 0xffd8) continue
          const declared = header ? v.getUint32(name === 'THMB' ? 8 : header-4) : 0
          if (declared <= length-header) previews.push({offset:offset+header,length:declared || length-header})
          break
        }
      }
    }
    if (parent === 'stbl') {
      tracks.push(...await samples(file,tables))
      requireValid(tracks.length <= 512, 'Unsupported number of CR3 samples')
    }
  }
  await visit(first.offset+first.length,file.size,0)
  for (const track of tracks) {
    requireValid(media.some(m => track.offset >= m.offset &&
      track.offset+track.length <= m.offset+m.length), 'Sample outside mdat')
    previews.push(track)
  }
  requireValid(previews.length <= 512 && orientation >= 0 && orientation <= 8, 'Unsupported CR3 layout')
  let best: Preview | undefined
  let embedded = capture()
  for (const span of previews) {
    const {offset,length} = span
    if (length < 4 || (await read(file,offset,2)).getUint16(0) !== 0xffd8) continue
    const info = await inspectJPEG(file.slice(offset,offset+length)).catch(() => null)
    if (!info) continue
    const area = info.width*info.height
    const previous = best ? best.width*best.height : 0
    if (area > previous || (area === previous && best && offset < best.offset)) {
      const removed = info.remove.reduce((sum, [a, b]) => sum + (b - a), 0)
      best = { offset,length,width:info.width,height:info.height,orientation:info.orientation,cleanLength:Math.max(0,length-removed) }
      embedded = info.meta
    }
  }
  for (const group of ['main','photo','gps'] as const)
    for (const [key,field] of embedded[group]) meta[group].set(key,field)
  const full = best && width === best.width && height === best.height
  const status: Status = !best ? 'missing_or_corrupt' : full ? 'full_preview' : 'reduced_preview'
  return { width,height,model,orientation:orientation || best?.orientation || 1,
    status, preview:best, meta, raster, physical: tracks.some(t=>t.craw && t.offset!==best?.offset) }
}
