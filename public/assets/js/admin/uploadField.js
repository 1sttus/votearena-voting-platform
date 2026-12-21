/**
 * Image picker used in admin forms: preview → client-side compression → upload to Storage on submit.
 * The callable then receives only the Storage path and validates the object server-side.
 */
import { html, raw } from '../ui/dom.js';
import { compressImage, extensionFor } from '../ui/format.js';
import { uploadFile } from '../core/upload.js';

export function uploadFieldHtml({ name, label, url, hint = 'JPG, PNG or WebP. Resized in your browser before upload.' }) {
  return html`<div class="mb-1"><span class="form-label d-block">${label}</span>
    <div class="va-upload" data-upload="${name}">
      <img alt="" data-preview src="${url || ''}" ${url ? '' : raw('hidden')}>
      <div class="flex-grow-1 min-w-0">
        <label class="btn btn-soft btn-sm mb-1"><i data-lucide="upload"></i>${url ? 'Replace image' : 'Choose image'}
          <input type="file" accept="image/jpeg,image/png,image/webp" class="visually-hidden" data-file aria-label="${label}"></label>
        <div class="small text-muted" data-hint>${hint}</div>
        <div class="progress mt-2" hidden role="progressbar" aria-label="Upload progress"><div class="progress-bar bg-success" style="width:0%"></div></div>
      </div>
    </div></div>`;
}

/** Wire every [data-upload] inside root. Returns { pending(name), upload(name, pathPrefix) }. */
export function bindUploadFields(root, { maxSize = 1600 } = {}) {
  const blobs = {};
  root.querySelectorAll('[data-upload]').forEach((box) => {
    const name = box.dataset.upload;
    const input = box.querySelector('[data-file]');
    const img = box.querySelector('[data-preview]');
    const hint = box.querySelector('[data-hint]');
    input.addEventListener('change', async () => {
      const file = input.files[0];
      if (!file) return;
      hint.classList.remove('text-danger');
      hint.textContent = 'Processing…';
      try {
        const blob = await compressImage(file, { maxSize });
        blobs[name] = blob;
        img.src = URL.createObjectURL(blob);
        img.hidden = false;
        hint.textContent = `Ready to upload (${Math.round(blob.size / 1024)} KB).`;
      } catch (err) {
        delete blobs[name];
        hint.textContent = err.message;
        hint.classList.add('text-danger');
      }
    });
  });
  return {
    pending: (name) => Boolean(blobs[name]),
    async upload(name, pathPrefix) {
      const blob = blobs[name];
      if (!blob) return undefined;
      const box = root.querySelector(`[data-upload="${name}"]`);
      const bar = box.querySelector('.progress');
      bar.hidden = false;
      const path = `${pathPrefix}${name}-${Date.now()}.${extensionFor(blob.type)}`;
      await uploadFile(path, blob, { onProgress: (p) => { bar.firstElementChild.style.width = `${Math.round(p * 100)}%`; } });
      delete blobs[name];
      return path;
    },
  };
}
