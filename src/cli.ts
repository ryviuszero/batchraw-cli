import { basename } from 'node:path'
import { parseArgs } from 'node:util'
import { processPath, type RawMode } from './index'

const VERSION = '0.1.0'

const HELP_TEXT = `batchraw v${VERSION} — Zero-native-dependency local batch RAW, multipage TIFF & EXIF CLI
Web Workbench: https://batchraw.com/

Usage:
  batchraw <input-file-or-dir> [options]

Options:
  -o, --out <dir>              Destination folder (default: ./batchraw-out; never overwrites originals)
  --mode <auto|preview|sensor> RAW decode strategy (default: auto)
                                 auto    = exact full-size embedded JPEG, auto-upgrade reduced/missing previews via LibRaw WASM
                                 preview = embedded JPEG only (warns on reduced previews)
                                 sensor  = full LibRaw WASM sensor decode for all RAWs
  -q, --quality <1-100>        JPEG quality when encoding pixels (default: 90)
  --strip-exif                 Strip EXIF/GPS metadata from converted outputs
  --exif-only                  Clean EXIF/GPS from JPG/PNG inputs only (lossless for upright files, auto-rotates portraits)
  -c, --concurrency <n>        Bounded worker concurrency (default: 4)
  --no-recursive               Process top-level directory only
  --dry-run                    Inspect files, formats, reduced-preview risks, and GPS tags without writing
  --json                       Emit machine-readable JSON summary to stdout
  -v, --version                Print version
  -h, --help                   Show this help

Examples:
  npx batchraw ./SDCard --out ./jpgs
  npx batchraw ./SDCard --out ./jpgs --strip-exif
  npx batchraw ./photos --exif-only --out ./clean
  npx batchraw ./scan.tiff --out ./pages
  npx batchraw ./SDCard --dry-run --json
`

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

async function main() {
  let parsed
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        out: { type: 'string', short: 'o' },
        mode: { type: 'string', default: 'auto' },
        quality: { type: 'string', short: 'q' },
        'strip-exif': { type: 'boolean', default: false },
        'exif-only': { type: 'boolean', default: false },
        concurrency: { type: 'string', short: 'c' },
        'no-recursive': { type: 'boolean', default: false },
        'dry-run': { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
        version: { type: 'boolean', short: 'v', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    })
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`)
    console.error('Run `batchraw --help` for usage.')
    process.exit(1)
  }

  const { values, positionals } = parsed

  if (values.help) {
    console.log(HELP_TEXT)
    return
  }
  if (values.version) {
    console.log(VERSION)
    return
  }

  const inputPath = positionals[0]
  if (!inputPath) {
    console.error('Error: Missing <input-file-or-dir>. Run `batchraw --help` for usage.')
    process.exit(1)
  }

  const mode = (values.mode ?? 'auto') as RawMode
  if (!['auto', 'preview', 'sensor'].includes(mode)) {
    console.error(`Error: Invalid --mode "${mode}". Expected auto, preview, or sensor.`)
    process.exit(1)
  }

  let quality = 90
  if (values.quality !== undefined) {
    quality = Number(values.quality)
    if (!Number.isInteger(quality) || quality < 1 || quality > 100) {
      console.error('Error: --quality must be an integer between 1 and 100.')
      process.exit(1)
    }
  }

  let concurrency = 4
  if (values.concurrency !== undefined) {
    concurrency = Number(values.concurrency)
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 32) {
      console.error('Error: --concurrency must be an integer between 1 and 32.')
      process.exit(1)
    }
  }

  const jsonMode = Boolean(values.json)
  const summary = await processPath(inputPath, {
    outDir: values.out,
    mode,
    quality,
    stripExif: Boolean(values['strip-exif']),
    exifOnly: Boolean(values['exif-only']),
    recursive: !values['no-recursive'],
    concurrency,
    dryRun: Boolean(values['dry-run']),
    onProgress: jsonMode
      ? undefined
      : (ev) => {
          const tag =
            ev.status === 'error'
              ? 'ERR '
              : ev.status === 'warn'
                ? 'WARN'
                : ev.status === 'dry-run'
                  ? 'SCAN'
                  : 'OK  '
          console.log(`[${ev.index}/${ev.total}] ${tag} ${basename(ev.inputPath)} — ${ev.message}`)
        },
  })

  if (jsonMode) {
    console.log(JSON.stringify(summary, null, 2))
  } else {
    const t = summary.totals
    const fmtList = Object.entries(summary.formats)
      .map(([k, v]) => `${k}:${v}`)
      .join(', ')
    console.log('')
    console.log(
      summary.dryRun
        ? `Dry-run complete in ${(summary.durationMs / 1000).toFixed(2)}s — ${t.scanned} file(s) scanned (${fmtList || 'none'})`
        : `Done in ${(summary.durationMs / 1000).toFixed(2)}s — ${t.processed}/${t.scanned} processed, ${t.outputsWritten} file(s) written to ${summary.outDir}`,
    )
    if (t.bytesIn > 0) {
      console.log(
        `Data: ${formatBytes(t.bytesIn)} in${summary.dryRun ? '' : ` -> ${formatBytes(t.bytesOut)} out`}` +
          (t.sensorFallbacks ? ` | ${t.sensorFallbacks} reduced preview(s) auto-upgraded via LibRaw WASM` : '') +
          (t.gpsRemoved ? ` | ${t.gpsRemoved} file(s) GPS removed` : '') +
          (t.warnings ? ` | ${t.warnings} warning(s)` : '') +
          (t.errors ? ` | ${t.errors} error(s)` : ''),
      )
    }
  }

  if (summary.totals.errors > 0) {
    process.exit(1)
  }
}

main().catch((err) => {
  console.error(`Fatal: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
