import { processImageInBrowser, validateMetadataClient } from './image-browser-engine.js';

let presets = [];
let activeCsrfToken = '';
let lastOutputBlob = null;
let lastOutputFilename = 'processed.jpg';
let loadedSourceImage = null;

function setFeedback(message, isError = false) {
  const el = document.getElementById('studio-feedback');
  el.textContent = message;
  el.className = isError
    ? 'rounded-lg px-3 py-2 text-xs bg-red-50 text-red-700 border border-red-200'
    : 'rounded-lg px-3 py-2 text-xs bg-emerald-50 text-emerald-800 border border-emerald-200';
}

function getSelectedPreset() {
  const id = document.getElementById('preset-select').value;
  return presets.find((p) => p.id === id) ?? null;
}

function buildOptionsFromForm() {
  const presetId = document.getElementById('preset-select').value || undefined;
  const width = document.getElementById('opt-width').value;
  const height = document.getElementById('opt-height').value;
  const maxKb = document.getElementById('opt-max-kb').value;
  const minKb = document.getElementById('opt-min-kb').value;
  const dpi = document.getElementById('opt-dpi').value;
  const quality = document.getElementById('opt-quality').value;
  const overlayName = document.getElementById('opt-name').value.trim();
  const overlayDate = document.getElementById('opt-date').value.trim();

  return {
    ...(presetId ? { presetId } : {}),
    ...(width ? { width: Number(width) } : {}),
    ...(height ? { height: Number(height) } : {}),
    fit: document.getElementById('opt-fit').value,
    format: document.getElementById('opt-format').value,
    dpi: dpi ? Number(dpi) : 200,
    quality: quality ? Number(quality) : 90,
    ...(minKb ? { minBytes: Math.round(Number(minKb) * 1024) } : {}),
    ...(maxKb ? { maxBytes: Math.round(Number(maxKb) * 1024) } : {}),
    rotateDeg: Number(document.getElementById('opt-rotate').value) || 0,
    brightness: Number(document.getElementById('opt-brightness').value) || 1,
    contrast: Number(document.getElementById('opt-contrast').value) || 1,
    cleanSignatureBackground: document.getElementById('opt-clean-sig').checked,
    ...(overlayName || overlayDate ? { overlay: { name: overlayName, dateText: overlayDate } } : {})
  };
}

function renderPreviewResult(blobUrl, metadata, validation, warnings = []) {
  const img = document.getElementById('preview-image');
  img.src = blobUrl;
  img.classList.remove('hidden');
  document.getElementById('preview-empty').classList.add('hidden');
  document.getElementById('download-btn').disabled = false;

  const kb = (metadata.sizeBytes / 1024).toFixed(1);
  document.getElementById('preview-meta').textContent =
    `${metadata.width} x ${metadata.height} px • ${metadata.format.toUpperCase()} • ${kb} KB • ${metadata.density ?? 'N/A'} DPI`;

  const list = document.getElementById('validation-list');
  list.innerHTML = '';
  if (validation?.checks) {
    for (const c of validation.checks) {
      const li = document.createElement('li');
      li.className = c.passed ? 'text-emerald-700' : 'text-red-700';
      li.textContent = `${c.passed ? 'PASS' : 'FAIL'} — ${c.message}`;
      list.appendChild(li);
    }
  }
  for (const w of warnings || []) {
    const li = document.createElement('li');
    li.className = 'text-amber-700';
    li.textContent = `NOTE — ${w}`;
    list.appendChild(li);
  }
}

async function loadImageElement(file) {
  const url = URL.createObjectURL(file);
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode image file.'));
    img.src = url;
  });
}

async function runSinglePreview(mode) {
  const fileInput = document.getElementById('single-file');
  const file = fileInput.files?.[0];
  if (!file) {
    setFeedback('Please choose an image file first.', true);
    return;
  }

  const options = buildOptionsFromForm();
  const ext = options.format === 'jpeg' ? 'jpg' : options.format;
  lastOutputFilename = `prepared-${options.presetId || 'image'}.${ext}`;

  try {
    if (mode === 'browser') {
      if (!loadedSourceImage) {
        loadedSourceImage = await loadImageElement(file);
      }
      const result = await processImageInBrowser(loadedSourceImage, options);
      lastOutputBlob = result.blob;
      const spec = getSelectedPreset() || {
        width: options.width,
        height: options.height,
        minBytes: options.minBytes,
        maxBytes: options.maxBytes,
        dpi: options.dpi
      };
      const validation = validateMetadataClient(result.metadata, spec);
      renderPreviewResult(URL.createObjectURL(result.blob), result.metadata, validation);
      setFeedback('Processed in browser (zero server upload).');
      return;
    }

    const formData = new FormData();
    formData.append('file', file);
    formData.append('options', JSON.stringify(options));
    formData.append('output', 'json');

    const headers = activeCsrfToken ? { 'X-CSRF-Token': activeCsrfToken } : {};
    const res = await fetch('/api/v1/image/process', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: formData
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.message || 'Server processing failed.');
    }

    const binaryStr = atob(data.imageBase64);
    const bytes = new Uint8Array(binaryStr.length);
    for (let i = 0; i < binaryStr.length; i += 1) {
      bytes[i] = binaryStr.charCodeAt(i);
    }
    lastOutputBlob = new Blob([bytes], { type: data.mimeType });
    renderPreviewResult(URL.createObjectURL(lastOutputBlob), data.metadata, data.validation, data.warnings);
    setFeedback('Processed with server Sharp engine (ephemeral, not stored).');
  } catch (err) {
    setFeedback(err.message, true);
  }
}

async function init() {
  try {
    const [sessionRes, presetsRes] = await Promise.all([
      fetch('/api/v1/auth/session', { credentials: 'same-origin' }),
      fetch('/api/v1/image/presets', { credentials: 'same-origin' })
    ]);

    const sessionData = await sessionRes.json();
    if (sessionData.actorType === 'anonymous') {
      const guestRes = await fetch('/api/v1/auth/guest-session', {
        method: 'POST',
        credentials: 'same-origin'
      });
      const guest = await guestRes.json();
      activeCsrfToken = guest.csrfToken || '';
    } else {
      activeCsrfToken = sessionData.csrfToken || '';
    }

    const presetData = await presetsRes.json();
    presets = presetData.presets || [];
    const select = document.getElementById('preset-select');
    for (const preset of presets) {
      const opt = document.createElement('option');
      opt.value = preset.id;
      opt.textContent = preset.label;
      select.appendChild(opt);
    }
  } catch {
    setFeedback('Could not load server presets; custom browser dimensions remain available.', true);
  }
}

document.getElementById('preset-select').addEventListener('change', () => {
  const preset = getSelectedPreset();
  const note = document.getElementById('preset-disclaimer');
  if (!preset) {
    note.textContent = 'Custom dimensions and file-size targets.';
    return;
  }
  note.textContent = preset.disclaimer;
  document.getElementById('opt-width').value = preset.width;
  document.getElementById('opt-height').value = preset.height;
  document.getElementById('opt-dpi').value = preset.dpi;
  document.getElementById('opt-min-kb').value = Math.round(preset.minBytes / 1024);
  document.getElementById('opt-max-kb').value = Math.round(preset.maxBytes / 1024);
  document.getElementById('opt-format').value = preset.allowedFormats[0] || 'jpeg';
});

document.getElementById('single-file').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  loadedSourceImage = file ? await loadImageElement(file).catch(() => null) : null;
});

document.getElementById('process-browser-btn').addEventListener('click', () => runSinglePreview('browser'));
document.getElementById('process-server-btn').addEventListener('click', () => runSinglePreview('server'));

document.getElementById('download-btn').addEventListener('click', () => {
  if (!lastOutputBlob) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(lastOutputBlob);
  a.download = lastOutputFilename;
  a.click();
});

document.getElementById('compose-btn').addEventListener('click', async () => {
  const photo = document.getElementById('compose-photo').files?.[0];
  const sig = document.getElementById('compose-signature').files?.[0];
  if (!photo || !sig) {
    setFeedback('Upload both a photo and a signature to compose.', true);
    return;
  }
  const fd = new FormData();
  fd.append('photo', photo);
  fd.append('signature', sig);
  fd.append('layout', document.getElementById('compose-layout').value);
  fd.append('output', 'json');
  const headers = activeCsrfToken ? { 'X-CSRF-Token': activeCsrfToken } : {};

  try {
    const res = await fetch('/api/v1/image/compose', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: fd
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || 'Composition failed.');
    const binaryStr = atob(data.imageBase64);
    const bytes = new Uint8Array(binaryStr.length);
    for (let i = 0; i < binaryStr.length; i += 1) bytes[i] = binaryStr.charCodeAt(i);
    lastOutputBlob = new Blob([bytes], { type: data.mimeType });
    lastOutputFilename = 'photo-signature-sheet.jpg';
    renderPreviewResult(URL.createObjectURL(lastOutputBlob), data.metadata, null, data.warnings);
    setFeedback('Photo + Signature sheet composed.');
  } catch (err) {
    setFeedback(err.message, true);
  }
});

document.getElementById('batch-zip-btn').addEventListener('click', async () => {
  const files = Array.from(document.getElementById('batch-files').files || []);
  if (files.length === 0) {
    setFeedback('Select one or more images for batch ZIP.', true);
    return;
  }
  const fd = new FormData();
  for (const f of files) {
    fd.append('files', f);
  }
  fd.append('options', JSON.stringify(buildOptionsFromForm()));
  const headers = activeCsrfToken ? { 'X-CSRF-Token': activeCsrfToken } : {};

  try {
    const res = await fetch('/api/v1/image/batch-zip', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: fd
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.message || 'Batch ZIP failed.');
    }
    const zipBlob = await res.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(zipBlob);
    a.download = 'aspirants-helper-images.zip';
    a.click();
    setFeedback(`Batch ZIP downloaded (${files.length} input file(s)).`);
  } catch (err) {
    setFeedback(err.message, true);
  }
});

init();

