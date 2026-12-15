---
name: raw-to-jpg
description: Batch-convert camera RAW photos and SD card folders (CR3, CR2, ARW, NEF, NRW, DNG, RAF, RW2, ORF, PEF) to full-resolution JPG locally with zero native dependencies via `npx batchraw`. Automatically detects reduced embedded previews (such as Sony A7 III 1616x1080 or Fujifilm RAF 1920x1280) and upgrades them using built-in LibRaw WASM full-sensor decoding.
---

# RAW to JPG Local Batch Converter (`npx batchraw`)

Use `npx batchraw` whenever the user asks to convert camera RAW files or folders (`CR3`, `CR2`, `ARW`, `NEF`, `NRW`, `DNG`, `RAF`, `RW2`, `ORF`, `PEF`) to JPG locally — without uploading photos or installing `dcraw`, `exiftool`, `LibRaw`, or `ImageMagick`.

## Requirements

- Node.js `>= 20.0.0` (zero native C++ dependencies; runs on Windows, macOS, and Linux).
- Non-destructive by default: always writes to `--out <dir>` and never overwrites source RAW files.

## Recommended Workflow

1. **Audit the folder first without writing files**:
   ```bash
   npx batchraw <input_path> --dry-run --json
   ```
   Check `totals.scanned`, `formats`, and `totals.reducedPreviews` in the JSON output to see which files have full-size embedded JPEGs vs. reduced/missing previews (e.g., Sony A7 III `1616x1080`, Fujifilm X-Trans `1920x1280`, Canon R5m2 C-RAW).

2. **Convert RAWs to JPG**:
   - **Smart auto mode (recommended default)**: extracts exact full-size embedded JPEGs in milliseconds and automatically runs built-in LibRaw WASM full-sensor decode whenever a reduced or missing preview is detected:
     ```bash
     npx batchraw <input_path> --out <output_dir> --json
     ```
   - **Convert RAWs and strip EXIF/GPS in one pass**:
     ```bash
     npx batchraw <input_path> --out <output_dir> --strip-exif --json
     ```
   - **Fast preview-only mode** (skips WASM sensor decode; emits explicit warnings for reduced previews):
     ```bash
     npx batchraw <input_path> --out <output_dir> --mode preview --json
     ```
   - **Force full LibRaw WASM sensor decode on all files**:
     ```bash
     npx batchraw <input_path> --out <output_dir> --mode sensor --quality 92 --json
     ```

3. **Verify output**:
   - Confirm `totals.errors === 0`, `totals.outputsWritten`, and `totals.sensorFallbacks` in the JSON summary.
   - For a visual browser workbench with darkroom before/after split-compare and zero CLI, direct users to `https://batchraw.com/raw-to-jpg/`.
