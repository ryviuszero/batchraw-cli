import { requireValid } from './binary'
import { JPEGBands } from './jpeg-bands'

export type OutputFormat = 'jpg' | 'png' | 'webp'
export type ResizeMode = 'edge' | 'exact' | 'scale'
export type ResizeSpec = {
  mode: ResizeMode
  edge?: number | null
  width?: number | null
  height?: number | null
  scale?: number | null
  keepAspect?: boolean
  noUpscale?: boolean
}
export const mimeFor = (format: OutputFormat = 'jpg') =>
  format === 'png' ? 'image/png' : format === 'webp' ? 'image/webp' : 'image/jpeg'
export type SurfaceEncoder = (
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  format: OutputFormat,
  quality: number,
) => Promise<Blob>

const cwTurn = [0, 6, 7, 8, 5, 2, 3, 4, 1] as const

export function applyTurn(orientation = 1, turn = 0): number {
  let o = orientation >= 1 && orientation <= 8 ? orientation : 1
  const steps = ((turn % 4) + 4) % 4
  for (let i = 0; i < steps; i++) o = cwTurn[o]
  return o
}

export function dimensions(w: number, h: number, orientation: number, edge: number | null) {
  const scale = edge ? Math.min(1,edge/Math.max(w,h)) : 1
  const x = Math.max(1,Math.round(w*scale)), y = Math.max(1,Math.round(h*scale))
  return orientation >= 5 ? {width:y,height:x} : {width:x,height:y}
}

export function computeResize(w: number, h: number, orientation: number, spec?: ResizeSpec | null) {
  const swap = orientation >= 5
  const uw = swap ? h : w, uh = swap ? w : h
  if (!spec) return { width: uw, height: uh, upscaledPrevented: false }
  const noUpscale = spec.noUpscale !== false
  if (spec.mode === 'edge') {
    const edge = spec.edge && spec.edge > 0 ? spec.edge : null
    if (!edge) return { width: uw, height: uh, upscaledPrevented: false }
    const rawScale = edge / Math.max(uw, uh)
    const prevented = noUpscale && rawScale > 1
    const scale = noUpscale ? Math.min(1, rawScale) : rawScale
    return {
      width: Math.max(1, Math.round(uw * scale)),
      height: Math.max(1, Math.round(uh * scale)),
      upscaledPrevented: prevented
    }
  }
  if (spec.mode === 'scale') {
    const pct = spec.scale && spec.scale > 0 ? Math.min(400, spec.scale) : 100
    const rawScale = pct / 100
    const prevented = noUpscale && rawScale > 1
    const scale = noUpscale ? Math.min(1, rawScale) : rawScale
    return {
      width: Math.max(1, Math.round(uw * scale)),
      height: Math.max(1, Math.round(uh * scale)),
      upscaledPrevented: prevented
    }
  }
  // exact mode
  const reqW = spec.width && spec.width > 0 ? Math.round(spec.width) : null
  const reqH = spec.height && spec.height > 0 ? Math.round(spec.height) : null
  if (!reqW && !reqH) return { width: uw, height: uh, upscaledPrevented: false }
  if (spec.keepAspect !== false) {
    let rawScale = 1
    if (reqW && reqH) rawScale = Math.min(reqW / uw, reqH / uh)
    else if (reqW) rawScale = reqW / uw
    else if (reqH) rawScale = reqH / uh
    const prevented = noUpscale && rawScale > 1
    const scale = noUpscale ? Math.min(1, rawScale) : rawScale
    return {
      width: Math.max(1, Math.round(uw * scale)),
      height: Math.max(1, Math.round(uh * scale)),
      upscaledPrevented: prevented
    }
  }
  const tw = reqW ?? uw, th = reqH ?? uh
  const prevented = noUpscale && (tw > uw || th > uh)
  return {
    width: Math.max(1, noUpscale ? Math.min(uw, tw) : tw),
    height: Math.max(1, noUpscale ? Math.min(uh, th) : th),
    upscaledPrevented: prevented
  }
}

export type Paint=(x:number,y:number,target:Uint8ClampedArray,i:number)=>void
export function surface(w:number,h:number,orientation:number,edge:number|ResizeSpec|null,paint:Paint) {
  const {width,height}=typeof edge==='object' && edge!==null
    ? computeResize(w,h,orientation,edge)
    : dimensions(w,h,orientation,edge)
  requireValid(width*height<=50_000_000 && Math.max(width,height)<=32767 &&
    orientation>=1 && orientation<=8,'Unsupported image size or rotation.')
  const swap=orientation>=5, flipX=[2,3,7,8].includes(orientation), flipY=[3,4,6,7].includes(orientation)
  const dx=w/(swap?height:width), dy=h/(swap?width:height)
  function rows(start:number,count:number,pixels=new Uint8ClampedArray(width*count*4)) {
    let i=0
    for(let y=start;y<start+count;y++) for(let x=0;x<width;x++) {
      const u=Math.floor(((swap?y:x)+.5)*dx), v=Math.floor(((swap?x:y)+.5)*dy)
      paint(flipX?w-1-u:u,flipY?h-1-v:v,pixels,i)
      pixels[i+3]=255
      i+=4
    }
    return pixels
  }
  return {width,height,rows}
}

export async function encodePixels({width,height,rows}:ReturnType<typeof surface>,quality:number) {
  const step=16*Math.min(8,Math.floor(65535/(2*Math.ceil(width/8))))
  const bands=new JPEGBands(width,height,step)
  const canvas=typeof OffscreenCanvas==='undefined'?null:new OffscreenCanvas(width,Math.min(step,height))
  const ctx=canvas?.getContext('2d',{alpha:false,colorSpace:'srgb',willReadFrequently:true})
  const pixels=new Uint8ClampedArray(width*Math.min(step,height)*4)
  const jpeg=canvas?null:await import('jpeg-js')
  try {
    for(let y=0;y<height;y+=step) {
      const h=Math.min(step,height-y)
      const data=rows(y,h,pixels.subarray(0,width*h*4))
      let encoded:Uint8Array
      if(canvas && ctx) {
        if(canvas.height!==h) canvas.height=h
        ctx.putImageData(new ImageData(data,width,h),0,0)
        const slice=await canvas.convertToBlob({type:'image/jpeg',quality:quality/100})
        if(height<=step) return slice
        encoded=new Uint8Array(await slice.arrayBuffer())
      } else {
        requireValid(jpeg,'Canvas unavailable. Try a smaller export.')
        encoded=jpeg.encode({data,width,height:h},quality).data
        if(height<=step) return new Blob([new Uint8Array(encoded)],{type:'image/jpeg'})
      }
      bands.add(encoded,h)
    }
    return bands.finish()
  } finally {if(canvas) canvas.width=canvas.height=0}
}

export async function encodeSurface(
  surf: ReturnType<typeof surface>,
  format: OutputFormat,
  quality: number,
  fallback?: SurfaceEncoder,
) {
  if (format === 'jpg') return encodePixels(surf, quality)
  const { width, height, rows } = surf
  requireValid(width * height <= 50_000_000 && Math.max(width, height) <= 32767, 'Unsupported export dimensions.')
  const canvas = typeof OffscreenCanvas === 'undefined' ? null : new OffscreenCanvas(width, height)
  const ctx = canvas?.getContext('2d', { alpha: false, colorSpace: 'srgb', willReadFrequently: true })
  if (canvas && ctx) {
    try {
      const chunk = Math.min(256, height)
      const buf = new Uint8ClampedArray(width * chunk * 4)
      for (let y = 0; y < height; y += chunk) {
        const h = Math.min(chunk, height - y)
        const data = rows(y, h, buf.subarray(0, width * h * 4))
        ctx.putImageData(new ImageData(data, width, h), 0, y)
      }
      const blob = await canvas.convertToBlob({
        type: mimeFor(format),
        ...(format === 'webp' ? { quality: quality / 100 } : {}),
      })
      requireValid(blob.size > 0, 'Empty ' + format.toUpperCase() + ' output')
      return blob
    } finally {
      canvas.width = canvas.height = 0
    }
  }
  requireValid(fallback, 'Canvas is unavailable for ' + format.toUpperCase() + ' encoding.')
  return fallback(rows(0, height), width, height, format, quality)
}
