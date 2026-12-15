import { stat } from 'node:fs/promises'
import { basename, extname, resolve } from 'node:path'
import { inspectPhoto, stripMetadata } from './engines/exif-strip'
import { convert } from './engines/export'
import { inspectJPEG, verifiedJPEG } from './engines/jpeg-exif'
import { inspectRaw } from './engines/raw-inspect'
import { summarizeExif } from './engines/tiff'
import { decodeTIFF, inspectTIFF } from './engines/tiff-decode'
import {
  allocateOutputPath,
  collectInputFiles,
  openFileAsBlob,
  rotateJpegPixels,
  unpackRawInWorker,
  writeOutputBytes,
} from './node-adapters'
import type {
  BatchSummary,
  ConvertRawOptions,
  ConvertRawResult,
  FileInspection,
  FileKind,
  ProcessedFileRecord,
  ProcessPathOptions,
  RawMode,
  SplitTiffOptions,
  StripExifOptions,
  StripExifResult,
  TiffPageResult,
} from './types'

export type * from './types'

export const RAW_EXTENSIONS = new Set([
  '.cr3',
  '.cr2',
  '.arw',
  '.nef',
  '.nrw',
  '.dng',
  '.raf',
  '.rw2',
  '.orf',
  '.pef',
])
export const TIFF_EXTENSIONS = new Set(['.tif', '.tiff'])
export const PHOTO_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png'])

export function classifyPath(filePath: string): FileKind {
  const ext = extname(filePath).toLowerCase()
  if (RAW_EXTENSIONS.has(ext)) return 'raw'
  if (TIFF_EXTENSIONS.has(ext)) return 'tiff'
  if (PHOTO_EXTENSIONS.has(ext)) return 'photo'
  return 'unsupported'
}

export async function inspectFile(filePath: string): Promise<FileInspection> {
  const absPath = resolve(filePath)
  const kind = classifyPath(absPath)
  const info = await stat(absPath)
  if (kind === 'unsupported') {
    return {
      path: absPath,
      kind,
      format: extname(absPath).replace(/^\./, '').toUpperCase() || 'UNKNOWN',
      bytes: info.size,
      width: 0,
      height: 0,
      orientation: 1,
    }
  }
  const blob = await openFileAsBlob(absPath)
  if (kind === 'raw') {
    const raw = await inspectRaw(blob)
    const exif = summarizeExif(raw.meta)
    let warning: string | undefined
    if (raw.status === 'reduced_preview' && raw.preview) {
      warning = `Embedded preview is reduced (${raw.preview.width}x${raw.preview.height} vs ${raw.width}x${raw.height} sensor); --mode auto will use LibRaw WASM full-sensor decode.`
    } else if (raw.status === 'missing_or_corrupt') {
      warning = `No full embedded JPEG preview found (${raw.width}x${raw.height} sensor); --mode auto will use LibRaw WASM full-sensor decode.`
    }
    return {
      path: absPath,
      kind,
      format: raw.format,
      bytes: info.size,
      width: raw.width,
      height: raw.height,
      orientation: raw.orientation,
      model: raw.model || undefined,
      previewStatus: raw.status,
      previewWidth: raw.preview?.width,
      previewHeight: raw.preview?.height,
      hasGps: Boolean(exif?.hasGps),
      exif,
      warning,
    }
  }
  if (kind === 'tiff') {
    const tiff = await inspectTIFF(blob, true)
    return {
      path: absPath,
      kind,
      format: 'TIFF',
      bytes: info.size,
      width: tiff.width,
      height: tiff.height,
      orientation: tiff.orientation,
      model: tiff.model || undefined,
      pageCount: tiff.pageCount,
    }
  }
  const photo = await inspectPhoto(blob)
  return {
    path: absPath,
    kind,
    format: photo.format,
    bytes: info.size,
    width: photo.width,
    height: photo.height,
    orientation: photo.orientation,
    model: photo.model || undefined,
    hasGps: photo.audit.gpsRemoved,
    removedSegmentsEstimate: photo.audit.removedSegments,
    exif: photo.exif,
  }
}

export async function convertRaw(
  filePath: string,
  options: ConvertRawOptions = {},
): Promise<ConvertRawResult> {
  const absPath = resolve(filePath)
  const mode: RawMode = options.mode ?? 'auto'
  const quality = options.quality ?? 90
  const strip = Boolean(options.stripExif)
  const blob = await openFileAsBlob(absPath)
  const info = await inspectRaw(blob)

  const hasFullPreview = info.status === 'full_preview' && Boolean(info.preview)
  const hasAnyPreview = Boolean(info.preview) && info.status !== 'missing_or_corrupt'

  const runSensor = async (strategy: 'sensor-fallback' | 'sensor-forced', warning?: string): Promise<ConvertRawResult> => {
    const out = await convert(
      blob,
      { mode: 'render', quality, edge: null, strip },
      () => unpackRawInWorker(absPath),
    )
    return {
      bytes: new Uint8Array(await out.blob.arrayBuffer()),
      width: out.width,
      height: out.height,
      format: info.format,
      strategy,
      warning,
    }
  }

  if (mode === 'sensor') {
    return runSensor('sensor-forced')
  }

  if (mode === 'auto' && !hasFullPreview) {
    const note = info.preview
      ? `Reduced preview (${info.preview.width}x${info.preview.height} vs ${info.width}x${info.height} sensor) -> decoded full sensor via LibRaw WASM`
      : `No embedded preview -> decoded full ${info.width}x${info.height} sensor via LibRaw WASM`
    return runSensor('sensor-fallback', note)
  }

  if (!hasAnyPreview || !info.preview) {
    throw new Error(
      `No embedded JPEG preview in ${basename(absPath)}. Re-run with --mode auto or --mode sensor to decode via LibRaw WASM.`,
    )
  }

  const p = info.preview
  const jpegBlob = blob.slice(p.offset, p.offset + p.length, 'image/jpeg')
  const warning =
    info.status === 'reduced_preview'
      ? `Reduced embedded preview (${p.width}x${p.height} vs ${info.width}x${info.height} sensor). Use --mode auto or --mode sensor for full resolution.`
      : undefined

  const outerOrient = info.orientation || 1
  const previewOrient = p.orientation || 1
  const needsPixelRotation =
    (outerOrient > 1 && (strip || previewOrient !== outerOrient)) ||
    (previewOrient > 1 && strip)

  if (!needsPixelRotation) {
    const verified = await verifiedJPEG(jpegBlob, p.width, p.height, strip)
    return {
      bytes: new Uint8Array(await verified.arrayBuffer()),
      width: p.width,
      height: p.height,
      format: info.format,
      strategy: 'embedded-exact',
      warning,
    }
  }

  // Strip orientation marker and bake rotation upright in pure JS so viewers never show sideways photos.
  const targetOrient = outerOrient > 1 ? outerOrient : previewOrient
  const { remove } = await inspectJPEG(jpegBlob)
  const parts: Blob[] = []
  let from = 0
  for (const [a, b] of remove) {
    parts.push(jpegBlob.slice(from, a))
    from = b
  }
  const cleanBlob = new Blob([...parts, jpegBlob.slice(from)], { type: 'image/jpeg' })
  const rotated = await rotateJpegPixels(cleanBlob, targetOrient, 'JPG', quality)
  const verified = await verifiedJPEG(rotated.blob, rotated.width, rotated.height, strip, strip ? undefined : info.meta)
  return {
    bytes: new Uint8Array(await verified.arrayBuffer()),
    width: rotated.width,
    height: rotated.height,
    format: info.format,
    strategy: 'embedded-rotated',
    warning,
  }
}

export async function* splitTiff(
  filePath: string,
  options: SplitTiffOptions = {},
): AsyncGenerator<TiffPageResult> {
  const absPath = resolve(filePath)
  const blob = await openFileAsBlob(absPath)
  const probe = await inspectTIFF(blob, true)
  const totalPages = probe.pageCount
  let pageNumber = 0
  for await (const page of decodeTIFF(blob, basename(absPath), {
    quality: options.quality ?? 90,
    strip: Boolean(options.stripExif),
    firstPageOnly: Boolean(options.firstPageOnly),
  })) {
    pageNumber++
    yield {
      pageNumber,
      totalPages,
      fileName: page.name,
      bytes: new Uint8Array(await page.blob.arrayBuffer()),
      width: page.width,
      height: page.height,
    }
  }
}

export async function stripExif(
  filePath: string,
  options: StripExifOptions = {},
): Promise<StripExifResult> {
  const absPath = resolve(filePath)
  const blob = await openFileAsBlob(absPath)
  const before = await inspectPhoto(blob)
  const autoRotate = options.autoRotate !== false
  const quality = options.quality ?? 95
  const result = await stripMetadata(blob, {
    autoRotate,
    rotatePixels: (cleanBlob, orientation, format) =>
      rotateJpegPixels(cleanBlob, orientation, format, quality),
  })
  const bytes = new Uint8Array(await result.blob.arrayBuffer())
  return {
    bytes,
    format: before.format,
    width: result.width,
    height: result.height,
    rotated: before.orientation > 1,
    removedSegments: result.audit.removedSegments,
    gpsRemoved: result.audit.gpsRemoved,
    cameraMakeModelRemoved: result.audit.cameraMakeModelRemoved,
    bytesBefore: result.audit.bytesBefore,
    bytesAfter: bytes.byteLength,
  }
}

async function runPool<T>(items: T[], concurrency: number, worker: (item: T, index: number) => Promise<void>) {
  const limit = Math.max(1, Math.min(concurrency, items.length || 1))
  let next = 0
  await Promise.all(
    Array.from({ length: limit }, async () => {
      while (next < items.length) {
        const idx = next++
        await worker(items[idx], idx)
      }
    }),
  )
}

export async function processPath(
  inputPath: string,
  options: ProcessPathOptions = {},
): Promise<BatchSummary> {
  const started = Date.now()
  const absInput = resolve(inputPath)
  const outDir = resolve(options.outDir ?? './batchraw-out')
  const mode: RawMode = options.mode ?? 'auto'
  const quality = options.quality ?? 90
  const strip = Boolean(options.stripExif)
  const exifOnly = Boolean(options.exifOnly)
  const recursive = options.recursive !== false
  const concurrency = Math.max(1, options.concurrency ?? 4)
  const dryRun = Boolean(options.dryRun)

  const { rootDir, files: allFiles } = await collectInputFiles(absInput, recursive, outDir)
  const targetFiles = allFiles.filter((f) => {
    const kind = classifyPath(f)
    if (exifOnly) return kind === 'photo'
    return kind === 'raw' || kind === 'tiff'
  })

  const claimed = new Set<string>()
  const records: ProcessedFileRecord[] = new Array(targetFiles.length)
  const formats: Record<string, number> = {}

  let processed = 0
  let outputsWritten = 0
  let reducedPreviews = 0
  let sensorFallbacks = 0
  let gpsRemoved = 0
  let warnings = 0
  let errors = 0
  let bytesIn = 0
  let bytesOut = 0

  await runPool(targetFiles, concurrency, async (filePath, idx) => {
    const kind = classifyPath(filePath)
    const fileStat = await stat(filePath)
    bytesIn += fileStat.size
    try {
      if (dryRun) {
        const inspection = await inspectFile(filePath)
        formats[inspection.format] = (formats[inspection.format] ?? 0) + 1
        if (inspection.previewStatus === 'reduced_preview' || inspection.previewStatus === 'missing_or_corrupt') {
          reducedPreviews++
        }
        if (inspection.warning) warnings++
        records[idx] = {
          input: filePath,
          kind,
          format: inspection.format,
          status: 'dry-run',
          outputs: [],
          width: inspection.width,
          height: inspection.height,
          bytesIn: fileStat.size,
          bytesOut: 0,
          gpsRemoved: inspection.hasGps,
          removedSegments: inspection.removedSegmentsEstimate,
          warning: inspection.warning,
          inspection,
        }
        options.onProgress?.({
          index: idx + 1,
          total: targetFiles.length,
          inputPath: filePath,
          status: 'dry-run',
          message: `${inspection.format} ${inspection.width}x${inspection.height}${inspection.warning ? ` (${inspection.warning})` : ''}`,
        })
        return
      }

      if (exifOnly && kind === 'photo') {
        const res = await stripExif(filePath, { quality: Math.max(quality, 95), autoRotate: true })
        const outPath = allocateOutputPath(outDir, rootDir, filePath, basename(filePath), claimed)
        await writeOutputBytes(outPath, res.bytes)
        formats[res.format] = (formats[res.format] ?? 0) + 1
        processed++
        outputsWritten++
        bytesOut += res.bytes.byteLength
        if (res.gpsRemoved) gpsRemoved++
        records[idx] = {
          input: filePath,
          kind,
          format: res.format,
          status: 'ok',
          strategy: res.rotated ? 'exif-strip-rotated' : 'exif-strip-lossless',
          outputs: [outPath],
          width: res.width,
          height: res.height,
          bytesIn: fileStat.size,
          bytesOut: res.bytes.byteLength,
          gpsRemoved: res.gpsRemoved,
          removedSegments: res.removedSegments,
        }
        options.onProgress?.({
          index: idx + 1,
          total: targetFiles.length,
          inputPath: filePath,
          status: 'ok',
          message: `Cleaned ${res.removedSegments} metadata segments${res.gpsRemoved ? ' (GPS removed)' : ''}`,
        })
        return
      }

      if (kind === 'raw') {
        const res = await convertRaw(filePath, { mode, quality, stripExif: strip })
        const stem = basename(filePath, extname(filePath))
        const outPath = allocateOutputPath(outDir, rootDir, filePath, `${stem}.jpg`, claimed)
        await writeOutputBytes(outPath, res.bytes)
        formats[res.format] = (formats[res.format] ?? 0) + 1
        processed++
        outputsWritten++
        bytesOut += res.bytes.byteLength
        if (res.strategy === 'sensor-fallback') {
          reducedPreviews++
          sensorFallbacks++
        } else if (res.warning) {
          reducedPreviews++
        }
        if (res.warning) warnings++
        records[idx] = {
          input: filePath,
          kind,
          format: res.format,
          status: 'ok',
          strategy: res.strategy,
          outputs: [outPath],
          width: res.width,
          height: res.height,
          bytesIn: fileStat.size,
          bytesOut: res.bytes.byteLength,
          warning: res.warning,
        }
        options.onProgress?.({
          index: idx + 1,
          total: targetFiles.length,
          inputPath: filePath,
          status: res.warning ? 'warn' : 'ok',
          message: `${res.format} -> ${res.width}x${res.height} [${res.strategy}]${res.warning ? ` (${res.warning})` : ''}`,
        })
        return
      }

      if (kind === 'tiff') {
        const outPaths: string[] = []
        let totalOutBytes = 0
        let firstW = 0
        let firstH = 0
        for await (const page of splitTiff(filePath, { quality, stripExif: strip })) {
          const outPath = allocateOutputPath(outDir, rootDir, filePath, page.fileName, claimed)
          await writeOutputBytes(outPath, page.bytes)
          outPaths.push(outPath)
          totalOutBytes += page.bytes.byteLength
          if (!firstW) {
            firstW = page.width
            firstH = page.height
          }
        }
        formats['TIFF'] = (formats['TIFF'] ?? 0) + 1
        processed++
        outputsWritten += outPaths.length
        bytesOut += totalOutBytes
        records[idx] = {
          input: filePath,
          kind,
          format: 'TIFF',
          status: 'ok',
          strategy: outPaths.length > 1 ? `tiff-split-${outPaths.length}p` : 'tiff-single',
          outputs: outPaths,
          width: firstW,
          height: firstH,
          bytesIn: fileStat.size,
          bytesOut: totalOutBytes,
        }
        options.onProgress?.({
          index: idx + 1,
          total: targetFiles.length,
          inputPath: filePath,
          status: 'ok',
          message: `TIFF -> ${outPaths.length} JPG page(s)`,
        })
        return
      }
    } catch (err) {
      errors++
      const message = err instanceof Error ? err.message : String(err)
      records[idx] = {
        input: filePath,
        kind,
        format: extname(filePath).replace(/^\./, '').toUpperCase() || 'UNKNOWN',
        status: 'error',
        outputs: [],
        bytesIn: fileStat.size,
        bytesOut: 0,
        error: message,
      }
      options.onProgress?.({
        index: idx + 1,
        total: targetFiles.length,
        inputPath: filePath,
        status: 'error',
        message,
      })
    }
  })

  return {
    input: absInput,
    outDir,
    dryRun,
    mode,
    exifOnly,
    stripExif: strip,
    durationMs: Date.now() - started,
    totals: {
      scanned: targetFiles.length,
      processed,
      outputsWritten,
      reducedPreviews,
      sensorFallbacks,
      gpsRemoved,
      warnings,
      errors,
      bytesIn,
      bytesOut,
    },
    formats,
    files: records,
  }
}
