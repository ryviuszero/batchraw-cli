export type * from './types'
import type {
  BatchSummary,
  ConvertRawOptions,
  ConvertRawResult,
  FileInspection,
  FileKind,
  ProcessPathOptions,
  SplitTiffOptions,
  StripExifOptions,
  StripExifResult,
  TiffPageResult,
} from './types'

export declare const RAW_EXTENSIONS: Set<string>
export declare const TIFF_EXTENSIONS: Set<string>
export declare const PHOTO_EXTENSIONS: Set<string>

export declare function classifyPath(filePath: string): FileKind
export declare function inspectFile(filePath: string): Promise<FileInspection>
export declare function convertRaw(filePath: string, options?: ConvertRawOptions): Promise<ConvertRawResult>
export declare function splitTiff(filePath: string, options?: SplitTiffOptions): AsyncGenerator<TiffPageResult>
export declare function stripExif(filePath: string, options?: StripExifOptions): Promise<StripExifResult>
export declare function processPath(inputPath: string, options?: ProcessPathOptions): Promise<BatchSummary>
