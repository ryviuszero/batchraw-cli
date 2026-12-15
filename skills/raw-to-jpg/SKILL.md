---
name: raw-to-jpg
description: Batch-convert camera RAW photos and SD card folders (CR3, CR2, ARW, NEF, NRW, DNG, RAF, RW2, ORF, PEF) to full-resolution JPG locally with zero native dependencies via `npx batchraw`. Automatically detects reduced embedded previews (such as Sony A7 III 1616x1080 or Fujifilm RAF 1920x1280) and upgrades them using built-in LibRaw WASM full-sensor decoding.
---

# RAW to JPG Local Batch Converter (`npx batchraw`)

Convert single camera RAW files or entire nested SD card folders to JPG **100% locally** via `npx batchraw` — zero cloud uploads, zero native C++ compilation, and no need to install `dcraw`, `exiftool`, `LibRaw`, or `ImageMagick`.

## When to Use / When Not to Use

- **Use when** the user wants to convert `.cr3`, `.cr2`, `.arw`, `.nef`, `.nrw`, `.dng`, `.raf`, `.rw2`, `.orf`, or `.pef` files to JPG, extract full-size camera JPEGs, inspect RAW EXIF/sensor dimensions, or convert RAWs and strip GPS/EXIF in one pass.
- **Do NOT use for** creative RAW color grading / exposure sliders (use Lightroom / Darktable) or general PNG/WebP-only conversion.

## Prerequisites & Safety Guarantees

- **Runtime**: Node.js `>= 20.0.0` (uses built-in `fs.openAsBlob` and `worker_threads`; works on Windows, macOS, and Linux).
- **Non-destructive**: Never modifies or overwrites source files. Always writes to `--out <dir>` (default `./batchraw-out`), preserves nested subfolder structure, and auto-disambiguates duplicate basenames (e.g., `IMG_001.CR3` + `IMG_001.DNG` → `IMG_001.jpg` and `IMG_001-2.jpg`). Safe even if `--out` is placed inside the input folder.

## Step-by-Step Agent Workflow

### 1. Audit First (Non-Destructive)

Always inspect the input before converting so you know file counts, formats, and whether reduced previews will trigger LibRaw WASM decoding:

```bash
npx --yes batchraw <input_path> --dry-run --json
```

Inspect these JSON fields before proceeding:
- `totals.scanned` & `formats`: confirm RAW files were found (if `0`, check the path or whether `--no-recursive` was passed).
- `totals.reducedPreviews`: count of files whose embedded preview is smaller than the camera sensor (e.g., Sony A7 III `1616×1080` vs `6000×4000`, Fujifilm X-T2 `1920×1280` vs `6000×4000`, DJI DNG `960×720`, or Canon R5m2 C-RAW with no embedded preview).
- `files[].inspection.hasGps`: warn the user if GPS coordinates exist and offer `--strip-exif`.

### 2. Choose the Right Conversion Command

| User Goal | Command |
| --- | --- |
| **Best default (full resolution, fast)** — exact full-size embedded JPEG when available; auto-upgrades reduced/missing previews via built-in LibRaw WASM | `npx --yes batchraw <input> --out <out_dir> --json` |
| **Convert RAWs + strip GPS/EXIF in one pass** | `npx --yes batchraw <input> --out <out_dir> --strip-exif --json` |
| **Fast culling proofs only** (skip WASM sensor decode; warns explicitly on reduced previews) | `npx --yes batchraw <input> --out <out_dir> --mode preview --json` |
| **Force LibRaw WASM full-sensor decode on all RAWs** | `npx --yes batchraw <input> --out <out_dir> --mode sensor --quality 92 --json` |
| **Top-level directory only** (do not recurse into subfolders) | `npx --yes batchraw <input> --out <out_dir> --no-recursive --json` |
| **Low-RAM / huge folder** (limit parallel workers) | `npx --yes batchraw <input> --out <out_dir> --concurrency 2 --json` |

### 3. Verify & Report Results to the User

Parse the JSON stdout and report a concise summary:
- `totals.processed` / `totals.scanned` and `totals.outputsWritten`.
- `totals.sensorFallbacks`: explicitly highlight when reduced previews were automatically rescued to full resolution (e.g., *"3 Sony/Fuji RAWs had reduced previews and were automatically decoded at full sensor resolution via LibRaw WASM"*).
- `files[].strategy` values:
  - `embedded-exact`: zero-recompression exact camera JPEG copy.
  - `embedded-rotated`: embedded JPEG rotated upright in pure JS (used for portrait RAWs when stripping EXIF or when container orientation differs).
  - `sensor-fallback`: reduced/missing preview automatically decoded via LibRaw WASM.
  - `sensor-forced`: decoded via LibRaw WASM because `--mode sensor` was requested.
- `totals.errors`: if `> 0`, list each failed file and its `files[].error` message.

## CLI Options Reference

| Flag | Default | Description |
| --- | --- | --- |
| `-o, --out <dir>` | `./batchraw-out` | Output directory (never overwrites originals) |
| `--mode <auto\|preview\|sensor>` | `auto` | Decode strategy (`auto` recommended) |
| `-q, --quality <1-100>` | `90` | JPEG quality when encoding pixels (sensor decode / rotated exports) |
| `--strip-exif` | `false` | Strip EXIF/GPS/XMP/IPTC metadata from output JPGs |
| `-c, --concurrency <1-32>` | `4` | Parallel worker limit (`2` recommended for heavy WASM sensor batches) |
| `--no-recursive` | `false` | Skip subdirectories |
| `--dry-run` | `false` | Inspect only; write zero files |
| `--json` | `false` | Emit machine-readable JSON summary to `stdout` |

## Troubleshooting & Caveats

- **Single-file `96 MiB` WASM safety guard**: Full-sensor LibRaw WASM decoding enforces a `96 MiB` per-file cap. If a medium-format RAW exceeds `96 MiB`, re-run that file with `--mode preview` to extract its embedded JPEG.
- **Node version error**: Requires Node `>= 20.0.0` (for `fs.openAsBlob`). Check with `node -v`.
- **Visual browser alternative**: If the user prefers a zero-CLI darkroom workbench with interactive before/after split-compare, direct them to `https://batchraw.com/raw-to-jpg/`.
