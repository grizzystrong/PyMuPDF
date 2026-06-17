"""
PDF Toolkit - Flask backend
Provides three core PDF operations exposed over a small JSON/file API:
  POST /merge     -> merge multiple PDFs into one
  POST /split      -> split a PDF (all pages, or custom page ranges)
  POST /compress    -> shrink a PDF by recompressing its embedded images

All processing happens in memory (io.BytesIO) so nothing is written to
disk -- this keeps the app stateless, which matters on platforms like
Render where the filesystem is ephemeral / not shared across instances.
"""

import io
import os
import re
import zipfile

from flask import Flask, render_template, request, send_file, jsonify
from werkzeug.exceptions import RequestEntityTooLarge

from pdf_utils import (
    merge_pdfs,
    split_all_pages,
    split_by_ranges,
    compress_pdf,
    PDFToolkitError,
)

app = Flask(__name__)

# Hard cap on upload size (defends the server against runaway uploads).
app.config["MAX_CONTENT_LENGTH"] = 100 * 1024 * 1024  # 100 MB total per request

ALLOWED_EXTENSION = ".pdf"


def _is_pdf(filename: str) -> bool:
    return bool(filename) and filename.lower().endswith(ALLOWED_EXTENSION)


def _human_size(num_bytes: int) -> str:
    size = float(num_bytes)
    for unit in ("B", "KB", "MB", "GB"):
        if size < 1024 or unit == "GB":
            return f"{size:.1f} {unit}" if unit != "B" else f"{int(size)} {unit}"
        size /= 1024
    return f"{size:.1f} GB"


# --------------------------------------------------------------------------
# Pages
# --------------------------------------------------------------------------

@app.route("/")
def index():
    return render_template("index.html")


# --------------------------------------------------------------------------
# API: merge
# --------------------------------------------------------------------------

@app.route("/merge", methods=["POST"])
def merge_route():
    files = request.files.getlist("files")
    files = [f for f in files if f and f.filename]

    if len(files) < 2:
        return jsonify({"error": "Please upload at least two PDF files to merge."}), 400

    for f in files:
        if not _is_pdf(f.filename):
            return jsonify({"error": f'"{f.filename}" is not a PDF file.'}), 400

    try:
        streams = [io.BytesIO(f.read()) for f in files]
        result = merge_pdfs(streams)
    except PDFToolkitError as exc:
        return jsonify({"error": str(exc)}), 400
    except Exception:
        return jsonify({"error": "Could not merge these PDFs. Make sure each file is a valid, unencrypted PDF."}), 500

    return send_file(
        result,
        mimetype="application/pdf",
        as_attachment=True,
        download_name="merged.pdf",
    )


# --------------------------------------------------------------------------
# API: split
# --------------------------------------------------------------------------

@app.route("/split", methods=["POST"])
def split_route():
    file = request.files.get("file")
    if not file or not file.filename:
        return jsonify({"error": "Please upload a PDF file to split."}), 400
    if not _is_pdf(file.filename):
        return jsonify({"error": f'"{file.filename}" is not a PDF file.'}), 400

    mode = request.form.get("mode", "all")
    stream = io.BytesIO(file.read())

    try:
        if mode == "all":
            result, page_count = split_all_pages(stream)
            return send_file(
                result,
                mimetype="application/zip",
                as_attachment=True,
                download_name="split_pages.zip",
            )

        ranges_str = request.form.get("ranges", "").strip()
        if not ranges_str:
            return jsonify({"error": "Enter at least one page range, e.g. 1-3, 5, 7-9."}), 400

        result, kind = split_by_ranges(stream, ranges_str)
        if kind == "pdf":
            return send_file(
                result,
                mimetype="application/pdf",
                as_attachment=True,
                download_name="split.pdf",
            )
        return send_file(
            result,
            mimetype="application/zip",
            as_attachment=True,
            download_name="split_files.zip",
        )
    except PDFToolkitError as exc:
        return jsonify({"error": str(exc)}), 400
    except Exception:
        return jsonify({"error": "Could not split this PDF. Make sure it is a valid, unencrypted PDF."}), 500


# --------------------------------------------------------------------------
# API: compress
# --------------------------------------------------------------------------

@app.route("/compress", methods=["POST"])
def compress_route():
    file = request.files.get("file")
    if not file or not file.filename:
        return jsonify({"error": "Please upload a PDF file to compress."}), 400
    if not _is_pdf(file.filename):
        return jsonify({"error": f'"{file.filename}" is not a PDF file.'}), 400

    level = request.form.get("level", "medium")
    if level not in ("low", "medium", "high"):
        level = "medium"

    raw = file.read()
    original_size = len(raw)

    try:
        result = compress_pdf(raw, level)
    except PDFToolkitError as exc:
        return jsonify({"error": str(exc)}), 400
    except Exception:
        return jsonify({"error": "Could not compress this PDF. Make sure it is a valid, unencrypted PDF."}), 500

    compressed_size = result.getbuffer().nbytes

    response = send_file(
        result,
        mimetype="application/pdf",
        as_attachment=True,
        download_name="compressed.pdf",
    )
    # Expose before/after sizes so the frontend can show savings.
    response.headers["X-Original-Size"] = str(original_size)
    response.headers["X-Compressed-Size"] = str(compressed_size)
    response.headers["X-Original-Size-Human"] = _human_size(original_size)
    response.headers["X-Compressed-Size-Human"] = _human_size(compressed_size)
    response.headers["Access-Control-Expose-Headers"] = (
        "X-Original-Size, X-Compressed-Size, X-Original-Size-Human, X-Compressed-Size-Human"
    )
    return response


# --------------------------------------------------------------------------
# Error handlers
# --------------------------------------------------------------------------

@app.errorhandler(RequestEntityTooLarge)
def handle_large_file(_exc):
    return jsonify({"error": "Upload is too large. The total limit per request is 100 MB."}), 413


@app.errorhandler(404)
def handle_404(_exc):
    return jsonify({"error": "Not found."}), 404


@app.errorhandler(500)
def handle_500(_exc):
    return jsonify({"error": "Something went wrong on the server."}), 500


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5000))
    app.run(host="0.0.0.0", port=port, debug=True)
