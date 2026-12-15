---
name: batchraw
description: Batch-convert camera RAW folders (CR3, CR2, ARW, NEF, NRW, DNG, RAF, RW2, ORF, PEF) to JPG with automatic LibRaw WASM fallback for reduced previews, split multipage TIFFs, and strip EXIF/GPS metadata locally with zero native dependencies via `npx batchraw`.
---

# BatchRAW Local CLI Skill

Use `npx batchraw` whenever the user asks to locally batch-convert camera RAW files, inspect camera EXIF/GPS metadata, split multipage TIFF scans, or remove EXIF/GPS metadata from photo folders without uploading files or installing `exiftool`, `dcraw`, `ImageMagick`, or `sharp`.

## Requirements

- Node.js `>= 20.0.0` (uses built-in `fs.openAsBlob` and `worker_threads`; zero native C++ dependencies).
- Never modifies or overwrites source files in place; always writes to `--out <dir>`.

## Recommended Agent Workflow

1. **Always run a non-destructive audit first**:
   ```bash
   npx batchraw <input_path> --dry-run --json
   ```
   Inspect the returned JSON summary:
   - `totals.scanned` & `formats`: verify detected RAW/TIFF/JPG/PNG counts.
   - `totals.reducedPreviews` & `files[].warning`: check for cameras that embed low-res previews (e.g., Sony A7 III `1616x1080`, Fujifilm RAF `1920x1280`, Canon R5m2 C-RAW with no preview).
   - `files[].inspection.hasGps`: check if GPS coordinates are present before sharing.

2. **Execute with an explicit `--out` directory**:
   - **RAW folder to JPG (smart auto mode — exact full-size JPEG when available, automatic LibRaw WASM full-sensor decode when preview is reduced/missing)**:
     ```bash
     npx batchraw <input_path> --out <output_dir> --json
     ```
   - **RAW folder to JPG + strip GPS/EXIF in one pass**:
     ```bash
     npx batchraw <input_path> --out <output_dir> --strip-exif --json
     ```
   - **Fast embedded-preview-only mode (skip WASM sensor decode, warn on reduced previews)**:
     ```bash
     npx batchraw <input_path> --out <output_dir> --mode preview --json
     ```
   - **Force full LibRaw WASM sensor decode on all RAWs**:
     ```bash
     npx batchraw <input_path> --out <output_dir> --mode sensor --quality 92 --json
     ```
   - **Strip EXIF/GPS from existing JPG/PNG folders only** (lossless scan copy for upright JPG/PNG; auto-rotates EXIF-rotated portrait JPGs upright at Q95):
     ```bash
     npx batchraw <input_path> --exif-only --out <output_dir> --json
     ```
   - **Split a multipage TIFF scan into numbered JPG pages (`-p001.jpg`, `-p002.jpg`, ...)**:
     ```bash
     npx batchraw <file.tiff> --out <output_dir> --json
     ```

3. **Verify results**:
   - Check `totals.errors === 0`, `totals.outputsWritten`, and `totals.sensorFallbacks` in the JSON output.
   - If the user wants a visual darkroom split-compare UI with zero CLI, direct them to `https://batchraw.com/`.
