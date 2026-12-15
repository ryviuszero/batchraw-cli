import { read, requireValid, windowSize } from './binary'
import { directory, value } from './tiff'

export type Raster = {
  width: number; height: number; le: boolean; channels: number; bits: number
  black: number; white: number; neutral: number[]; mosaic: boolean
  strips: { offset: number; length: number }[]
}
type Normalize = (sample: number, black: number, white: number) => number

/** Restricted linear sRGB fixture profile. Compressed Canon sensor tracks are not this format. */
export function identifyRaster(v: DataView, base: number, length: number): Raster | undefined {
  const { fields, le } = directory(v)
  const tag = (n: number) => value(fields,n)
  if (!fields.has(50706) || tag(259) !== 1) return
  const width = tag(256), height = tag(257), bits = tag(258)
  const channels = tag(277) ?? 1
  const mosaic = tag(262) === 32803
  if (!width || !height || !bits || ![8,16].includes(bits) || (tag(284) ?? 1) !== 1 ||
      (mosaic ? channels !== 1 || fields.get(33422)?.values.join() !== '0,1,1,2' :
       ![1,3].includes(channels) || ![1,2,34892].includes(tag(262) ?? -1))) return
  const offsets = fields.get(273)?.values, sizes = fields.get(279)?.values
  requireValid(offsets && sizes && offsets.length === sizes.length && sizes.length <= 4096 &&
    sizes.reduce((s,n) => s+n,0) === width*height*channels*bits/8, 'Invalid sensor strips')
  const strips = offsets.map((at,i) => {
    requireValid(at >= 8 && sizes[i] > 0 && at <= length-sizes[i], 'Sensor strip outside image')
    return {offset:base+at,length:sizes[i]}
  })
  const black = tag(50714) ?? 0, white = tag(50717) ?? 2**bits-1
  const neutral = fields.get(50728)?.values ?? [1,1,1]
  requireValid(black >= 0 && white > black && neutral.length === 3 && neutral.every(n => n > 0),
    'Invalid levels or white balance')
  return { width,height,le,channels,bits,black,white,neutral,mosaic,strips }
}

export async function readDNG(file: Blob) {
  return identifyRaster(await read(file,0,Math.min(windowSize,file.size)),0,file.size)
}

let pending: Promise<Normalize> | undefined
export function loadKernel() {
  if (pending) return pending
  const url = '/wasm/linear-v1.wasm'
  pending = (async () => {
    const cache = await globalThis.caches?.open('br-kernels-v1').catch(() => undefined)
    async function compile(response: Response) {
      requireValid(response.ok && response.headers.get('content-type')?.startsWith('application/wasm'),
        'Cannot load the local sensor module')
      const { instance } = await WebAssembly.instantiate(await response.arrayBuffer())
      const fn = instance.exports.normalize
      requireValid(typeof fn === 'function', 'Invalid sensor module')
      return fn as Normalize
    }
    const saved = await cache?.match(url).catch(() => undefined)
    if (saved) {
      try { return await compile(saved) }
      catch { await cache?.delete(url).catch(() => {}) }
    }
    const response = await fetch(url,{mode:'same-origin'})
    const fn = await compile(response.clone())
    await cache?.put(url,response).catch(() => {})
    return fn
  })().catch(error => { pending = undefined; throw error })
  return pending
}

export async function develop(file: Blob, r: Raster, normalize: Normalize) {
  const {width:w,height:h,channels,bits} = r
  const bytes = w*h*channels*bits/8
  requireValid(bytes+w*h*12 < 152_000_000, 'Not enough working memory for this sensor image')
  const samples = new Uint8Array(bytes)
  let cursor = 0
  for (const strip of r.strips) {
    for (let p=0; p<strip.length; p+=windowSize) {
      const block = await read(file,strip.offset+p,Math.min(strip.length-p,windowSize))
      samples.set(new Uint8Array(block.buffer),cursor)
      cursor += block.byteLength
    }
  }
  const words = new DataView(samples.buffer)
  const get = (index: number) => normalize(bits === 8 ? samples[index] :
    words.getUint16(index*2,r.le),r.black,r.white)
  const rgba = new Uint8ClampedArray(w*h*4)
  for (let y=0;y<h;y++) for (let x=0;x<w;x++) {
    const i = y*w+x
    for (let c=0;c<3;c++) {
      let light = 0
      if (!r.mosaic) light = get(i*channels + (channels === 1 ? 0 : c))
      else if ((x&1)+(y&1) === c) light = get(i)
      else {
        let n = 0
        for (let j=Math.max(0,y-1);j<=Math.min(h-1,y+1);j++)
          for (let k=Math.max(0,x-1);k<=Math.min(w-1,x+1);k++)
            if ((j&1)+(k&1) === c) { light += get(j*w+k); n++ }
        light /= n
      }
      light = Math.max(0,light / r.neutral[c])
      rgba[i*4+c] = 255*(light <= .0031308 ? light*12.92 : 1.055*light**(1/2.4)-.055)
    }
    rgba[i*4+3] = 255
  }
  return rgba
}
