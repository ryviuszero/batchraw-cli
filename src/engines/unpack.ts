import init from 'libraw-wasm/dist/libraw.js'
import { read, requireValid, windowSize } from './binary'
import { readIFD, tiffHeader, windows } from './ifd'

const url='/wasm/libraw.wasm'
async function kernel() {
  requireValid(globalThis.crossOriginIsolated,'Full Sensor Decode requires Cross-Origin Isolation headers (COOP: same-origin & COEP: require-corp).')
  const cache=await globalThis.caches?.open('br-libraw-1.6.0').catch(()=>undefined)
  const saved=await cache?.match(url).catch(()=>undefined)
  const response=saved ?? await fetch(url,{mode:'same-origin'})
  requireValid(response.ok,'Could not load the sensor module. Reconnect and retry.')
  const bytes=new Uint8Array(await response.arrayBuffer())
  if(!WebAssembly.validate(bytes)) {
    await cache?.delete(url)
    throw Error('Damaged sensor module. Reconnect and retry.')
  }
  if(!saved) await cache?.put(url,new Response(bytes,{headers:{'Content-Type':'application/wasm'}})).catch(()=>{})
  return bytes
}

async function readDngBlack(file:Blob) {
  try {
    const get=windows(file), hdr=await tiffHeader(get)
    const wanted=new Set([330,50714])
    const {fields}=await readIFD(get,hdr,hdr.first,wanted)
    const rootBlack=fields.get(50714)?.values
    if(rootBlack?.length) return Math.round(rootBlack.reduce((a,b)=>a+b,0)/rootBlack.length)
    for(const sub of fields.get(330)?.values ?? []) {
      const {fields:subFields}=await readIFD(get,hdr,sub,new Set([50714]))
      const subBlack=subFields.get(50714)?.values
      if(subBlack?.length) return Math.round(subBlack.reduce((a,b)=>a+b,0)/subBlack.length)
    }
  } catch {}
  return 0
}

// Only the unpacker needs a contiguous input. For Bayer sensors, transfer the CFA
// instead of LibRaw's larger 4-channel development buffer. Non-Bayer CFAs (e.g.
// Fujifilm X-Trans) fall back to LibRaw's processed RGB output when bounded.
export async function unpack(file:Blob,localKernel?:Uint8Array) {
  requireValid(file.size<=96*windowSize,'RAW too large for local sensor decoding. Use a camera JPEG instead.')
  const {LibRaw}=await init({wasmBinary:localKernel??await kernel(),locateFile:()=>url})
  const raw=new LibRaw()
  try {
    const input=new Uint8Array(file.size)
    for(let i=0;i<file.size;i+=windowSize)
      input.set(new Uint8Array((await read(file,i,Math.min(windowSize,file.size-i))).buffer),i)
    raw.open(input,{userFlip:0,useCameraWb:true,outputColor:1,gamm:[2.4,12.92],highlight:2})
    // open() owns a separate copy in the WASM heap.
    if ('transfer' in input.buffer) (input.buffer as ArrayBuffer & {transfer(n:number):ArrayBuffer}).transfer(0)
    const id=raw.metadata(true)
    const isBayer=Boolean(id?.filters && id.filters!==9 && id.colors===3 && id.cdesc==='RGBG')
    if(isBayer) {
      requireValid(id && id.raw_width*id.raw_height*4 + file.size*2 < 260_000_000,
        'This sensor exceeds the working memory limit. Use the camera JPEG.')
      const frame=raw.rawImageData()
      let color=raw.metadata(true)?.color_data
      requireValid(frame && frame.data.length===frame.raw_width*frame.raw_height && color &&
        color.maximum>color.black,'Cannot unpack sensor samples. Check the camera model and original file.')
      if(color.black===0 && id!.dng_version) {
        const dngBlack=await readDngBlack(file)
        if(dngBlack>0 && dngBlack<color.maximum) color={...color,black:dngBlack}
      }
      return {frame,filters:id!.filters!,color,crop:id!.raw_inset_crops?.[0]}
    }
    requireValid(id && id.width>0 && id.height>0,
      'This camera uses an unsupported sensor layout. Switch RAW Mode to Camera JPG to export its full embedded JPEG.')
    requireValid(id.width*id.height*4 + file.size*2 < 260_000_000,
      'This sensor exceeds the working memory limit. Use the camera JPEG.')
    let img:ReturnType<typeof raw.imageData>|undefined
    try { img=raw.imageData() } catch { img=undefined }
    requireValid(img && img.data && img.width>0 && img.height>0 && img.colors>=3,
      'Cannot unpack sensor samples. Check the camera model and original file.')
    const data=img.data instanceof Uint8Array?img.data:Uint8Array.from(img.data,(v:number)=>v>>8)
    requireValid(data.length===img.width*img.height*img.colors,
      'Cannot unpack sensor samples. Check the camera model and original file.')
    return {rgb:{data,width:img.width,height:img.height,channels:img.colors},color:id.color_data}
  } finally {
    raw.delete()
  }
}
export type Mosaic=Awaited<ReturnType<typeof unpack>>
