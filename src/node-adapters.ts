import { openAsBlob } from 'node:fs'
import { mkdir, readdir, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join, relative, resolve } from 'node:path'
import { Worker } from 'node:worker_threads'
import jpeg from 'jpeg-js'
import { encodePixels, surface } from './engines/pixels'
import type { Mosaic } from './engines/unpack'

const SKIP_DIRS = new Set(['.git', 'node_modules', '.DS_Store'])

export async function openFileAsBlob(filePath: string): Promise<Blob> {
  const blob = await openAsBlob(filePath)
  Object.defineProperty(blob, 'name', {
    value: basename(filePath),
    configurable: true,
  })
  return blob
}

export async function unpackRawInWorker(filePath: string): Promise<Mosaic> {
  const workerUrl = new URL('./unpack-worker.js', import.meta.url)
  const worker = new Worker(workerUrl, { workerData: filePath })
  try {
    return await new Promise<Mosaic>((resolvePromise, reject) => {
      worker.once('message', (msg: Mosaic | { __error: string }) => {
        if (msg && typeof msg === 'object' && '__error' in msg) {
          reject(new Error(msg.__error))
        } else {
          resolvePromise(msg)
        }
      })
      worker.once('error', reject)
      worker.once('exit', (code) => {
        if (code !== 0) reject(new Error(`LibRaw worker exited with code ${code}`))
      })
    })
  } finally {
    await worker.terminate()
  }
}

export async function rotateJpegPixels(
  cleanBlob: Blob,
  orientation: number,
  format: 'JPG' | 'PNG',
  quality = 95,
): Promise<{ blob: Blob; width: number; height: number }> {
  if (format !== 'JPG') {
    throw new Error(
      'EXIF-rotated PNG auto-rotation requires a browser canvas. Open https://batchraw.com/remove-exif-data/ for rotated PNGs.',
    )
  }
  const input = Buffer.from(await cleanBlob.arrayBuffer())
  const decoded = jpeg.decode(input, {
    useTArray: true,
    formatAsRGBA: true,
    maxMemoryUsageInMB: 1024,
    maxResolutionInMP: 150,
  })
  const data = decoded.data
  const surf = surface(decoded.width, decoded.height, orientation, null, (x, y, out, i) => {
    const p = (y * decoded.width + x) * 4
    out[i] = data[p]
    out[i + 1] = data[p + 1]
    out[i + 2] = data[p + 2]
  })
  const blob = await encodePixels(surf, quality)
  return { blob, width: surf.width, height: surf.height }
}

export async function collectInputFiles(
  inputPath: string,
  recursive: boolean,
  excludeDir?: string,
): Promise<{ rootDir: string; isSingleFile: boolean; files: string[] }> {
  const absInput = resolve(inputPath)
  const absExclude = excludeDir ? resolve(excludeDir) : undefined
  const info = await stat(absInput)
  if (info.isFile()) {
    return { rootDir: dirname(absInput), isSingleFile: true, files: [absInput] }
  }
  if (!info.isDirectory()) {
    throw new Error(`Input path is neither a file nor a directory: ${inputPath}`)
  }

  const files: string[] = []
  async function walk(dir: string) {
    if (absExclude && (dir === absExclude || dir.startsWith(absExclude + '\\') || dir.startsWith(absExclude + '/'))) {
      return
    }
    const entries = await readdir(dir, { withFileTypes: true })
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (!recursive || SKIP_DIRS.has(entry.name)) continue
        await walk(join(dir, entry.name))
      } else if (entry.isFile()) {
        files.push(join(dir, entry.name))
      }
    }
  }
  await walk(absInput)
  return { rootDir: absInput, isSingleFile: false, files }
}

export function allocateOutputPath(
  outDir: string,
  rootDir: string,
  inputPath: string,
  desiredFileName: string,
  claimed: Set<string>,
): string {
  const relDir = relative(rootDir, dirname(inputPath))
  const safeRelDir = relDir && !relDir.startsWith('..') ? relDir : ''
  const targetDir = safeRelDir ? join(outDir, safeRelDir) : outDir
  const ext = extname(desiredFileName)
  const stem = ext ? desiredFileName.slice(0, -ext.length) : desiredFileName
  let candidate = join(targetDir, desiredFileName)
  let counter = 2
  while (claimed.has(candidate.toLowerCase())) {
    candidate = join(targetDir, `${stem}-${counter}${ext}`)
    counter++
  }
  claimed.add(candidate.toLowerCase())
  return candidate
}

export async function writeOutputBytes(targetPath: string, bytes: Uint8Array): Promise<void> {
  await mkdir(dirname(targetPath), { recursive: true })
  await writeFile(targetPath, bytes)
}
