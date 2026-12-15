import type { Inspection } from './cr3-parser'
import { inspectRaw } from './raw-inspect'
import { applyTurn, computeResize, dimensions, encodePixels, encodeSurface, mimeFor, type OutputFormat, type ResizeSpec, type SurfaceEncoder } from './pixels'
import { sensorSurface, type Decoder } from './sensor'
import type { Audit } from './exif-strip'
export { applyTurn, computeResize, dimensions, mimeFor, type OutputFormat, type ResizeSpec } from './pixels'
import { requireValid } from './binary'
import { verifiedJPEG, inspectJPEG } from './jpeg-exif'
import { loadKernel, develop } from './raw-sensor-decode'

import { summarizeExif, type ExifSummary } from './tiff'

export type Settings = {
  mode: 'extract' | 'render'
  quality: number | null
  edge: number | null
  strip: boolean
  allowReduced?: boolean
  outFormat?: OutputFormat
  rotate?: number
  firstPageOnly?: boolean
  autoRotate?: boolean
  resize?: ResizeSpec | null
}
export type Probe = Omit<Inspection,'meta' | 'raster' | 'physical' | 'preview'> & {
  preview?: Inspection['preview']
  format:string
  sensor:boolean
  make?:string
  hasAlpha?:boolean
  animated?:boolean
  segments?:string[]
  audit?:Audit
  exif?:ExifSummary
  pageCount?:number
  previewBlob?:Blob
}

export async function probe(file: Blob): Promise<Probe> {
  const { raster, physical, format, width, height, status, preview, orientation, model, meta } = await inspectRaw(file)
  return { format,width,height,status,preview,orientation,model,sensor:!!raster || physical,exif:summarizeExif(meta) }
}

export async function convert(file: Blob, settings: Settings, decoder?:Decoder, surfaceEncoder?:SurfaceEncoder) {
  const {quality,mode,strip,edge,resize} = settings
  const outFormat: OutputFormat = settings.outFormat ?? 'jpg'
  requireValid(edge === null || (Number.isSafeInteger(edge) && edge > 0),'Invalid max dimension')
  requireValid(quality === null || (Number.isInteger(quality) && quality >= 1 && quality <= 100),'Invalid quality')
  const info = await inspectRaw(file)
  const { preview:p, raster } = info
  const orientation = applyTurn(info.orientation, settings.rotate ?? 0)
  if (info.physical && (mode==='render' || (!settings.allowReduced && info.status!=='full_preview'))) {
    const refPreview = p ? file.slice(p.offset,p.offset+p.length,'image/jpeg') : undefined
    const image=await sensorSurface(file,info.width,info.height,orientation,resize ?? edge,decoder,refPreview)
    const {width,height}=image
    if (outFormat==='jpg') {
      const encoded=await encodePixels(image,quality??90)
      const blob=await verifiedJPEG(encoded,width,height,strip,strip?undefined:info.meta)
      return {blob,width,height}
    }
    const blob=await encodeSurface(image,outFormat,quality??90,surfaceEncoder)
    return {blob,width,height}
  }
  const sensor = mode === 'render' && raster
  const jpeg = p && file.slice(p.offset,p.offset+p.length,'image/jpeg')
  requireValid(sensor || (jpeg && (info.status === 'full_preview' || (settings.allowReduced && info.status === 'reduced_preview'))),
    'No full-size JPEG or supported sensor data. Skip this file.')
  if (quality === null && outFormat === 'jpg' && !resize) {
    requireValid(mode === 'extract' && p && jpeg && !edge && !settings.rotate && orientation === 1 && p.orientation <= 1,
      'Choose a JPG quality to rotate or render pixels.')
    const blob = await verifiedJPEG(jpeg,p.width,p.height,strip)
    requireValid(strip || blob.size === p.length, 'JPEG length mismatch')
    return {blob,width:p.width,height:p.height}
  }
  const src = sensor || p!
  const {width,height} = resize ? computeResize(src.width,src.height,orientation,resize) : dimensions(src.width,src.height,orientation,edge)
  requireValid(src.width*src.height*4 + width*height*4 < 300_000_000 && Math.max(width,height) <= 32767,
    'This render needs more working memory. Choose Original JPEG or a smaller image.')
  let image: ImageBitmap
  if (sensor) {
    const pixels = await develop(file,sensor,await loadKernel())
    image = await createImageBitmap(new ImageData(pixels,sensor.width,sensor.height))
  } else {
    // Browsers apply EXIF during decode. Remove that marker before applying the chosen transform once.
    let source = jpeg!
    if (p!.orientation > 1) {
      const {remove} = await inspectJPEG(source)
      let from = 0
      const parts: Blob[] = []
      for (const [a,b] of remove) { parts.push(source.slice(from,a)); from=b }
      source = new Blob([...parts,source.slice(from)],{type:'image/jpeg'})
    }
    image = await createImageBitmap(source)
  }
  const canvas = new OffscreenCanvas(width,height)
  try {
    const ctx = canvas.getContext('2d',{colorSpace:'srgb',alpha:false})
    requireValid(ctx, 'Canvas is unavailable')
    const matrices: [number,number,number,number,number,number][] = [
      [1,0,0,1,0,0],[-1,0,0,1,width,0],[-1,0,0,-1,width,height],[1,0,0,-1,0,height],
      [0,1,1,0,0,0],[0,1,-1,0,width,0],[0,-1,-1,0,width,height],[0,-1,1,0,0,height]
    ]
    ctx.setTransform(...matrices[orientation-1])
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(image,0,0,orientation >= 5 ? height : width,orientation >= 5 ? width : height)
    const rendered = await canvas.convertToBlob({
      type: mimeFor(outFormat),
      ...(outFormat === 'png' ? {} : { quality: (quality ?? 90) / 100 }),
    })
    requireValid(rendered.size > 0, 'Empty output')
    if (outFormat !== 'jpg') return { blob: rendered, width, height }
    const blob = await verifiedJPEG(rendered,width,height,strip,strip ? undefined : info.meta)
    return {blob,width,height}
  } finally {
    image.close()
    canvas.width = canvas.height = 0
  }
}
