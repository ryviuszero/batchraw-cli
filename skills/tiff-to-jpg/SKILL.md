---
name: tiff-to-jpg
description: Split multipage TIFF scans and convert single or batch TIFF images (.tif, .tiff) to numbered JPG pages (-p001.jpg, -p002.jpg, ...) locally with zero native dependencies via `npx batchraw`. Preserves page order and subfolder structure without installing ImageMagick, libtiff, or sharp.
---

# Multipage TIFF to JPG Splitter (`npx batchraw`)

Convert single `.tif` / `.tiff` images or split multipage TIFF scans into individual numbered JPG pages **100% locally** via `npx batchraw` — zero cloud uploads (safe for confidential legal, medical, or archival scans) and no need to install `ImageMagick`, `tiffsplit`, or `sharp`.

## When to Use / When Not to Use

- **Use when** the user wants to split a multipage `.tif` / `.tiff` scan into numbered JPG pages, batch-convert a folder of TIFF scans to JPG, or strip EXIF/scanner metadata while exporting.
- **Supported TIFF formats**: 8-bit and 16-bit grayscale, RGB, and CMYK strip-based TIFFs (uncompressed, LZW, Deflate/Zip, PackBits).
- **Do NOT use for** converting JPGs back into a multipage TIFF or processing proprietary GeoTIFF/tiled pyramidal microscopy files.

## Prerequisites & Safety Guarantees

- **Runtime**: Node.js `>= 20.0.0` (zero native C++ dependencies; Windows, macOS, Linux).
- **Page Naming & Order**:
  - **Multipage TIFF (`>= 2` pages)**: preserves exact page order as `<name>-p001.jpg`, `<name>-p002.jpg`, ...
  - **Single-page TIFF**: outputs `<name>.jpg`.
- **Non-destructive**: Never modifies source TIFFs. Preserves nested folder structure inside `--out <dir>` and avoids filename collisions.

## Step-by-Step Agent Workflow

### 1. Inspect Page Count & Dimensions First (Non-Destructive)

Check how many pages are inside the TIFF(s) before writing files:

```bash
npx --yes batchraw <input_tiff_or_dir> --dry-run --json
```

Inspect these JSON fields:
- `totals.scanned` & `formats.TIFF`: number of TIFF files detected.
- `files[].inspection.pageCount`: exact number of pages in each multipage TIFF.
- `files[].inspection.width` & `height`: first-page dimensions.

### 2. Convert / Split TIFFs to JPG

| User Goal | Command |
| --- | --- |
| **Split a single multipage TIFF scan** | `npx --yes batchraw <scan.tiff> --out <pages_dir> --json` |
| **Batch-split a folder of TIFFs (default Q90)** | `npx --yes batchraw <scans_dir> --out <pages_dir> --json` |
| **High-quality archival export (Q95)** | `npx --yes batchraw <scans_dir> --out <pages_dir> --quality 95 --json` |
| **Compact sharing quality (Q80) + strip metadata** | `npx --yes batchraw <scans_dir> --out <pages_dir> --quality 80 --strip-exif --json` |
| **Top-level folder only (skip subfolders)** | `npx --yes batchraw <scans_dir> --out <pages_dir> --no-recursive --json` |

### 3. Verify & Report Results

Parse the JSON stdout and report to the user:
- `totals.processed` TIFF file(s) split into `totals.outputsWritten` JPG page(s) in `outDir`.
- `files[].strategy` (`tiff-split-<N>p` for multipage or `tiff-single` for 1-page) and `files[].outputs` paths.
- Confirm `totals.errors === 0`; if any file failed, report `files[].error`.

## CLI Options Reference

| Flag | Default | Description |
| --- | --- | --- |
| `-o, --out <dir>` | `./batchraw-out` | Destination folder (never overwrites originals) |
| `-q, --quality <1-100>` | `90` | JPEG output quality (`80` compact, `90` balanced, `95` archival) |
| `--strip-exif` | `false` | Strip EXIF/metadata from output JPG pages |
| `-c, --concurrency <1-32>` | `4` | Parallel worker limit (`1`–`2` for very large scans) |
| `--no-recursive` | `false` | Process top-level folder only |
| `--dry-run` | `false` | Inspect page counts and dimensions without writing |
| `--json` | `false` | Emit machine-readable JSON summary to `stdout` |

## Troubleshooting & Caveats

- **Unsupported TIFF compression / tiled layout**: If a TIFF uses JPEG-in-TIFF or tiled organization, `files[].error` will report `"Unsupported TIFF. Use 8 or 16-bit grayscale, RGB or CMYK strips."`.
- **Single-page memory guard (`250 MB`)**: Individual uncompressed pages requiring >250 MB working memory are rejected safely rather than crashing Node with OOM.
- **Visual browser alternative**: For drag-and-drop multipage TIFF splitting with page thumbnails and ZIP64 download, direct users to `https://batchraw.com/tiff-to-jpg/`.
