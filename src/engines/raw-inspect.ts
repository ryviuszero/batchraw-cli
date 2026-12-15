import { ascii, read, requireValid, windowSize } from './binary'
import { parseCR3, type Inspection, type Status } from './cr3-parser'
import { readIFD, tiffHeader, windows } from './ifd'
import { capture, value, type Fields } from './tiff'
import { inspectJPEG } from './jpeg-exif'

const tags = new Set([46,254,256,257,259,262,271,272,273,274,279,306,330,513,514,34665,34853,
  33434,33437,34855,36867,37386,40962,40963,50706,50720])
const panaTags = new Set([...tags,2,3,4,5,6,7])
const makerTags = new Set([17,224,0x2020,0x2040,0x0101,0x0102,0x0614,0x0615])
const gpsTags = new Set([0,1,2,3,4,5,6,7,29])
const text = (f: Fields,tag: number) => new TextDecoder().decode(f.get(tag)?.bytes).split('\0')[0].trim().slice(0,100)

async function inspectTIFFRaw(file: Blob, cr2: boolean) {
  const get = windows(file), root = await tiffHeader(get)
  const meta = capture(), seen = new Set<number>()
  let make='', model='', orientation=0, dng=false
  let raw=[0,0], exif=[0,0], crop=[0,0], sensor=[0,0], frame=[0,0]
  let preview: Inspection['preview']
  async function candidate(start:number, length:number) {
    if (!start || length<4 || start>file.size-length || (await get(start,2)).getUint16(0)!==0xffd8) return
    let validLen=length
    let jpeg = await inspectJPEG(file.slice(start,start+validLen)).catch(()=>null)
    if (!jpeg) {
      // Panasonic RW2 pads embedded JpgFromRaw up to 512-byte sector boundaries after EOI.
      const tailStart=Math.max(0,length-4096)
      const tailView=await read(file,start+tailStart,length-tailStart)
      const tail=new Uint8Array(tailView.buffer,tailView.byteOffset,tailView.byteLength)
      for (let i=tail.length-2; i>=0; i--) {
        if (tail[i]===0xff && tail[i+1]===0xd9) {
          const trimmed=tailStart+i+2
          jpeg=await inspectJPEG(file.slice(start,start+trimmed)).catch(()=>null)
          if (jpeg) { validLen=trimmed; break }
        }
      }
    }
    if (!jpeg || (preview && preview.width*preview.height>=jpeg.width*jpeg.height)) return
    const removed = jpeg.remove.reduce((sum, [a, b]) => sum + (b - a), 0)
    preview = {offset:start,length:validLen,width:jpeg.width,height:jpeg.height,orientation:jpeg.orientation,cleanLength:Math.max(0,validLen-removed)}
  }
  type Group = 'main'|'photo'|'gps'|'image'|'maker'|'preview'
  async function visit(offset:number, group:Group, context=root) {
    if (!offset || seen.has(context.base+offset)) return
    requireValid(seen.size<64,'Too many nested RAW directories.')
    seen.add(context.base+offset)
    const {fields:f,maker,jpgFromRaw,next} = await readIFD(get,context,offset,
      group==='gps'?gpsTags:group==='maker'?makerTags:group==='main'&&context.magic===85?panaTags:tags)
    const n = (tag:number) => value(f,tag) || 0
    const copy = (keys:Iterable<number>,to:Fields) => {
      for (const key of keys) {
        const v=f.get(key)
        if(v && v.count<=256) to.set(key,v)
      }
    }
    if (group==='gps') {copy(gpsTags,meta.gps);return}
    if (group==='maker') {
      const s=f.get(224)?.values
      if (/Canon/i.test(make) && s && s.length>=7) sensor=[s[5]-s[3]+1,s[6]-s[4]+1]
      if (/Nikon/i.test(make)) await visit(n(17),'preview',context)
      if (/olympus|om digital/i.test(make)) {
        const cs=n(0x2020), ip=n(0x2040)
        if (cs) await visit(cs,'maker',context)
        if (ip) await visit(ip,'maker',context)
        const pStart=n(0x0101), pLen=n(0x0102)
        if (pStart && pLen) {
          await candidate(context.base+pStart,pLen)
          if (!preview) await candidate(root.base+pStart,pLen)
        }
        const cw=n(0x0614), ch=n(0x0615)
        if (cw && ch) crop=[cw,ch]
      }
      return
    }
    if (group==='main') {
      make=text(f,271);model=text(f,272);orientation=n(274)
      dng=f.has(50706)
      frame=[n(256),n(257)]
      if (context.magic===85) {
        if (n(2) && n(3)) sensor=[n(2),n(3)]
        if (n(7)>n(5) && n(6)>n(4)) crop=[n(7)-n(5),n(6)-n(4)]
      }
      copy([271,272,306],meta.main)
      await visit(n(34665),'photo')
      await visit(n(34853),'gps')
    }
    if (group==='photo') {
      copy([33434,33437,34855,36867,37386],meta.photo)
      exif=[n(40962),n(40963)]
      if (maker && maker<=file.size-18) {
        const mh=await get(maker,12)
        // Nikon type 3 and Olympus MakerNotes embed a separate TIFF offset space. Canon uses the parent base.
        if (ascii(mh,0,6)==='Nikon\0') {
          const nested=await tiffHeader(get,maker+10)
          await visit(nested.first,'maker',nested)
        } else if (ascii(mh,0,8)==='OLYMPUS\0' && ['II','MM'].includes(ascii(mh,8,2))) {
          const nested={base:maker,le:ascii(mh,8,2)==='II',first:12,magic:42}
          await visit(nested.first,'maker',nested)
        } else if (cr2) await visit(maker,'maker')
      }
      return
    }
    if (n(262)===32803 || n(262)===34892 || (group==='image' && !n(254) && [34713,32767,32769,65535].includes(n(259)))) {
      raw=[n(256),n(257)]
      crop=f.get(50720)?.values ?? crop
    } else if ([6,7].includes(n(259)) && f.has(273)) {
      const offsets=f.get(273)!.values, sizes=f.get(279)?.values
      if (sizes && sizes.length===offsets.length && offsets.length<=128)
        for (const [i,at] of offsets.entries()) await candidate(context.base+at,sizes[i])
    }
    if(jpgFromRaw) await candidate(jpgFromRaw.offset,jpgFromRaw.length)
    if(n(513)) await candidate(context.base+n(513),n(514))
    for(const sub of f.get(330)?.values ?? []) await visit(sub,'image',context)
    if (next) await visit(next,group==='preview'?'preview':'image',context)
  }
  await visit(root.first,'main')
  const isNikon = /nikon/i.test(make)
  const isNrw = isNikon && (((file as File).name && /\.nrw$/i.test((file as File).name)) || /^NIKON$/i.test(make.trim()) || /coolpix/i.test(model))
  const format=dng?'DNG'
    :cr2 && /canon/i.test(make)?'CR2'
    :root.magic===85 || (raw[0] && /panasonic/i.test(make))?'RW2'
    :root.magic===0x4F52 || root.magic===0x5352 || (raw[0] && /olympus|om digital/i.test(make))?'ORF'
    :raw[0] && /sony/i.test(make)?'ARW'
    :raw[0] && isNrw?'NRW'
    :raw[0] && isNikon?'NEF'
    :raw[0] && /pentax|ricoh/i.test(make)?'PEF'
    :raw[0] && /samsung/i.test(make)?'SRW'
    :null
  requireValid(format,'Not a supported camera RAW. Select CR3, CR2, NEF, NRW, ARW, DNG, RAF, RW2, ORF, PEF or SRW.')
  // Nikon and Pentax store optical black margins in the CFA dimensions.
  if ((format==='NEF' || format==='NRW' || format==='PEF') && preview) {
    const w=Math.max(preview.width,preview.height), h=Math.min(preview.width,preview.height)
    if(raw[0]>=w && raw[0]-w<=96 && raw[1]>=h && raw[1]-h<=72) crop=[w,h]
  }
  const [width,height]=[crop,exif,sensor,raw,frame].find(pair=>pair.length===2 &&
    pair.every(v=>Number.isInteger(v)&&v>0&&v<=65535)) ?? [0,0]
  requireValid(width && height && orientation<=8,'Missing or damaged camera dimensions.')
  const full=preview && ((preview.width===width && preview.height===height) ||
    (orientation===1 && preview.width===height && preview.height===width))
  const status:Status=!preview?'missing_or_corrupt':full?'full_preview':'reduced_preview'
  return {format,width,height,orientation:orientation||preview?.orientation||1,model,meta,preview,status,
    raster:undefined,physical:true}
}

async function inspectRAF(file: Blob) {
  requireValid(file.size>=160,'Truncated RAF header. Copy the original file again.')
  const hdr=await read(file,0,160)
  requireValid(ascii(hdr,0,15)==='FUJIFILMCCD-RAW','Invalid Fujifilm RAF header.')
  const model=new TextDecoder().decode(new Uint8Array(hdr.buffer,hdr.byteOffset+28,32)).split('\0')[0].trim().slice(0,100)
  const jpegOffset=hdr.getUint32(84,false), jpegLen=hdr.getUint32(88,false)
  const cfaOffset=hdr.getUint32(92,false), cfaLen=hdr.getUint32(96,false)
  let preview: Inspection['preview']
  let meta=capture()
  if (jpegOffset>=100 && jpegLen>=4 && jpegOffset<=file.size-jpegLen &&
      (await read(file,jpegOffset,2)).getUint16(0)===0xffd8) {
    const jpeg=await inspectJPEG(file.slice(jpegOffset,jpegOffset+jpegLen)).catch(()=>null)
    if (jpeg) {
      const removed=jpeg.remove.reduce((sum,[a,b])=>sum+(b-a),0)
      preview={offset:jpegOffset,length:jpegLen,width:jpeg.width,height:jpeg.height,
        orientation:jpeg.orientation,cleanLength:Math.max(0,jpegLen-removed)}
      meta=jpeg.meta
    }
  }
  let crop=[0,0], raw=[0,0]
  if (cfaOffset>=100 && cfaLen>=4 && cfaLen<=windowSize && cfaOffset<=file.size-cfaLen) {
    const cfa=await read(file,cfaOffset,cfaLen)
    const count=cfa.getUint32(0,false)
    for (let i=0,p=4; i<Math.min(count,256) && p+4<=cfa.byteLength; i++) {
      const tag=cfa.getUint16(p,false), len=cfa.getUint16(p+2,false)
      p+=4
      if (p+len>cfa.byteLength) break
      if (tag===0x0111 && len>=4) crop=[cfa.getUint16(p+2,false),cfa.getUint16(p,false)]
      else if ((tag===0x0100 || tag===0x0121) && len>=4) raw=[cfa.getUint16(p+2,false),cfa.getUint16(p,false)]
      p+=len
    }
  }
  if (!crop[0] && preview && raw[0]>=preview.width &&
      raw[0]-preview.width<=Math.min(160,Math.floor(preview.width*0.05)) &&
      raw[1]>=preview.height && raw[1]-preview.height<=Math.min(96,Math.floor(preview.height*0.05))) {
    crop=[preview.width,preview.height]
  }
  const [width,height]=[crop,raw,preview?[preview.width,preview.height]:[0,0]].find(pair=>pair.length===2 &&
    pair.every(v=>Number.isInteger(v)&&v>0&&v<=65535)) ?? [0,0]
  requireValid(width && height,'Missing or damaged Fujifilm RAF dimensions.')
  const orientation=preview?.orientation || 1
  const full=preview && ((preview.width===width && preview.height===height) ||
    (orientation===1 && preview.width===height && preview.height===width))
  const status:Status=!preview?'missing_or_corrupt':full?'full_preview':'reduced_preview'
  return {format:'RAF',width,height,orientation,model,meta,preview,status,raster:undefined,physical:true}
}

export async function inspectRaw(file: Blob) {
  requireValid(file.size>=12,'Truncated RAW header. Copy the original file again.')
  const head=await read(file,0,12)
  if (ascii(head,4,4)==='ftyp') return {...await parseCR3(file),format:'CR3'}
  if (ascii(head,0,12)==='FUJIFILMCCD-') return inspectRAF(file)
  return inspectTIFFRaw(file,ascii(head,8,4)==='CR\x02\0')
}
