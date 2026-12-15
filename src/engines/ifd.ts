import { ascii, read, requireValid, windowSize } from './binary'
import type { Fields } from './tiff'

/** Two sliding windows keep adjacent page directories and their strip data hot. */
export function windows(file: Blob) {
  let cache: { at: number; bytes: ArrayBuffer }[] = []
  return async (at: number, length: number) => {
    requireValid(at >= 0 && length <= windowSize && at <= file.size-length,
      'Truncated TIFF. Copy the original file again.')
    let block = cache.find(b => at >= b.at && at+length <= b.at+b.bytes.byteLength)
    if (!block) {
      const v = await read(file,at,Math.min(file.size-at,windowSize))
      block = {at,bytes:v.buffer as ArrayBuffer}
      cache = [block,...cache.slice(0,1)]
    }
    return new DataView(block.bytes,at-block.at,length)
  }
}

type Reader = ReturnType<typeof windows>
export async function tiffHeader(get: Reader, base = 0) {
  const v = await get(base,8)
  const order = ascii(v,0,2), le = order === 'II'
  const magic = v.getUint16(2,le)
  requireValid((le || order === 'MM') && (magic === 42 || magic === 85 || magic === 0x4F52 || magic === 0x5352), 'Invalid TIFF signature.')
  const first = v.getUint32(4,le)
  requireValid(first >= 8, 'Missing TIFF directory.')
  return {base,le,first,magic}
}

const types = [0,1,1,2,4,8,1,1,2,4,8,4,8,4]
export async function readIFD(get: Reader, {base,le}: {base:number;le:boolean}, offset: number, wanted: Set<number>) {
  const at = base+offset
  const count = (await get(at,2)).getUint16(0,le)
  requireValid(count <= 1024, 'Oversized TIFF directory.')
  const table = await get(at+2,12*count+4)
  const fields: Fields = new Map()
  let maker = 0, total = 0
  let jpgFromRaw: { offset: number; length: number } | undefined
  for (let p=0;p<count*12;p+=12) {
    const tag = table.getUint16(p,le)
    const type = table.getUint16(p+2,le)
    const n = table.getUint32(p+4,le)
    const unit = types[type], size = n*unit
    if (tag === 37500 && size > 12) maker = base+table.getUint32(p+8,le)
    if (tag === 46 && size > 4 && wanted.has(46)) {
      jpgFromRaw = { offset: base + table.getUint32(p+8, le), length: size }
      continue
    }
    if (!wanted.has(tag) || !size || type===11 || type===12) continue
    total+=size
    requireValid(total<=2*windowSize && n<=131072,'Oversized TIFF field.')
    const v = size<=4 ? table : await get(base+table.getUint32(p+8,le),size)
    const bytes = new Uint8Array(v.buffer,v.byteOffset+(size<=4?p+8:0),size).slice()
    const word = Math.min(unit,4)
    if (!le && word>1) for(let i=0;i<size;i+=word) bytes.subarray(i,i+word).reverse()
    const data = new DataView(bytes.buffer), values: number[] = []
    for (let i=0;i<size;i+=unit) {
      const num = unit===1 ? bytes[i] : unit===2 ? data.getUint16(i,true) :
        type===9 || type===10 ? data.getInt32(i,true) : data.getUint32(i,true)
      values.push(unit===8 ? num/data.getUint32(i+4,true) : num)
    }
    fields.set(tag,{type,count:n,bytes,values})
  }
  return {fields,maker,jpgFromRaw,next:table.getUint32(12*count,le)}
}
