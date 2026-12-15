import UTIF from 'utif2'
import { requireValid, windowSize } from './binary'
import { readIFD, tiffHeader, windows } from './ifd'
import { value, type Fields } from './tiff'
import { applyTurn, dimensions, encodePixels, encodeSurface, surface, type OutputFormat, type ResizeSpec } from './pixels'
import { verifiedJPEG } from './jpeg-exif'

const tags=new Set([254,256,257,258,259,262,266,273,274,277,278,279,284,317,338,339,33421,50706])

export type TiffDecodeOptions = {
  quality?: number | null
  outFormat?: OutputFormat
  edge?: number | null
  resize?: ResizeSpec | null
  rotate?: number
  strip?: boolean
  firstPageOnly?: boolean
}

async function decodePage(
  get:ReturnType<typeof windows>,
  le:boolean,
  f:Fields,
  rotate=0,
  edge:number|ResizeSpec|null=null
) {
  const tag=(n:number,fallback=0)=>value(f,n)??fallback
  const w=tag(256),h=tag(257),bits=tag(258),channels=tag(277,1),type=tag(262,-1)
  const colors=type===5?4:type===2?3:1
  const offsets=f.get(273)?.values, lengths=f.get(279)?.values, rows=tag(278,h)
  requireValid(!f.has(50706) && !f.has(33421) && w && h && [0,1,2,5].includes(type) &&
    (channels===colors || channels===colors+1) && [8,16].includes(bits) &&
    f.get(258)?.values.every(b=>b===bits) && tag(339,1)===1 && tag(284,1)===1 &&
    [1,5,8,32946,32773].includes(tag(259,1)) && [1,2].includes(tag(317,1)),
    'Unsupported TIFF. Use 8 or 16-bit grayscale, RGB or CMYK strips.')
  requireValid(offsets && lengths && offsets.length===lengths.length && offsets.length===Math.ceil(h/rows),
    'Missing TIFF strips.')
  const size=lengths.reduce((a,b)=>a+b,2), bytes=w*h*channels*bits/8
  requireValid(size+bytes+4*w*h<250_000_000,'This page exceeds local memory. Split the scan before exporting.')
  const packed=new Uint8Array(size)
  packed[0]=packed[1]=le?73:77
  const image:Record<string,number[]> & {data?:Uint8Array}={}
  for(const [tag,field] of f) image['t'+tag]=field.values
  image.t273=[]
  let cursor=2
  for(const [i,start] of offsets.entries()) {
    image.t273.push(cursor)
    const length=lengths[i]
    requireValid(length && (tag(259,1)!==1 || length===Math.min(rows,h-i*rows)*w*channels*bits/8),
      'Damaged TIFF strip.')
    for(let j=0;j<length;j+=windowSize) {
      const v=await get(start+j,Math.min(windowSize,length-j))
      packed.set(new Uint8Array(v.buffer,v.byteOffset,v.byteLength),cursor)
      cursor+=v.byteLength
    }
  }
  UTIF.decodeImage(packed.buffer,image)
  const pixels=image.data
  requireValid(pixels?.length===bytes,'TIFF decompression failed.')
  const data=bits===16?new Uint16Array(pixels.buffer):pixels
  const sample=(i:number)=>bits===16?data[i]/257:data[i]
  const premultiplied=tag(338)===1
  const orient=applyTurn(tag(274,1),rotate)
  return surface(w,h,orient,edge,(x,y,out,i)=>{
    const p=(y*w+x)*channels
    const a=channels>colors?sample(p+colors)/255:1
    for(let k=0;k<3;k++) {
      const v=type===5?(255-sample(p+k))*(1-sample(p+3)/255):
        type===2?sample(p+k):type===0?255-sample(p):sample(p)
      out[i+k]=v*(premultiplied?1:a)+255*(1-a)
    }
  })
}

type TiffProbe = {
  width: number; height: number; orientation: number; format: 'TIFF'; status: 'full_preview';
  sensor: boolean; model: string; pageCount: number; previewBlob?: Blob
}
export async function inspectTIFF(file: Blob): Promise<TiffProbe & { previewBlob: Blob }>
export async function inspectTIFF(file: Blob, skipPreview: boolean): Promise<TiffProbe>
export async function inspectTIFF(file: Blob, skipPreview = false): Promise<TiffProbe> {
  const get=windows(file), header=await tiffHeader(get)
  const seen=new Set<number>()
  let at=header.first, pageCount=0
  let firstFields:Fields|undefined
  while(at) {
    requireValid(!seen.has(at) && seen.size<200000,'Cyclic or oversized TIFF page list.')
    seen.add(at)
    const {fields,next}=await readIFD(get,header,at,tags)
    at=next
    if((value(fields,254)??0)&1) continue
    pageCount++
    if(pageCount===1) firstFields=fields
  }
  requireValid(pageCount && firstFields,'No TIFF pages found.')
  const w=value(firstFields,256)??0, h=value(firstFields,257)??0
  const orient=applyTurn(value(firstFields,274)??1,0)
  const {width,height}=dimensions(w,h,orient,null)
  let previewBlob:Blob|undefined
  if(!skipPreview) {
    const previewSurface=await decodePage(get,header.le,firstFields,0,1400)
    previewBlob=await verifiedJPEG(await encodePixels(previewSurface,88),previewSurface.width,previewSurface.height,true)
  }
  return {
    width,
    height,
    orientation:1,
    format:'TIFF' as const,
    status:'full_preview' as const,
    sensor:false,
    model:pageCount>1?pageCount+' pages':'1 page',
    pageCount,
    previewBlob
  }
}

export async function* decodeTIFF(file:Blob,name:string,qualityOrOptions:number|TiffDecodeOptions=90) {
  const opts:TiffDecodeOptions=typeof qualityOrOptions==='number'?{quality:qualityOrOptions}:qualityOrOptions
  const outFormat:OutputFormat=opts.outFormat??'jpg'
  const quality=opts.quality??90
  const edge=opts.resize ?? opts.edge ?? null
  const rotate=opts.rotate??0
  const strip=opts.strip??true
  const firstPageOnly=opts.firstPageOnly??false
  const get=windows(file), header=await tiffHeader(get)
  const seen=new Set<number>(), stem=name.replace(/\.tiff?$/i,'')
  let at=header.first, page=0
  // A 16-bit grayscale movie can contain thousands of identical 8-bit frames.
  // Reuse only a verified, byte-equivalent single-pixel result.
  let lastPixel=-1, lastBlob:Blob|undefined
  while(at) {
    requireValid(!seen.has(at) && seen.size<200000,'Cyclic or oversized TIFF page list.')
    seen.add(at)
    const {fields,next}=await readIFD(get,header,at,tags)
    at=next
    if((value(fields,254)??0)&1) continue
    const image=await decodePage(get,header.le,fields,rotate,edge)
    const {width,height}=image
    let pixel=-1
    if(width===1 && height===1 && outFormat==='jpg') {
      const p=image.rows(0,1)
      pixel=p[0]*65536+p[1]*256+p[2]
    }
    const blob=pixel>=0 && pixel===lastPixel && lastBlob ? lastBlob :
      outFormat==='jpg'
        ? await verifiedJPEG(await encodePixels(image,quality),width,height,strip)
        : await encodeSurface(image,outFormat,quality)
    lastPixel=pixel;lastBlob=pixel<0?undefined:blob
    page++
    const suffix=!firstPageOnly && (page>1 || next)?'-p'+String(page).padStart(3,'0'):''
    yield {name:stem+suffix+'.'+outFormat,width,height,blob}
    if(firstPageOnly) break
  }
  requireValid(page,'No TIFF pages found.')
}
