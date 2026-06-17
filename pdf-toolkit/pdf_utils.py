"""
Core PDF operations, kept separate from the Flask routes so they're easy
to test or reuse on their own.

  merge_pdfs        - combine N PdfReadable streams into one PDF
  split_all_pages    - explode a PDF into one file per page, zipped
  split_by_ranges     - cut a PDF into the page ranges the user typed
  compress_pdf       - shrink a PDF by recompressing its embedded images

Everything is built on pypdf + Pillow. Real file-size savings on a PDF
almost always come from its embedded images rather than text/vector
content, so compression walks every image on every page, downsamples
and re-encodes it as JPEG via Pillow, and uses pypdf's built-in
`ImageFile.replace()` to swap the recompressed bytes back into the
document in place.
"""

import io
import re
import zipfile

from PIL import Image
from pypdf import PdfReader, PdfWriter
from pypdf.errors import PdfReadError


class PDFToolkitError(Exception):
    """Raised for predictable, user-facing problems (bad input, bad ranges, etc.)."""


# --------------------------------------------------------------------------
# Merge
# --------------------------------------------------------------------------

def merge_pdfs(streams):
    """Merge a list of BytesIO PDF streams, in order, into a single PDF."""
    writer = PdfWriter()
    for stream in streams:
        try:
            writer.append(stream)
        except PdfReadError as exc:
            raise PDFToolkitError(f"One of the files is not a readable PDF: {exc}") from exc

    out = io.BytesIO()
    writer.write(out)
    out.seek(0)
    return out


# --------------------------------------------------------------------------
# Split
# --------------------------------------------------------------------------

def split_all_pages(stream):
    """Split every page of a PDF into its own file, returned as a zip."""
    try:
        reader = PdfReader(stream)
    except PdfReadError as exc:
        raise PDFToolkitError(f"Could not read PDF: {exc}") from exc

    page_count = len(reader.pages)
    if page_count == 0:
        raise PDFToolkitError("This PDF has no pages.")

    digits = len(str(page_count))
    zip_buf = io.BytesIO()
    with zipfile.ZipFile(zip_buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for i, page in enumerate(reader.pages):
            writer = PdfWriter()
            writer.add_page(page)
            page_buf = io.BytesIO()
            writer.write(page_buf)
            name = f"page_{str(i + 1).zfill(digits)}.pdf"
            zf.writestr(name, page_buf.getvalue())

    zip_buf.seek(0)
    return zip_buf, page_count


def _parse_ranges(ranges_str, total_pages):
    """
    Parse a string like "1-3, 5, 7-9" into a list of (start, end) tuples,
    1-indexed and inclusive, clamped to the document's page count.
    """
    ranges = []
    for part in ranges_str.split(","):
        part = part.strip()
        if not part:
            continue

        match = re.fullmatch(r"(\d+)\s*-\s*(\d+)", part)
        if match:
            start, end = int(match.group(1)), int(match.group(2))
        elif re.fullmatch(r"\d+", part):
            start = end = int(part)
        else:
            raise PDFToolkitError(f'"{part}" is not a valid page or range.')

        if start > end:
            start, end = end, start
        start = max(1, start)
        end = min(total_pages, end)

        if start > total_pages:
            raise PDFToolkitError(f"Page {part} is beyond the document's {total_pages} pages.")

        ranges.append((start, end))

    if not ranges:
        raise PDFToolkitError("Enter at least one valid page or range, e.g. 1-3, 5, 7-9.")

    return ranges


def split_by_ranges(stream, ranges_str):
    """
    Split a PDF according to comma-separated page ranges.
    A single range returns a single PDF; multiple ranges return a zip
    containing one PDF per range.
    """
    try:
        reader = PdfReader(stream)
    except PdfReadError as exc:
        raise PDFToolkitError(f"Could not read PDF: {exc}") from exc

    total_pages = len(reader.pages)
    if total_pages == 0:
        raise PDFToolkitError("This PDF has no pages.")

    ranges = _parse_ranges(ranges_str, total_pages)

    if len(ranges) == 1:
        start, end = ranges[0]
        writer = PdfWriter()
        for p in range(start - 1, end):
            writer.add_page(reader.pages[p])
        buf = io.BytesIO()
        writer.write(buf)
        buf.seek(0)
        return buf, "pdf"

    zip_buf = io.BytesIO()
    with zipfile.ZipFile(zip_buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for idx, (start, end) in enumerate(ranges):
            writer = PdfWriter()
            for p in range(start - 1, end):
                writer.add_page(reader.pages[p])
            buf = io.BytesIO()
            writer.write(buf)
            label = f"{start}-{end}" if start != end else f"{start}"
            zf.writestr(f"split_{idx + 1}_pages_{label}.pdf", buf.getvalue())

    zip_buf.seek(0)
    return zip_buf, "zip"


# --------------------------------------------------------------------------
# Compress
# --------------------------------------------------------------------------

# scale = how much to shrink each embedded image's dimensions
# quality = JPEG quality used when re-saving each image
_COMPRESSION_PRESETS = {
    "low": {"scale": 0.85, "quality": 75},     # smallest file size change, best fidelity
    "medium": {"scale": 0.65, "quality": 55},   # balanced default
    "high": {"scale": 0.45, "quality": 35},    # most aggressive shrink
}


def compress_pdf(file_bytes, level="medium"):
    """
    Recompress every embedded image in a PDF at a lower resolution/quality,
    then re-save the document. Vector content and text are left untouched,
    so text stays sharp and selectable; the size savings come almost
    entirely from images.
    """
    cfg = _COMPRESSION_PRESETS.get(level, _COMPRESSION_PRESETS["medium"])

    try:
        reader = PdfReader(io.BytesIO(file_bytes))
    except PdfReadError as exc:
        raise PDFToolkitError(f"Could not read PDF: {exc}") from exc

    if reader.is_encrypted:
        raise PDFToolkitError("This PDF is password protected. Remove the password and try again.")

    writer = PdfWriter()
    writer.append(reader)

    for page in writer.pages:
        try:
            images = list(page.images)
        except Exception:
            continue

        for img in images:
            try:
                pil_img = img.image
                if pil_img.mode in ("RGBA", "P", "LA"):
                    pil_img = pil_img.convert("RGB")

                new_w = max(1, int(pil_img.width * cfg["scale"]))
                new_h = max(1, int(pil_img.height * cfg["scale"]))
                if new_w < pil_img.width or new_h < pil_img.height:
                    pil_img = pil_img.resize((new_w, new_h), Image.LANCZOS)

                img.replace(pil_img, quality=cfg["quality"])
            except Exception:
                # If a particular image can't be re-encoded (e.g. it's a
                # mask, or in an unusual color space), leave it as-is
                # rather than failing the whole document.
                continue

    out = io.BytesIO()
    writer.write(out)
    out.seek(0)
    return out
