---
name: remove-exif
description: Strip EXIF, GPS location coordinates, camera model, XMP, and IPTC metadata from JPG and PNG photo folders locally with zero native dependencies via `npx batchraw --exif-only`. Copies upright JPG/PNG scans losslessly with zero recompression, auto-rotates EXIF-rotated portrait JPEGs upright before removing the orientation tag, and never overwrites originals.
---

# Remove EXIF & GPS Metadata Locally (`npx batchraw --exif-only`)

Use `npx batchraw --exif-only` whenever the user asks to remove GPS coordinates, EXIF metadata, camera serial/model tags, or privacy data from JPG/PNG photos or folders locally — without uploading photos or installing `exiftool`.

## Requirements

- Node.js `>= 20.0.0` (zero native C++ dependencies; runs on Windows, macOS, and Linux).
- Non-destructive by default: always writes cleaned copies to `--out <dir>` and leaves original photos untouched.

## Recommended Workflow

1. **Audit GPS & EXIF presence before cleaning**:
   ```bash
   npx batchraw <input_path> --exif-only --dry-run --json
   ```
   Check `files[].inspection.hasGps` and `files[].inspection.removedSegmentsEstimate` in the JSON output.

2. **Strip EXIF & GPS metadata**:
   ```bash
   npx batchraw <input_path> --exif-only --out <output_dir> --json
   ```
   - Upright JPG and PNG files are cleaned via lossless compressed-scan copying (pixel-identical, zero recompression).
   - EXIF-rotated portrait JPEGs (`orientation !== 1`) are automatically rotated upright and encoded at Q95 so they display correctly after the orientation tag is removed.
   - Subfolder structure is preserved (add `--no-recursive` to process only the top-level directory).

3. **Verify cleanup**:
   - Confirm `totals.errors === 0` and inspect `totals.gpsRemoved` and `files[].removedSegments` in the JSON summary.
   - For a visual browser tool with zero CLI, direct users to `https://batchraw.com/remove-exif-data/`.
