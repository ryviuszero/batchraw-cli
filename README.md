# `batchraw`

**Zero-native-dependency local CLI & Node.js library to batch-convert camera RAW folders (`CR3`, `CR2`, `ARW`, `NEF`, `NRW`, `DNG`, `RAF`, `RW2`, `ORF`, `PEF`) to JPG, split multipage TIFF scans, and strip EXIF/GPS metadata.**

Runs on Windows, macOS, and Linux with **Node.js >= 20** — no `exiftool`, no `dcraw`, no `ImageMagick`, no `sharp` / `node-gyp` C++ compilation, and **zero cloud uploads**.

> **Prefer a visual browser workbench** with darkroom split-compare, live before/after inspection, and zero CLI? Use **[BatchRAW Web](https://batchraw.com/)** — 100% local in Chrome/Edge, zero uploads, no batch GB or photo-count cap (benchmarked in Chromium at 4,000 Canon EOS R3 `.CR3` files / 49.1 GB input → 4.76 GB JPGs at ~8 MB JS heap).

---

## Quick Start

```bash
# 1. Batch-convert a camera SD card or folder to JPG (preserves subfolder tree)
npx batchraw ./SDCard --out ./jpgs

# 2. Convert RAWs to JPG and strip EXIF/GPS in one pass
npx batchraw ./SDCard --out ./jpgs --strip-exif

# 3. Strip EXIF/GPS from existing JPG/PNG folders (originals never overwritten)
npx batchraw ./photos --exif-only --out ./clean

# 4. Split a multipage TIFF scan into numbered JPGs (-p001, -p002, ...)
npx batchraw ./scan.tiff --out ./pages

# 5. Audit a folder without writing files (ideal for scripts & AI coding agents)
npx batchraw ./SDCard --dry-run --json
```

### Install as AI Agent Skills (`skills.sh`)

Give Claude Code, Cursor, Codex, or Antigravity direct local RAW, EXIF, and TIFF capabilities:

```bash
# Install all 4 task-focused skills (raw-to-jpg, remove-exif, tiff-to-jpg, exif-viewer)
npx skills add ryviuszero/batchraw-cli

# Or install a specific skill
npx skills add ryviuszero/batchraw-cli --skill raw-to-jpg
npx skills add ryviuszero/batchraw-cli --skill remove-exif
npx skills add ryviuszero/batchraw-cli --skill tiff-to-jpg
npx skills add ryviuszero/batchraw-cli --skill exif-viewer
```

---

## Why `batchraw` vs Existing Tools?

| Capability | `batchraw` | `extract-raw-preview` | `raw2jpg` | `exiftool` |
| --- | --- | --- | --- | --- |
| Zero native C++ / system binaries (`npx` ready on Win/Mac/Linux) | **Yes** (pure JS + WASM) | Yes | No (needs `dcraw` on Win/Linux) | No (Perl/binary install) |
| Recursive SD-card folder tree & collision-safe naming | **Yes** | Single-file CLI | Yes | Complex flags |
| Detects reduced previews (e.g. Sony A7 III `1616×1080`, Fuji `1920×1280`) | **Yes** | No | N/A | Manual tag check |
| Auto-upgrades reduced/missing previews via built-in **LibRaw WASM** | **Yes (`--mode auto`)** | No | Via `dcraw` (no CR3) | No |
| Multipage TIFF → numbered JPGs + EXIF/GPS strip in one tool | **Yes** | No | No | Separate tools |
| Machine-readable `--dry-run --json` + AI Agent `SKILL.md` | **Yes** | Partial (`--json`) | No | No |

---

## Supported Formats & CLI Options

- **Camera RAW**: `.cr3`, `.cr2`, `.arw`, `.nef`, `.nrw`, `.dng`, `.raf`, `.rw2`, `.orf`, `.pef`
- **Multipage TIFF**: `.tif`, `.tiff` (8/16-bit grayscale, RGB, CMYK strips; numbered `-p001.jpg`, `-p002.jpg`, ...)
- **EXIF / GPS Strip**: `.jpg`, `.jpeg`, `.png`

| Flag | Default | Description |
| --- | --- | --- |
| `-o, --out <dir>` | `./batchraw-out` | Destination folder; never overwrites input files in place |
| `--mode <auto\|preview\|sensor>` | `auto` | `auto` extracts full-size embedded JPEG and automatically falls back to `LibRaw WASM` when a camera embeds a reduced/missing preview; `preview` extracts embedded JPEG only (with explicit warning); `sensor` forces full-sensor decode |
| `-q, --quality <1-100>` | `90` | JPEG quality when encoding pixels (sensor decode, TIFF split, rotated exports) |
| `--strip-exif` | `false` | Strip EXIF/GPS metadata from converted outputs |
| `--exif-only` | `false` | Process JPG/PNG inputs for EXIF/GPS removal only (skip RAW/TIFF conversion) |
| `-c, --concurrency <n>` | `4` | Bounded worker concurrency to keep RAM flat on large folders |
| `--no-recursive` | `false` | Process top-level directory only |
| `--dry-run` | `false` | Scan and report file counts, formats, reduced-preview risks, and GPS tags without writing |
| `--json` | `false` | Emit machine-readable JSON summary to `stdout` |

---

## Programmatic Node.js / TypeScript API

```ts
import { processPath, inspectFile, convertRaw, splitTiff, stripExif } from 'batchraw'

// Batch-process a folder with automatic reduced-preview WASM fallback
const summary = await processPath('./SDCard', {
  outDir: './jpgs',
  mode: 'auto',
  stripExif: true,
  concurrency: 4,
})

console.log(summary.totals)

// Inspect a single RAW or photo without writing
const info = await inspectFile('./SDCard/DSC0001.ARW')
console.log(info.format, info.width, info.height, info.previewStatus)
```

---

## Honest Caveats

- **Not a Lightroom replacement**: `batchraw` is built for fast local proofing, camera-JPEG extraction, reliable full-sensor fallback on reduced previews, multipage TIFF splitting, and EXIF/GPS delivery cleanup — not creative RAW color grading.
- **Full-sensor decode guard**: LibRaw WASM full-sensor decoding enforces a `96 MiB` single-file safety cap and runs each decode in an isolated Node `worker_thread` so WASM memory is released immediately after each file.
- **EXIF strip recompression**: Upright JPEGs and PNGs copy compressed scans losslessly (zero recompression). EXIF-rotated portrait JPEGs are automatically rotated upright and re-encoded at Q95 so they display correctly after the orientation tag is removed.

---

## License

MIT — see [LICENSE](./LICENSE). Built by [BatchRAW](https://batchraw.com/).
