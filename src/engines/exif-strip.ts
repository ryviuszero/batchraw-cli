import { ascii, read, requireValid, windowSize } from './binary'
import { inspectJPEG } from './jpeg-exif'
import { capture, collect, extractModel, summarizeExif, value } from './tiff'

const crcTable=Uint32Array.from({length:256},(_,i)=>{
  for(let j=0;j<8;j++) i=(i>>>1)^((i&1)?0xedb88320:0)
  return i
})
const keep=new Set(['IHDR','PLTE','IDAT','IEND','iCCP','sRGB','gAMA','pHYs','tRNS','cHRM','sBIT','bKGD'])
async function inspectPNG(file:Blob) {
  requireValid((await read(file,0,8)).getBigUint64(0)===0x89504e470d0a1a0an,'Select a JPEG or PNG photo.')
  const meta=capture(), remove:[number,number][]=[]
  let at=8,width=0,height=0,data=0,orientation=1,ended=false,seen=0
  while(at<file.size) {
    requireValid(++seen<=65536 && at+12<=file.size,'Truncated PNG header.')
    const header=await read(file,at,8)
    const length=header.getUint32(0), type=ascii(header,4,4), end=at+length+12
    requireValid(end<=file.size && /^[a-zA-Z]{4}$/.test(type),'Invalid PNG chunk length or type.')
    let crc=0xffffffff
    for(let p=at+4;p<end-4;p+=windowSize) {
      const v=await read(file,p,Math.min(end-4-p,windowSize))
      for(const b of new Uint8Array(v.buffer)) crc=crcTable[(crc^b)&255]^(crc>>>8)
    }
    requireValid((~crc>>>0)===(await read(file,end-4,4)).getUint32(0),
      'PNG checksum failed in '+type+'. Choose an undamaged copy.')
    if(type==='IHDR') {
      requireValid(at===8 && length===13,'Invalid PNG header.')
      const v=await read(file,at+8,13)
      width=v.getUint32(0);height=v.getUint32(4)
      requireValid(width && height && v.getUint16(10)===0 && v.getUint8(12)<=1,'Invalid PNG dimensions or compression.')
    } else {
      requireValid(width && !['acTL','fcTL','fdAT'].includes(type),'Animated or malformed PNG is unsupported.')
      if(type==='IDAT') {
        requireValid(!ended,'Discontinuous PNG data.')
        data+=length
      } else if(data) ended=true
      if(type==='IEND') {
        requireValid(end===file.size && !length && data,'Incomplete PNG or trailing data.')
        return {width,height,meta,orientation,remove}
      }
      if(!keep.has(type)) {
        requireValid(/^[a-z]/.test(type),'Unknown critical PNG chunk: '+type)
        if(type==='eXIf') {
          const fields=collect(meta,await read(file,at+8,Math.min(length,windowSize)))
          orientation=value(fields,274)??1
        }
        remove.push([at,end])
      }
    }
    at=end
  }
  throw Error('PNG end marker missing. Copy the original again.')
}

export async function inspectPhoto(file:Blob) {
  requireValid(file.size>=8,'Truncated photo. Select a complete JPEG or PNG.')
  const jpeg=(await read(file,0,2)).getUint16(0)===0xffd8
  const {width,height,orientation,meta,remove}=await (jpeg?inspectJPEG(file):inspectPNG(file))
  const format:'JPG'|'PNG'=jpeg?'JPG':'PNG'
  const audit={
    removedSegments:remove.length,
    gpsRemoved:meta.gps.size>0,
    cameraMakeModelRemoved:meta.main.has(271)||meta.main.has(272),
    bytesBefore:file.size,
    bytesAfter:file.size-remove.reduce((n,[a,b])=>n+b-a,0)
  }
  return {format,width,height,orientation:orientation||1,remove,audit,exif:summarizeExif(meta),model:extractModel(meta)}
}
export type Audit=Awaited<ReturnType<typeof inspectPhoto>>['audit']

export type StripOptions={
  autoRotate?:boolean
  rotatePixels?:(cleanBlob:Blob,orientation:number,format:'JPG'|'PNG')=>Promise<{blob:Blob;width:number;height:number}>
}

export async function stripMetadata(file:Blob,opts?:StripOptions) {
  const {format,width,height,orientation,remove,audit}=await inspectPhoto(file)
  requireValid(orientation===1 || opts?.autoRotate,'Rotate the pixels upright before stripping this orientation tag.')
  const parts:Blob[]=[]
  let from=0
  for(const [a,b] of remove) {
    parts.push(file.slice(from,a))
    from=b
  }
  const cleanBlob=new Blob([...parts,file.slice(from)],{type:format==='JPG'?'image/jpeg':'image/png'})
  if(orientation===1) {
    const after=await inspectPhoto(cleanBlob)
    requireValid(!after.remove.length && !after.audit.gpsRemoved && !after.audit.cameraMakeModelRemoved &&
      after.width===width && after.height===height && cleanBlob.size===audit.bytesAfter,'Metadata verification failed.')
    return {blob:cleanBlob,width,height,audit}
  }
  const uprightW=orientation>=5?height:width, uprightH=orientation>=5?width:height
  let blob:Blob
  if(opts?.rotatePixels) {
    blob=(await opts.rotatePixels(cleanBlob,orientation,format)).blob
  } else {
    requireValid(typeof OffscreenCanvas!=='undefined' && typeof createImageBitmap!=='undefined',
      'Rotate the pixels upright before stripping this orientation tag.')
    const bmp=await createImageBitmap(cleanBlob,{imageOrientation:'none'}).catch(()=>createImageBitmap(cleanBlob))
    const canvas=new OffscreenCanvas(uprightW,uprightH)
    try {
      const ctx=canvas.getContext('2d',{colorSpace:'srgb',alpha:format==='PNG'})
      requireValid(ctx,'Canvas is unavailable')
      const matrices:[number,number,number,number,number,number][]=[
        [1,0,0,1,0,0],[-1,0,0,1,uprightW,0],[-1,0,0,-1,uprightW,uprightH],[1,0,0,-1,0,uprightH],
        [0,1,1,0,0,0],[0,1,-1,0,uprightW,0],[0,-1,-1,0,uprightW,uprightH],[0,-1,1,0,0,uprightH]
      ]
      ctx.setTransform(...matrices[orientation-1])
      ctx.imageSmoothingQuality='high'
      ctx.drawImage(bmp,0,0,width,height)
      blob=await canvas.convertToBlob({
        type:format==='JPG'?'image/jpeg':'image/png',
        ...(format==='JPG'?{quality:0.95}:{})
      })
      requireValid(blob.size>0,'Empty output')
    } finally {
      bmp.close()
      canvas.width=canvas.height=0
    }
  }
  const after=await inspectPhoto(blob)
  requireValid(!after.remove.length && !after.audit.gpsRemoved && !after.audit.cameraMakeModelRemoved &&
    after.orientation===1 && after.width===uprightW && after.height===uprightH,'Metadata verification failed.')
  return {blob,width:uprightW,height:uprightH,audit:{...audit,bytesAfter:blob.size}}
}
