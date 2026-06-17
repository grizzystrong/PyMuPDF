# PDF Toolkit

A small Flask web app for merging, splitting, and compressing PDF files,
with a drag-and-drop Bootstrap frontend. Everything runs server-side in
memory — no files are written to disk and nothing is stored between
requests.

## Features

- **Merge** — drop in any number of PDFs, drag to reorder, download one combined file.
- **Split** — explode a PDF into one file per page (zip), or cut it into custom page ranges like `1-3, 5, 7-9`.
- **Compress** — shrink a PDF by recompressing its embedded images at Low / Medium / High strength; text and vector content are left untouched.
- Drag-and-drop or click-to-browse uploads, with PDF-type validation.
- Automatic download of the result, with before/after size reporting for compression.

## Tech stack

- **Backend:** Flask, [pypdf](https://pypdf.readthedocs.io/) (merge/split/compress) + Pillow (image recompression)
- **Frontend:** Bootstrap 5, Bootstrap Icons, vanilla JS, [SortableJS](https://sortablejs.github.io/Sortable/) for drag-reordering
- **Server:** Gunicorn (production), Flask dev server (local)

## Project structure

```
pdf-toolkit/
├── app.py             # Flask routes
├── pdf_utils.py        # merge / split / compress logic
├── requirements.txt
├── render.yaml         # Render deployment config (Infrastructure as Code)
├── Procfile           # fallback start command for other PaaS providers
├── .python-version
├── templates/
│   └── index.html
└── static/
    ├── css/style.css
    └── js/main.js
```

## Running locally

```bash
# 1. Create and activate a virtual environment
python -m venv venv
source venv/bin/activate      # Windows: venv\Scripts\activate

# 2. Install dependencies
pip install -r requirements.txt

# 3. Run the dev server
python app.py
```

Open `http://localhost:5000` in your browser.

To run it the way it runs in production:

```bash
gunicorn app:app --bind 0.0.0.0:5000
```

## Deploying to Render

This repo includes a `render.yaml`, so the simplest path is:

1. Push this project to a GitHub/GitLab repository.
2. In the Render dashboard, choose **New > Blueprint** and point it at the repo. Render will read `render.yaml` and configure the service automatically.
3. Click **Apply** — Render will install dependencies and start the app with Gunicorn.

To configure it manually instead (New > Web Service):

| Setting | Value |
|---|---|
| Environment | Python 3 |
| Build Command | `pip install -r requirements.txt` |
| Start Command | `gunicorn app:app --workers 2 --timeout 120 --bind 0.0.0.0:$PORT` |

No environment variables or a database are required.

## Notes & limits

- Upload size is capped at 100 MB per request (`MAX_CONTENT_LENGTH` in `app.py`) — adjust if you need to handle larger files.
- Password-protected PDFs aren't supported; remove the password before uploading.
- Compression gains depend on content: image-heavy/scanned PDFs shrink a lot, text-only PDFs may barely change.
- The free Render plan spins down when idle, so the first request after a period of inactivity can take a few seconds while it wakes up.
