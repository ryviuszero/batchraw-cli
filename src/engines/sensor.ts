import { requireValid } from './binary'
import type { Mosaic } from './unpack'
import type { ResizeSpec } from './pixels'
import { surface } from './pixels'

const SRGB_LUT = new Uint8ClampedArray(65536)
for (let i = 0; i < SRGB_LUT.length; i++) {
  const t = i / 65535
  const s = t <= 0.0031308 ? 12.92 * t : 1.055 * t ** (1 / 2.4) - 0.055
  // Gentle photographic S-curve (p=1.16) adds natural shadow depth without crushing dark RAWs.
  const x = Math.max(0, Math.min(1, s))
  const xp = x ** 1.16
  const omp = (1 - x) ** 1.16
  SRGB_LUT[i] = Math.round(255 * (xp / (xp + omp)))
}

type RgbLuts = [Uint8ClampedArray, Uint8ClampedArray, Uint8ClampedArray]

async function samplePreviewReference(preview: Blob, sensorW: number, sensorH: number): Promise<Uint8ClampedArray | undefined> {
  if (typeof createImageBitmap === 'undefined' || typeof OffscreenCanvas === 'undefined') return undefined
  let bmp: ImageBitmap | undefined
  try {
    bmp = await createImageBitmap(preview)
    const maxDim = Math.max(bmp.width, bmp.height)
    if (maxDim < 320 || bmp.width < 16 || bmp.height < 16) return undefined
    const prevAspect = Math.max(bmp.width, bmp.height) / Math.min(bmp.width, bmp.height)
    const sensAspect = Math.max(sensorW, sensorH) / Math.min(sensorW, sensorH)
    if (Math.abs(prevAspect - sensAspect) / sensAspect > 0.08) return undefined
    const scale = Math.min(1, 160 / maxDim)
    const w = Math.max(16, Math.round(bmp.width * scale))
    const h = Math.max(16, Math.round(bmp.height * scale))
    const canvas = new OffscreenCanvas(w, h)
    try {
      const ctx = canvas.getContext('2d', { colorSpace: 'srgb', alpha: false, willReadFrequently: true })
      if (!ctx) return undefined
      ctx.drawImage(bmp, 0, 0, w, h)
      // Sample inner 90% to ignore any thin camera letterbox borders.
      const mx = Math.floor(w * 0.05), my = Math.floor(h * 0.05)
      const cw = Math.max(8, w - mx * 2), ch = Math.max(8, h - my * 2)
      return ctx.getImageData(mx, my, cw, ch).data
    } finally {
      canvas.width = canvas.height = 0
    }
  } catch {
    return undefined
  } finally {
    bmp?.close()
  }
}

export function buildPreviewLuts(
  srcRgb: Uint8Array | Uint8ClampedArray,
  srcCh: number,
  refRgba: Uint8Array | Uint8ClampedArray,
  refCh = 4,
): RgbLuts {
  const knots = [0.01, 0.05, 0.15, 0.3, 0.5, 0.7, 0.85, 0.95, 0.99]
  const srcN = Math.floor(srcRgb.length / srcCh)
  const refN = Math.floor(refRgba.length / refCh)
  const luts: RgbLuts = [new Uint8ClampedArray(256), new Uint8ClampedArray(256), new Uint8ClampedArray(256)]
  for (let c = 0; c < 3; c++) {
    const sHist = new Uint32Array(256)
    const rHist = new Uint32Array(256)
    for (let i = 0; i < srcN; i++) sHist[srcRgb[i * srcCh + c]]++
    for (let i = 0; i < refN; i++) rHist[refRgba[i * refCh + c]]++
    const qOf = (hist: Uint32Array, total: number, q: number) => {
      const target = total * q
      let acc = 0
      for (let v = 0; v < 256; v++) {
        acc += hist[v]
        if (acc >= target) return v
      }
      return 255
    }
    const xs: number[] = [0]
    const ys: number[] = [0]
    for (const q of knots) {
      const sx = qOf(sHist, srcN, q)
      const ry = qOf(rHist, refN, q)
      const delta = Math.max(-55, Math.min(55, (ry - sx) * 0.92))
      const clampedY = Math.max(0, Math.min(255, Math.round(sx + delta)))
      if (sx > xs[xs.length - 1] + 2) {
        xs.push(sx)
        ys.push(Math.max(ys[ys.length - 1], clampedY))
      }
    }
    if (xs[xs.length - 1] < 255) {
      xs.push(255)
      ys.push(255)
    }
    const lut = luts[c]
    for (let k = 0; k < xs.length - 1; k++) {
      const x0 = xs[k], x1 = xs[k + 1], y0 = ys[k], y1 = ys[k + 1]
      const dx = Math.max(1, x1 - x0)
      for (let x = x0; x <= x1; x++) {
        lut[x] = Math.round(y0 + ((y1 - y0) * (x - x0)) / dx)
      }
    }
    for (let pass = 0; pass < 2; pass++) {
      const prev = lut.slice()
      for (let x = 1; x < 255; x++) {
        lut[x] = Math.round((prev[x - 1] + 2 * prev[x] + prev[x + 1]) * 0.25)
      }
    }
  }
  return luts
}

async function decode(file:Blob):Promise<Mosaic> {
  requireValid(typeof Worker!=='undefined','Provide a local LibRaw decoder outside a browser.')
  // Dispose the WASM heap before allocating an output canvas.
  const worker=new Worker(new URL('../../workers/unpack-worker.ts',import.meta.url),{type:'module'})
  try {
    return await new Promise<Mosaic>((resolve,reject)=>{
      worker.onmessage=({data})=>data.error?reject(Error(data.error)):resolve(data.result)
      worker.onerror=e=>{e.preventDefault();reject(Error('Could not start the sensor decoder. Reload and retry.'))}
      worker.postMessage(file)
    })
  } finally {worker.terminate()}
}

export type Decoder=(file:Blob)=>Promise<Mosaic>

export async function sensorSurface(file:Blob,width:number,height:number,orientation:number,edge:number|ResizeSpec|null,
    unpack:Decoder=decode,preview?:Blob) {
  const unpacked=await unpack(file)
  if('rgb' in unpacked && unpacked.rgb) {
    const {data,width:rw,height:rh,channels}=unpacked.rgb
    const useCrop=rw>=width && rh>=height && rw-width<=96 && rh-height<=96
    const tw=useCrop?width:rw, th=useCrop?height:rh
    const x0=useCrop?((rw-width)>>1):0, y0=useCrop?((rh-height)>>1):0
    let luts: RgbLuts | undefined
    if(preview) {
      const ref=await samplePreviewReference(preview,tw,th)
      if(ref) {
        const step=Math.max(2,Math.floor(Math.sqrt((tw*th)/6000)))
        const src=new Uint8Array(Math.ceil(th/step)*Math.ceil(tw/step)*3)
        let k=0
        for(let y=0;y<th;y+=step) for(let x=0;x<tw;x+=step) {
          const p=((y+y0)*rw+(x+x0))*channels
          src[k++]=data[p]; src[k++]=data[p+1]; src[k++]=data[p+2]
        }
        if(k>=96) luts=buildPreviewLuts(src.subarray(0,k),3,ref,4)
      }
    }
    return surface(tw,th,orientation,edge,(x,y,out,i)=>{
      const p=((y+y0)*rw+(x+x0))*channels
      if(luts) {
        out[i]=luts[0][data[p]]
        out[i+1]=luts[1][data[p+1]]
        out[i+2]=luts[2][data[p+2]]
      } else {
        out[i]=data[p]
        out[i+1]=data[p+1]
        out[i+2]=data[p+2]
      }
    })
  }
  const {frame,filters,color,crop}=unpacked
  const {data,raw_width:stride,raw_height:lines,left_margin:left,top_margin:top}=frame
  const x0=crop && crop.cleft+width<=stride ? crop.cleft : left+Math.max(0,(frame.width-width)>>1)
  const y0=crop && crop.ctop+height<=lines ? crop.ctop : top+Math.max(0,(frame.height-height)>>1)
  requireValid(x0+width<=stride && y0+height<=lines,'Sensor crop is outside the recorded image.')
  const wb=color.cam_mul[1]>0 ? color.cam_mul : color.pre_mul
  const [wr,wg,wbBlue]=wb.map(v=>v/wb[1])
  const [red,green,blue]=color.rgb_cam
  const black=color.black, span=color.maximum-black
  const channel=(x:number,y:number)=>(filters >>> ((((y&7)<<1)+(x&1))*2))&3

  // Subsample ~6,000 WB-scaled linear RGB pixels for p99.3 auto-bright gain [1.0, 2.6]
  // and optional embedded camera-preview tone calibration.
  const step=Math.max(2,Math.floor(Math.sqrt((width*height)/6000)))
  const maxSamples=Math.ceil(height/step)*Math.ceil(width/step)
  const samples=new Float32Array(maxSamples)
  const rgbSamples=preview?new Float32Array(maxSamples*3):undefined
  let sampleCount=0
  const stride2=stride*2
  for(let y=1;y<height-1;y+=step) {
    const yy=y+y0
    for(let x=1;x<width-1;x+=step) {
      const xx=x+x0, p=yy*stride+xx
      const h=(data[p-1]+data[p+1])*0.5, v=(data[p-stride]+data[p+stride])*0.5
      const c=channel(xx-left,yy-top)
      let R,G,B
      if(c===0 || c===2) {
        const opp=(data[p-stride-1]+data[p-stride+1]+data[p+stride-1]+data[p+stride+1])*0.25
        R=c===0?data[p]:opp; G=(h+v)*0.5; B=c===2?data[p]:opp
      } else {
        const redRow=channel(xx-left+1,yy-top)===0
        R=redRow?h:v; G=data[p]; B=redRow?v:h
      }
      R=Math.max(0,R-black)*wr/span
      G=Math.max(0,G-black)*wg/span
      B=Math.max(0,B-black)*wbBlue/span
      const sr=Math.max(0,red[0]*R+red[1]*G+red[2]*B)
      const sg=Math.max(0,green[0]*R+green[1]*G+green[2]*B)
      const sb=Math.max(0,blue[0]*R+blue[1]*G+blue[2]*B)
      if(rgbSamples) {
        const o=sampleCount*3
        rgbSamples[o]=sr; rgbSamples[o+1]=sg; rgbSamples[o+2]=sb
      }
      samples[sampleCount++]=Math.max(sr,sg,sb)
    }
  }
  let gain=1.0
  if(sampleCount) {
    const view=samples.subarray(0,sampleCount).sort()
    const p993=view[Math.min(sampleCount-1,Math.floor(sampleCount*0.993))]
    if(p993>1e-6) gain=Math.max(1.0,Math.min(2.6,1.0/p993))
  }

  const scale=gain/span
  const r0=red[0]*scale, r1=red[1]*scale, r2=red[2]*scale
  const g0=green[0]*scale, g1=green[1]*scale, g2=green[2]*scale
  const b0=blue[0]*scale, b1=blue[1]*scale, b2=blue[2]*scale

  // C1 highlight shoulder above 0.82 linear before sRGB 2.4 + photographic S-curve LUT.
  const tone=(v:number)=>{
    if(v<=0) return 0
    const s=v<=0.82?v:0.82+(0.18*(v-0.82))/(0.18+(v-0.82))
    return SRGB_LUT[Math.min(65535,Math.round(s*65535))]
  }

  let luts: RgbLuts | undefined
  if(preview && rgbSamples && sampleCount>=32) {
    const ref=await samplePreviewReference(preview,width,height)
    if(ref) {
      const baseRgb=new Uint8Array(sampleCount*3)
      for(let k=0;k<sampleCount*3;k++) baseRgb[k]=tone(rgbSamples[k]*gain)
      luts=buildPreviewLuts(baseRgb,3,ref,4)
    }
  }

  const rx=(nx:number)=>{
    const x=nx<0?-nx:nx>=stride?(stride-1)*2-nx:nx
    return x<0?0:x>=stride?stride-1:x
  }
  const ry=(ny:number)=>{
    const y=ny<0?-ny:ny>=lines?(lines-1)*2-ny:ny
    return y<0?0:y>=lines?lines-1:y
  }

  // 5x5 Malvar-He-Cutler (HQ Linear) demosaic in linear light with parity-preserving
  // 2px border reflection and zero intermediate full-resolution buffers.
  return surface(width,height,orientation,edge,(x,y,out,i)=>{
    const xx=x+x0, yy=y+y0, p=yy*stride+xx
    const c=channel(xx-left,yy-top)
    let C,N,S,W,E,N2,S2,W2,E2,NW,NE,SW,SE
    if(xx>=2 && xx<stride-2 && yy>=2 && yy<lines-2) {
      C=data[p]
      N=data[p-stride]; S=data[p+stride]; W=data[p-1]; E=data[p+1]
      N2=data[p-stride2]; S2=data[p+stride2]; W2=data[p-2]; E2=data[p+2]
      NW=data[p-stride-1]; NE=data[p-stride+1]; SW=data[p+stride-1]; SE=data[p+stride+1]
    } else {
      const xm2=rx(xx-2), xm1=rx(xx-1), xp1=rx(xx+1), xp2=rx(xx+2)
      const ym2=ry(yy-2)*stride, ym1=ry(yy-1)*stride, y0r=yy*stride, yp1=ry(yy+1)*stride, yp2=ry(yy+2)*stride
      C=data[y0r+xx]
      N=data[ym1+xx]; S=data[yp1+xx]; W=data[y0r+xm1]; E=data[y0r+xp1]
      N2=data[ym2+xx]; S2=data[yp2+xx]; W2=data[y0r+xm2]; E2=data[y0r+xp2]
      NW=data[ym1+xm1]; NE=data[ym1+xp1]; SW=data[yp1+xm1]; SE=data[yp1+xp1]
    }
    let R,G,B
    if(c===0 || c===2) {
      const gVal=(4*C+2*(N+S+E+W)-(N2+S2+E2+W2))*0.125
      const opp=(12*C+4*(NW+NE+SW+SE)-3*(N2+S2+E2+W2))*0.0625
      R=c===0?C:opp; G=gVal; B=c===2?C:opp
    } else {
      const redRow=channel(xx-left+1,yy-top)===0
      const cross=NW+NE+SW+SE
      const horiz=(10*C+8*(W+E)+(W2+E2)-2*(N2+S2+cross))*0.0625
      const vert=(10*C+8*(N+S)+(N2+S2)-2*(W2+E2+cross))*0.0625
      R=redRow?horiz:vert; G=C; B=redRow?vert:horiz
    }
    R=Math.max(0,R-black)*wr
    G=Math.max(0,G-black)*wg
    B=Math.max(0,B-black)*wbBlue
    const rr=tone(r0*R+r1*G+r2*B)
    const gg=tone(g0*R+g1*G+g2*B)
    const bb=tone(b0*R+b1*G+b2*B)
    if(luts) {
      out[i]=luts[0][rr]
      out[i+1]=luts[1][gg]
      out[i+2]=luts[2][bb]
    } else {
      out[i]=rr
      out[i+1]=gg
      out[i+2]=bb
    }
  })
}
