---
name: exif-viewer
description: View and read EXIF metadata, GPS coordinates, camera model, shutter speed, aperture, ISO, focal length, capture date, orientation, and RAW sensor-vs-preview dimensions from JPG, PNG, TIFF, and camera RAW files (CR3, CR2, ARW, NEF, NRW, DNG, RAF, RW2, ORF, PEF) locally with zero native dependencies via `npx batchraw --dry-run --json`. No exiftool installation or cloud upload required.
---

# Local EXIF & GPS Metadata Viewer (`npx batchraw --dry-run --json`)

Read and audit EXIF metadata, GPS coordinates, camera exposure settings, and sensor/preview dimensions from single photos or entire folders **100% locally** via `npx batchraw` — zero cloud uploads, zero file writes, and no need to install `exiftool`.

## When to Use / When Not to Use

- **Use when** the user asks to view EXIF data, read camera settings (shutter speed, aperture, ISO, focal length, capture date, make/model), check whether photos contain GPS coordinates before sharing, audit a folder of photos/RAWs for privacy risks, inspect whether a camera RAW embeds a full-size or reduced JPEG preview, or dig into deep MakerNotes / XMP / IPTC metadata (via optional `exiftool` fallback).
- **Do NOT use for** editing/writing custom EXIF tags.

## Prerequisites & Safety Guarantees

- **Runtime**: Node.js `>= 20.0.0` (zero native C++ dependencies; Windows, macOS, Linux).
- **100% Read-Only**: `--dry-run` performs bounded header reads via `fs.openAsBlob` and writes zero files to disk.

## Step-by-Step Agent Workflow

### 1. Run the Right Read-Only Inspection Command

| Input Type | Command |
| --- | --- |
| **JPG / PNG photos or folders** | `npx --yes batchraw <input_path> --exif-only --dry-run --json` |
| **Camera RAWs (`CR3/CR2/ARW/NEF/NRW/DNG/RAF/RW2/ORF/PEF`) or TIFFs** | `npx --yes batchraw <input_path> --dry-run --json` |
| **Mixed folder (both RAWs and JPG/PNGs)** | Run **both** commands above so neither RAWs nor JPG/PNGs are skipped |
| **Top-level folder only (skip subfolders)** | Add `--no-recursive` to either command |

### 2. Parse Key JSON Fields

Each item in `files[]` includes `files[].inspection`:

| Field | Meaning |
| --- | --- |
| `format`, `bytes`, `width`, `height`, `orientation` | File format, size, pixel/sensor dimensions, EXIF orientation (`1`–`8`) |
| `inspection.exif.make`, `inspection.exif.model` | Camera manufacturer & body model |
| `inspection.exif.exposure`, `aperture`, `iso`, `focal` | Shutter speed (e.g. `1/250s`), f-stop (`f/2.8`), ISO, focal length (`50mm`) |
| `inspection.exif.date` | Original capture timestamp (`YYYY-MM-DD HH:MM`) |
| `inspection.hasGps`, `exif.gpsCoords`, `gpsLat`, `gpsLon`, `gpsAlt` | Whether GPS coordinates exist and their decimal/formatted values |
| `inspection.removedSegmentsEstimate` | Number of removable metadata segments (EXIF/XMP/IPTC/comments) in JPG/PNG |
| `inspection.previewStatus`, `previewWidth`, `previewHeight` | For RAWs: `full_preview` vs `reduced_preview` vs `missing_or_corrupt` |
| `inspection.pageCount` | For TIFFs: total number of pages in a multipage scan |

### 3. Present a Clean Human-Readable Report

Format the parsed JSON into a concise summary table for the user:
- For single photos: show Camera, Exposure (`shutter · aperture · ISO · focal`), Capture Date, Dimensions/Orientation, and **GPS Status** (highlight clearly if GPS coordinates are present).
- For folders: report total scanned files, format breakdown (`formats`), how many files contain GPS coordinates, and list any GPS-tagged files or reduced-preview RAWs.
- **Helpful next step**: If GPS or private metadata is found, offer to strip it cleanly without modifying originals via `npx --yes batchraw <input_path> --exif-only --out <clean_dir> --json` (or `--strip-exif` when converting RAWs).

### 4. Deep-Metadata Fallback (`exiftool`, Only When Needed)

`npx batchraw` covers the high-frequency photography & privacy fields in ~10 ms with zero system dependencies. **Only fall back to `exiftool`** when:
- The user explicitly asks for deep MakerNotes or extended tags not returned by `batchraw` (e.g., **shutter count / `ShutterCount`**, **lens model / lens serial**, **camera serial number**, **AF points**, **copyright / artist / XMP / IPTC captions & keywords**, **ICC profile**, or **non-photo formats** like `HEIC`, `AVIF`, `MP4`, `MOV`, `PDF`), OR
- `batchraw` returned no `inspection.exif` for the requested field.

Fallback procedure:
1. Check if `exiftool` is available locally:
   ```bash
   exiftool -ver
   ```
2. **If `exiftool` is installed**, query the target file in structured JSON and merge the requested fields into your report:
   ```bash
   exiftool -j -G1 -a -s <input_file>
   ```
   *(For a specific tag such as shutter count or lens model, filter with e.g. `exiftool -j -ShutterCount -ImageCount -LensModel -SerialNumber <input_file>`.)*
3. **If `exiftool` is NOT installed**, still present everything `batchraw` already extracted, and clearly state which deep field requires `exiftool` along with the one-line install command for the user's OS:
   - macOS: `brew install exiftool`
   - Windows: `winget install OliverBetz.ExifTool`
   - Ubuntu/Debian: `sudo apt install libimage-exiftool-perl`

## Visual Browser Alternative

If the user prefers a drag-and-drop visual EXIF inspector with zero CLI, direct them to `https://batchraw.com/view-exif/`.
