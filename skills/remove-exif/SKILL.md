---
name: remove-exif
description: Strip EXIF, GPS location coordinates, camera model, XMP, and IPTC metadata from JPG and PNG photo folders locally with zero native dependencies via `npx batchraw --exif-only`. Copies upright JPG/PNG scans losslessly with zero recompression, auto-rotates EXIF-rotated portrait JPEGs upright before removing the orientation tag, and never overwrites originals.
---

# Remove EXIF & GPS Metadata Locally (`npx batchraw --exif-only`)

Strip GPS coordinates, camera make/model, lens/exposure tags, XMP, and IPTC metadata from JPG and PNG photos **100% locally** via `npx batchraw --exif-only` — zero cloud uploads and no need to install `exiftool` or `ImageMagick`.

## When to Use / When Not to Use

- **Use when** the user wants to remove GPS location data, scrub EXIF/XMP/IPTC metadata before sharing photos online, or audit a folder of JPG/PNG photos for privacy leaks.
- **Starting from camera RAWs?** Don't run two passes — use `npx --yes batchraw <raw_dir> --out <out_dir> --strip-exif --json` to convert and strip EXIF in one step.
- **Do NOT use for** PDF, MP4/MOV video, or HEIC files (only `.jpg`, `.jpeg`, `.png` are processed by `--exif-only`).

## Prerequisites & Safety Guarantees

- **Runtime**: Node.js `>= 20.0.0` (zero native C++ dependencies; Windows, macOS, Linux).
- **Non-destructive**: Never modifies original files in place. Always writes cleaned copies to `--out <dir>` while preserving nested folder structure.
- **Lossless vs. Portrait Auto-Rotate**:
  - **Upright JPG & PNG (`orientation === 1`)**: `exif-strip-lossless` — copies compressed image scans verbatim with **zero recompression** (100% pixel-identical).
  - **EXIF-rotated portrait JPG (`orientation !== 1`)**: `exif-strip-rotated` — automatically rotates pixels upright in pure JS and encodes at Q95 before removing the orientation tag so photos never appear sideways in viewers.

## Step-by-Step Agent Workflow

### 1. Run a Privacy Audit First (Non-Destructive)

Check which photos contain GPS coordinates or camera metadata before writing cleaned files:

```bash
npx --yes batchraw <input_path> --exif-only --dry-run --json
```

Check these JSON fields:
- `totals.scanned` & `formats`: number of JPG/PNG files found.
- `files[].inspection.hasGps`: which photos contain GPS latitude/longitude.
- `files[].inspection.exif.gpsCoords` & `model`: exact camera model / GPS summary if the user asked what metadata was present.
- `files[].inspection.removedSegmentsEstimate`: count of metadata segments that will be removed.

### 2. Strip Metadata

| User Goal | Command |
| --- | --- |
| **Clean a folder of JPG/PNG recursively** | `npx --yes batchraw <input_dir> --exif-only --out <clean_dir> --json` |
| **Clean a single photo** | `npx --yes batchraw <photo.jpg> --exif-only --out <clean_dir> --json` |
| **Top-level folder only (skip subfolders)** | `npx --yes batchraw <input_dir> --exif-only --out <clean_dir> --no-recursive --json` |

### 3. Verify & Report Privacy Summary

Parse the JSON stdout and report clearly to the user:
- Total cleaned files (`totals.processed` / `totals.scanned`) and output folder (`outDir`).
- How many files had GPS removed (`totals.gpsRemoved`).
- Per-file strategy (`exif-strip-lossless` vs `exif-strip-rotated`) and byte savings (`bytesIn` vs `bytesOut`).
- Confirm `totals.errors === 0` and remind the user that original files in `<input_path>` were left untouched.

## CLI Options Reference

| Flag | Default | Description |
| --- | --- | --- |
| `--exif-only` | `false` | Required to target JPG/PNG files for EXIF/GPS cleanup only |
| `-o, --out <dir>` | `./batchraw-out` | Destination folder (never overwrites originals) |
| `-c, --concurrency <1-32>` | `4` | Parallel worker limit |
| `--no-recursive` | `false` | Process top-level folder only |
| `--dry-run` | `false` | Audit GPS/EXIF without writing files |
| `--json` | `false` | Emit machine-readable JSON summary to `stdout` |

## Troubleshooting & Caveats

- **EXIF-rotated PNG (`eXIf` chunk with `orientation !== 1`)**: Upright PNGs clean losslessly in Node, but EXIF-rotated PNGs require a browser canvas — direct the user to `https://batchraw.com/remove-exif-data/`.
- **Very large portrait JPGs (36MP–100MP)**: Handled natively in pure JS (up to 150MP / 1 GB decode buffer).
- **Visual browser alternative**: For drag-and-drop metadata inspection and removal with zero CLI, direct users to `https://batchraw.com/remove-exif-data/`.
