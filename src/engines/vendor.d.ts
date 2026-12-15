declare module 'libraw-wasm/dist/libraw.js' {
  import type { LibRawMetadata, RawImageData, RawSensorData, LibRawSettings } from 'libraw-wasm'
  export default function init(options:{wasmBinary:Uint8Array; locateFile:()=>string}): Promise<{
    LibRaw: new () => {
      open(bytes:Uint8Array,settings:LibRawSettings):void
      metadata(full:boolean):LibRawMetadata | undefined
      rawImageData():RawSensorData | undefined
      imageData():RawImageData | undefined
      delete(): void
    }
  }>
}
declare module 'utif2' {
  export function decodeImage(bytes: ArrayBuffer, image: Record<string,number[]> & {data?:Uint8Array}): void
}
declare module 'libheif-js/libheif-wasm/libheif.js' {
  export interface HeifImage {
    handle: unknown
    get_width(): number
    get_height(): number
    is_primary(): boolean
    has_alpha_channel(): boolean
    is_premultiplied_alpha(): boolean
    display(imageData: { data: Uint8ClampedArray; width: number; height: number }, cb: (res: { data: Uint8ClampedArray; width: number; height: number } | null) => void): void
    free(): void
  }
  export interface HeifModule {
    HeifDecoder: new () => {
      decoder: unknown
      decode(data: Uint8Array): HeifImage[]
    }
    heif_context_free(ctx: unknown): void
  }
  export default function init(options: { wasmBinary?: Uint8Array; locateFile?: (path: string) => string }): HeifModule
}
