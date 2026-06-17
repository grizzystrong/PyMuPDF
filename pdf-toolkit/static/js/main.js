/* ==========================================================================
   PDF Toolkit — frontend logic
   No build step, no framework: plain DOM + fetch.
   ========================================================================== */

(() => {
  "use strict";

  // ------------------------------------------------------------------------
  // Small shared helpers
  // ------------------------------------------------------------------------

  function formatBytes(bytes) {
    if (bytes === 0) return "0 B";
    const units = ["B", "KB", "MB", "GB"];
    let i = 0;
    let size = bytes;
    while (size >= 1024 && i < units.length - 1) {
      size /= 1024;
      i += 1;
    }
    return `${i === 0 ? size : size.toFixed(1)} ${units[i]}`;
  }

  function escapeHtml(str) {
    const div = document.createElement("div");
    div.textContent = str;
    return div.innerHTML;
  }

  function isPdfFile(file) {
    return file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function filenameFromResponse(res, fallback) {
    const header = res.headers.get("Content-Disposition") || "";
    const match = /filename="?([^";]+)"?/i.exec(header);
    return match ? match[1] : fallback;
  }

  async function safeJson(res) {
    try {
      return await res.json();
    } catch (_e) {
      return {};
    }
  }

  function showAlert(panel, type, message) {
    const slot = document.getElementById(`${panel}-alert`);
    if (!slot) return;
    const icon =
      type === "success" ? "bi-check-circle-fill" :
      type === "warning" ? "bi-exclamation-triangle-fill" :
      "bi-x-circle-fill";
    slot.innerHTML = `
      <div class="alert alert-${type} d-flex align-items-start gap-2 mb-0" role="alert">
        <i class="bi ${icon} mt-1"></i>
        <div>${escapeHtml(message)}</div>
      </div>`;
  }

  function clearAlert(panel) {
    const slot = document.getElementById(`${panel}-alert`);
    if (slot) slot.innerHTML = "";
  }

  function setLoading(panel, isLoading, idleDisabled) {
    const btn = document.getElementById(`${panel}-submit`);
    if (!btn) return;
    if (isLoading) {
      btn.dataset.originalHtml = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = `<span class="spinner-border spinner-border-sm" role="status" aria-hidden="true"></span> Processing…`;
    } else {
      btn.innerHTML = btn.dataset.originalHtml || btn.innerHTML;
      btn.disabled = idleDisabled;
    }
  }

  // ------------------------------------------------------------------------
  // Tool switcher
  // ------------------------------------------------------------------------

  function initToolSwitch() {
    const buttons = document.querySelectorAll(".tool-switch button");
    buttons.forEach((btn) => {
      btn.addEventListener("click", () => {
        buttons.forEach((b) => {
          b.classList.remove("active");
          b.setAttribute("aria-selected", "false");
        });
        btn.classList.add("active");
        btn.setAttribute("aria-selected", "true");

        const target = btn.dataset.target;
        document.querySelectorAll(".tool-panel").forEach((panel) => {
          panel.classList.toggle("d-none", panel.id !== target);
        });
      });
    });
  }

  // ------------------------------------------------------------------------
  // Generic dropzone wiring
  // ------------------------------------------------------------------------

  function initDropzone(zoneId, inputId, onFiles) {
    const zone = document.getElementById(zoneId);
    const input = document.getElementById(inputId);
    if (!zone || !input) return;

    zone.addEventListener("click", () => input.click());
    zone.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        input.click();
      }
    });

    ["dragenter", "dragover"].forEach((evt) =>
      zone.addEventListener(evt, (e) => {
        e.preventDefault();
        e.stopPropagation();
        zone.classList.add("dragover");
      })
    );
    ["dragleave", "drop"].forEach((evt) =>
      zone.addEventListener(evt, (e) => {
        e.preventDefault();
        e.stopPropagation();
        zone.classList.remove("dragover");
      })
    );
    zone.addEventListener("drop", (e) => {
      const files = Array.from(e.dataTransfer.files || []);
      onFiles(files);
    });

    input.addEventListener("change", (e) => {
      const files = Array.from(e.target.files || []);
      onFiles(files);
      input.value = ""; // allow re-selecting the same file later
    });
  }

  function splitValidPdfs(files, panel) {
    const valid = [];
    const rejected = [];
    files.forEach((f) => (isPdfFile(f) ? valid.push(f) : rejected.push(f.name)));
    if (rejected.length) {
      showAlert(
        panel,
        "warning",
        `Skipped non-PDF file${rejected.length > 1 ? "s" : ""}: ${rejected.join(", ")}`
      );
    }
    return valid;
  }

  // ------------------------------------------------------------------------
  // MERGE
  // ------------------------------------------------------------------------

  function initMerge() {
    let files = []; // [{ id, file }]
    let counter = 0;

    const list = document.getElementById("merge-list");
    const empty = document.getElementById("merge-empty");
    const countEl = document.getElementById("merge-count");
    const submitBtn = document.getElementById("merge-submit");

    function render() {
      list.innerHTML = "";
      empty.classList.toggle("d-none", files.length > 0);

      files.forEach((item, idx) => {
        const li = document.createElement("li");
        li.className = "list-group-item d-flex align-items-center gap-2";
        li.dataset.id = item.id;
        li.innerHTML = `
          <span class="drag-handle" title="Drag to reorder"><i class="bi bi-grip-vertical"></i></span>
          <span class="merge-order">${idx + 1}</span>
          <span class="merge-name flex-grow-1 text-truncate">${escapeHtml(item.file.name)}</span>
          <span class="merge-size">${formatBytes(item.file.size)}</span>
          <button type="button" class="btn btn-sm btn-link text-danger p-0 remove-btn" aria-label="Remove ${escapeHtml(item.file.name)}">
            <i class="bi bi-x-lg"></i>
          </button>`;
        li.querySelector(".remove-btn").addEventListener("click", () => {
          files = files.filter((f) => f.id !== item.id);
          render();
        });
        list.appendChild(li);
      });

      countEl.textContent = files.length;
      submitBtn.disabled = files.length < 2;
    }

    initDropzone("merge-dropzone", "merge-input", (incoming) => {
      const valid = splitValidPdfs(incoming, "merge");
      valid.forEach((file) => files.push({ id: `m${counter++}`, file }));
      if (valid.length) clearAlert("merge");
      render();
    });

    if (window.Sortable) {
      Sortable.create(list, {
        handle: ".drag-handle",
        animation: 150,
        onEnd: () => {
          const order = Array.from(list.children).map((li) => li.dataset.id);
          files = order.map((id) => files.find((f) => f.id === id));
          render();
        },
      });
    }

    document.getElementById("merge-clear").addEventListener("click", () => {
      files = [];
      clearAlert("merge");
      render();
    });

    document.getElementById("merge-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (files.length < 2) return;

      clearAlert("merge");
      setLoading("merge", true);

      const formData = new FormData();
      files.forEach((item) => formData.append("files", item.file, item.file.name));

      try {
        const res = await fetch("/merge", { method: "POST", body: formData });
        if (!res.ok) {
          const err = await safeJson(res);
          throw new Error(err.error || "Could not merge these files.");
        }
        const filename = filenameFromResponse(res, "merged.pdf");
        const blob = await res.blob();
        downloadBlob(blob, filename);
        showAlert("merge", "success", `Merged ${files.length} files into one PDF. Your download should start automatically.`);
      } catch (err) {
        showAlert("merge", "danger", err.message);
      } finally {
        setLoading("merge", false, files.length < 2);
      }
    });

    render();
  }

  // ------------------------------------------------------------------------
  // SPLIT
  // ------------------------------------------------------------------------

  function initSplit() {
    let file = null;

    const infoBox = document.getElementById("split-file-info");
    const submitBtn = document.getElementById("split-submit");
    const rangesWrap = document.getElementById("split-ranges-wrap");
    const rangesInput = document.getElementById("split-ranges");

    function render() {
      if (!file) {
        infoBox.classList.add("d-none");
        submitBtn.disabled = true;
        return;
      }
      infoBox.classList.remove("d-none");
      infoBox.querySelector(".file-name").textContent = file.name;
      infoBox.querySelector(".file-size").textContent = formatBytes(file.size);
      submitBtn.disabled = false;
    }

    initDropzone("split-dropzone", "split-input", (incoming) => {
      const valid = splitValidPdfs(incoming, "split");
      if (valid.length) {
        file = valid[valid.length - 1];
        clearAlert("split");
        render();
      }
    });

    document.getElementById("split-remove").addEventListener("click", () => {
      file = null;
      render();
    });

    document.querySelectorAll('input[name="split-mode"]').forEach((radio) => {
      radio.addEventListener("change", () => {
        const isRange = document.querySelector('input[name="split-mode"]:checked').value === "range";
        rangesWrap.classList.toggle("d-none", !isRange);
      });
    });

    document.getElementById("split-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!file) return;

      const mode = document.querySelector('input[name="split-mode"]:checked').value;
      if (mode === "range" && !rangesInput.value.trim()) {
        showAlert("split", "danger", "Enter at least one page range, e.g. 1-3, 5, 7-9.");
        return;
      }

      clearAlert("split");
      setLoading("split", true);

      const formData = new FormData();
      formData.append("file", file);
      formData.append("mode", mode);
      if (mode === "range") formData.append("ranges", rangesInput.value.trim());

      try {
        const res = await fetch("/split", { method: "POST", body: formData });
        if (!res.ok) {
          const err = await safeJson(res);
          throw new Error(err.error || "Could not split this file.");
        }
        const fallback = mode === "all" ? "split_pages.zip" : "split.pdf";
        const filename = filenameFromResponse(res, fallback);
        const blob = await res.blob();
        downloadBlob(blob, filename);
        showAlert("split", "success", "Your file was split successfully. The download should start automatically.");
      } catch (err) {
        showAlert("split", "danger", err.message);
      } finally {
        setLoading("split", false, !file);
      }
    });

    render();
  }

  // ------------------------------------------------------------------------
  // COMPRESS
  // ------------------------------------------------------------------------

  function initCompress() {
    let file = null;

    const infoBox = document.getElementById("compress-file-info");
    const submitBtn = document.getElementById("compress-submit");

    function render() {
      if (!file) {
        infoBox.classList.add("d-none");
        submitBtn.disabled = true;
        return;
      }
      infoBox.classList.remove("d-none");
      infoBox.querySelector(".file-name").textContent = file.name;
      infoBox.querySelector(".file-size").textContent = formatBytes(file.size);
      submitBtn.disabled = false;
    }

    initDropzone("compress-dropzone", "compress-input", (incoming) => {
      const valid = splitValidPdfs(incoming, "compress");
      if (valid.length) {
        file = valid[valid.length - 1];
        clearAlert("compress");
        render();
      }
    });

    document.getElementById("compress-remove").addEventListener("click", () => {
      file = null;
      render();
    });

    document.getElementById("compress-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!file) return;

      const level = document.querySelector('input[name="compress-level"]:checked').value;

      clearAlert("compress");
      setLoading("compress", true);

      const formData = new FormData();
      formData.append("file", file);
      formData.append("level", level);

      try {
        const res = await fetch("/compress", { method: "POST", body: formData });
        if (!res.ok) {
          const err = await safeJson(res);
          throw new Error(err.error || "Could not compress this file.");
        }

        const originalHuman = res.headers.get("X-Original-Size-Human");
        const compressedHuman = res.headers.get("X-Compressed-Size-Human");
        const originalBytes = parseInt(res.headers.get("X-Original-Size") || "0", 10);
        const compressedBytes = parseInt(res.headers.get("X-Compressed-Size") || "0", 10);

        const filename = filenameFromResponse(res, "compressed.pdf");
        const blob = await res.blob();
        downloadBlob(blob, filename);

        let message = "Your compressed PDF is downloading.";
        if (originalBytes > 0 && compressedHuman && originalHuman) {
          const pct = Math.round((1 - compressedBytes / originalBytes) * 100);
          message =
            pct > 0
              ? `Compressed from ${originalHuman} to ${compressedHuman} — ${pct}% smaller. Download started.`
              : `Compressed PDF downloaded (${originalHuman} → ${compressedHuman}). This file was already well optimized.`;
        }
        showAlert("compress", "success", message);
      } catch (err) {
        showAlert("compress", "danger", err.message);
      } finally {
        setLoading("compress", false, !file);
      }
    });

    render();
  }

  // ------------------------------------------------------------------------
  // Boot
  // ------------------------------------------------------------------------

  document.addEventListener("DOMContentLoaded", () => {
    initToolSwitch();
    initMerge();
    initSplit();
    initCompress();
  });
})();
