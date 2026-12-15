export type RawMode = 'auto' | 'preview' | 'sensor'

export type FileKind = 'raw' | 'tiff' | 'photo' | 'unsupported'

export interface ExifSummary {
  make?: string
  model?: string
  exposure?: string
  aperture?: string
  iso?: number
  focal?: string
  date?: string
  dateCompact?: string
  timeCompact?: string
  hasGps?: boolean
  gpsLat?: number
  gpsLon?: number
  gpsCoords?: string
  gpsAlt?: string
}

export interface FileInspection {
  path: string
  kind: FileKind
  format: string
  bytes: number
  width: number
  height: number
  orientation: number
  model?: string
  previewStatus?: 'full_preview' | 'reduced_preview' | 'missing_or_corrupt'
  previewWidth?: number
  previewHeight?: number
  pageCount?: number
  hasGps?: boolean
  removedSegmentsEstimate?: number
  exif?: ExifSummary
  warning?: string
}

export interface ConvertRawOptions {
  mode?: RawMode
  quality?: number
  stripExif?: boolean
}

export interface ConvertRawResult {
  bytes: Uint8Array
  width: number
  height: number
  format: string
  strategy: 'embedded-exact' | 'embedded-rotated' | 'sensor-fallback' | 'sensor-forced'
  warning?: string
}

export interface SplitTiffOptions {
  quality?: number
  stripExif?: boolean
  firstPageOnly?: boolean
}

export interface TiffPageResult {
  pageNumber: number
  totalPages: number
  fileName: string
  bytes: Uint8Array
  width: number
  height: number
}

export interface StripExifOptions {
  quality?: number
  autoRotate?: boolean
}

export interface StripExifResult {
  bytes: Uint8Array
  format: 'JPG' | 'PNG'
  width: number
  height: number
  rotated: boolean
  removedSegments: number
  gpsRemoved: boolean
  cameraMakeModelRemoved: boolean
  bytesBefore: number
  bytesAfter: number
}

export interface ProcessPathOptions {
  outDir?: string
  mode?: RawMode
  quality?: number
  stripExif?: boolean
  exifOnly?: boolean
  recursive?: boolean
  concurrency?: number
  dryRun?: boolean
  onProgress?: (event: ProgressEvent) => void
}

export interface ProgressEvent {
  index: number
  total: number
  inputPath: string
  status: 'ok' | 'warn' | 'error' | 'dry-run'
  message: string
}

export interface ProcessedFileRecord {
  input: string
  kind: FileKind
  format: string
  status: 'ok' | 'skipped' | 'error' | 'dry-run'
  strategy?: string
  outputs: string[]
  width?: number
  height?: number
  bytesIn: number
  bytesOut: number
  gpsRemoved?: boolean
  removedSegments?: number
  warning?: string
  error?: string
  inspection?: FileInspection
}

export interface BatchSummary {
  input: string
  outDir: string
  dryRun: boolean
  mode: RawMode
  exifOnly: boolean
  stripExif: boolean
  durationMs: number
  totals: {
    scanned: number
    processed: number
    outputsWritten: number
    reducedPreviews: number
    sensorFallbacks: number
    gpsRemoved: number
    warnings: number
    errors: number
    bytesIn: number
    bytesOut: number
  }
  formats: Record<string, number>
  files: ProcessedFileRecord[]
}
