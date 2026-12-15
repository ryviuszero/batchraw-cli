import { requireValid } from './binary'

// A browser may optimize Huffman tables independently for every canvas.
// Rewrite just the entropy codes into one common baseline alphabet. No
// coefficients are transformed or requantized. Each band starts a restart
// interval so the encoder's three DC predictors always start at zero.
type Codes={lengths:number[];symbols:number[]}
const dc:Codes={lengths:[0,0,0,12],symbols:Array.from({length:12},(_,i)=>i)}
const common=[0,1,2,3,17,4,18,33,5,49,65,19,34,6,81,97,113,240,20,50,129,145,161,35,66]
const ac:Codes={lengths:[0,1,2,2,3,4,6,7,0,0,137],symbols:[...common]}
for(let run=0;run<16;run++) for(let bits=1;bits<=10;bits++) {
  const symbol=run*16+bits
  if(!common.includes(symbol)) ac.symbols.push(symbol)
}

function table(id:number,{lengths,symbols}:Codes) {
  const counts=new Uint8Array(16)
  counts.set(lengths)
  return Uint8Array.of(255,196,0,19+symbols.length,id,...counts,...symbols)
}
function encodeTable({lengths,symbols}:Codes) {
  const codes=new Uint16Array(256), widths=new Uint8Array(256)
  let k=0,code=0
  for(let n=0;n<lengths.length;n++) {
    code*=2
    for(let j=0;j<lengths[n];j++) {
      const s=symbols[k++]
      codes[s]=code++
      widths[s]=n+1
    }
  }
  return {codes,widths}
}
const DC=encodeTable(dc), AC=encodeTable(ac)

function reader(bytes:Uint8Array,start:number) {
  let p=start,word=0,available=0
  return (count:number)=>{
    while(available<count) {
      const b=bytes[p++]
      if(b===255) requireValid(bytes[p++]===0,'Truncated JPEG band.')
      word=(word<<8)|b
      available+=8
    }
    available-=count
    return (word>>>available)&((1<<count)-1)
  }
}

type Decoder=(read:(n:number)=>number)=>number
function huffman(bytes:Uint8Array,offset:number):Decoder {
  const bounds=new Uint32Array(16), bases=new Int32Array(16)
  let end=0,at=offset+16
  for(let i=0;i<16;i++) {
    end*=2
    bases[i]=at-end
    const count=bytes[offset+i]
    bounds[i]=end+=count
    at+=count
  }
  return read=>{
    let code=0
    for(let i=0;i<16;i++) {
      code=code*2+read(1)
      if(code<bounds[i]) return bytes[bases[i]+code]
    }
    throw Error('Invalid JPEG band code.')
  }
}

function entropy(bytes:Uint8Array,start:number,mcus:number,blocks:[Decoder,Decoder][]) {
  const read=reader(bytes,start)
  let data=new Uint8Array(bytes.length*2+1024),at=0,word=0,bits=0
  const write=(v:number,n:number)=>{
    word=(word<<n)|v
    bits+=n
    while(bits>=8) {
      bits-=8
      if(at+2>data.length) {
        const larger=new Uint8Array(data.length*2)
        larger.set(data);data=larger
      }
      const b=(word>>>bits)&255
      data[at++]=b
      if(b===255) data[at++]=0
    }
  }
  for(let i=0;i<mcus;i++) for(const [diff,run] of blocks) {
    const n=diff(read)
    write(DC.codes[n],DC.widths[n])
    write(read(n),n)
    for(let k=1;k<64;) {
      const s=run(read)
      write(AC.codes[s],AC.widths[s])
      if(!s) break
      write(read(s&15),s&15)
      k+=1+(s>>4)
    }
  }
  if(bits) write((1<<(8-bits))-1,8-bits)
  return data.slice(0,at)
}

export class JPEGBands {
  private parts:BlobPart[]=[]
  private firstHeader?:Uint8Array<ArrayBuffer>
  private index=0
  constructor(private width:number,private height:number,private step:number) {}

  add(bytes:Uint8Array,h:number) {
    const tables=new Map<number,Decoder>(), factors=new Map<number,number>()
    const header:number[]=[255,216]
    let p=2,dx=1,dy=1
    const size=()=>2+bytes[p+2]*256+bytes[p+3]
    while(p<bytes.length && bytes[p+1]!==218) {
      const code=bytes[p+1],end=p+size()
      requireValid(bytes[p]===255 && end<=bytes.length && code!==194,'Expected a sequential JPEG band.')
      if(code===196) {
        for(let a=p+4;a<end;) {
          tables.set(bytes[a],huffman(bytes,a+1))
          a+=17+bytes.subarray(a+1,a+17).reduce((n,k)=>n+k,0)
        }
      } else {
        if(code===192) {
          bytes[p+5]=this.height>>8; bytes[p+6]=this.height
          for(let j=p+10;j<end;j+=3) {
            const x=bytes[j+1]>>4,y=bytes[j+1]&15
            factors.set(bytes[j],x*y)
            dx=Math.max(dx,x);dy=Math.max(dy,y)
          }
        }
        for(let j=p;j<end;j++) header.push(bytes[j])
      }
      p=end
    }
    requireValid(factors.size===3 && bytes[p+4]===3,'Unexpected canvas JPEG layout.')
    const blocks:[Decoder,Decoder][]=[]
    const scan=bytes.slice(p,p+size())
    for(let i=5;i<11;i+=2) {
      const count=factors.get(scan[i]),ids=scan[i+1]
      const d=tables.get(ids>>4),a=tables.get(16+(ids&15))
      requireValid(count && d && a,'Missing JPEG band table.')
      for(let j=0;j<count;j++) blocks.push([d,a])
      scan[i+1]=0
    }
    const cols=Math.ceil(this.width/(8*dx))
    if(!this.firstHeader) {
      this.firstHeader=new Uint8Array(header)
      const interval=cols*this.step/(8*dy)
      requireValid(interval<=65535 && Number.isInteger(interval),'Invalid JPEG restart interval.')
      this.parts.push(this.firstHeader,table(0,dc),table(16,ac),Uint8Array.of(255,221,0,4,interval>>8,interval),scan)
    } else {
      requireValid(header.length===this.firstHeader.length && header.every((b,i)=>b===this.firstHeader![i]),
        'Inconsistent JPEG bands.')
      this.parts.push(Uint8Array.of(255,208+((this.index-1)%8)))
    }
    this.parts.push(entropy(bytes,p+size(),cols*Math.ceil(h/(8*dy)),blocks))
    this.index++
  }
  finish() {
    return new Blob([...this.parts,Uint8Array.of(255,217)],{type:'image/jpeg'})
  }
}
