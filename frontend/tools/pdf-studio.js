let activeCsrfToken = '';
let currentJobId = null;
let pollTimer = null;
let inspectedPages = [];

function showFeedback(message, isError = false) {
  const el = document.getElementById('pdf-feedback');
  el.textContent = message;
  el.className = isError
    ? 'rounded-lg px-3 py-2 text-xs bg-red-50 text-red-700 border border-red-200'
    : 'rounded-lg px-3 py-2 text-xs bg-emerald-50 text-emerald-800 border border-emerald-200';
}

function updateOperationControls() {
  const op = document.getElementById('pdf-operation').value;
  const filesInput = document.getElementById('pdf-files');
  filesInput.accept = op === 'images-to-pdf' ? 'image/jpeg,image/png,image/webp' : 'application/pdf';
  filesInput.multiple = ['merge', 'images-to-pdf', 'batch'].includes(op);

  const showControl = (name, visible) => {
    const el = document.querySelector(`[data-control="${name}"]`);
    if (el) el.classList.toggle('hidden', !visible);
  };

  showControl('pages', ['rotate', 'extract', 'delete-pages', 'page-numbers', 'watermark', 'pdf-to-images'].includes(op));
  showControl('order', op === 'reorder');
  showControl('split', op === 'split');
  showControl('compress', op === 'compress');
  showControl('rotate', op === 'rotate');
  showControl('watermark', op === 'watermark');
  showControl('page-numbers', op === 'page-numbers');
  showControl('images-to-pdf', op === 'images-to-pdf');
  showControl('pdf-to-images', op === 'pdf-to-images');
  showControl('batch', op === 'batch');
}

function renderPageOrderList() {
  const box = document.getElementById('page-inspector-box');
  const list = document.getElementById('page-order-list');
  if (inspectedPages.length === 0) {
    box.classList.add('hidden');
    return;
  }
  box.classList.remove('hidden');
  document.getElementById('inspect-summary').textContent = `Detected ${inspectedPages.length} page(s)`;
  document.getElementById('opt-order').value = inspectedPages.map((p) => p.pageNumber).join(',');

  list.innerHTML = '';
  inspectedPages.forEach((p, idx) => {
    const li = document.createElement('li');
    li.className = 'flex items-center justify-between rounded border border-slate-200 bg-white px-2.5 py-1';
    const label = document.createElement('span');
    label.textContent = `Page ${p.pageNumber} (${p.widthPt} x ${p.heightPt} pt, ${p.rotation}°)`;

    const actions = document.createElement('div');
    actions.className = 'flex gap-1';

    const upBtn = document.createElement('button');
    upBtn.type = 'button';
    upBtn.textContent = 'Up';
    upBtn.className = 'px-1.5 py-0.5 rounded border border-slate-300';
    upBtn.disabled = idx === 0;
    upBtn.addEventListener('click', () => {
      const copy = [...inspectedPages];
      [copy[idx - 1], copy[idx]] = [copy[idx], copy[idx - 1]];
      inspectedPages = copy;
      renderPageOrderList();
    });

    const downBtn = document.createElement('button');
    downBtn.type = 'button';
    downBtn.textContent = 'Down';
    downBtn.className = 'px-1.5 py-0.5 rounded border border-slate-300';
    downBtn.disabled = idx === inspectedPages.length - 1;
    downBtn.addEventListener('click', () => {
      const copy = [...inspectedPages];
      [copy[idx], copy[idx + 1]] = [copy[idx + 1], copy[idx]];
      inspectedPages = copy;
      renderPageOrderList();
    });

    actions.append(upBtn, downBtn);
    li.append(label, actions);
    list.appendChild(li);
  });
}

async function inspectSelectedPdfIfSingle(files) {
  const op = document.getElementById('pdf-operation').value;
  if (!files || files.length !== 1 || op === 'images-to-pdf') {
    inspectedPages = [];
    renderPageOrderList();
    return;
  }

  const fd = new FormData();
  fd.append('file', files[0]);
  const headers = activeCsrfToken ? { 'X-CSRF-Token': activeCsrfToken } : {};

  try {
    const res = await fetch('/api/v1/pdf/inspect', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: fd
    });
    if (!res.ok) {
      inspectedPages = [];
      renderPageOrderList();
      return;
    }
    const data = await res.json();
    inspectedPages = data.pages || [];
    renderPageOrderList();
  } catch {
    inspectedPages = [];
    renderPageOrderList();
  }
}

function buildParamsForOp(op) {
  const pages = document.getElementById('opt-pages').value.trim();
  switch (op) {
    case 'split':
      return {
        mode: document.getElementById('opt-split-mode').value,
        ranges: document.getElementById('opt-split-ranges').value.trim()
      };
    case 'compress':
      return { mode: document.getElementById('opt-compress-mode').value };
    case 'rotate':
      return { angle: Number(document.getElementById('opt-angle').value), ...(pages ? { pages } : {}) };
    case 'reorder':
      return { order: document.getElementById('opt-order').value.trim() };
    case 'extract':
    case 'delete-pages':
      return { pages };
    case 'page-numbers':
      return {
        position: document.getElementById('opt-num-pos').value,
        format: document.getElementById('opt-num-format').value,
        ...(pages ? { pages } : {})
      };
    case 'watermark':
      return {
        text: document.getElementById('opt-wm-text').value.trim(),
        opacity: Number(document.getElementById('opt-wm-opacity').value),
        fontSize: Number(document.getElementById('opt-wm-size').value),
        ...(pages ? { pages } : {})
      };
    case 'images-to-pdf':
      return {
        pageSize: document.getElementById('opt-page-size').value,
        orientation: document.getElementById('opt-orientation').value
      };
    case 'pdf-to-images':
      return {
        format: document.getElementById('opt-img-format').value,
        dpi: Number(document.getElementById('opt-img-dpi').value),
        ...(pages ? { pages } : {})
      };
    case 'batch':
      return {
        operation: document.getElementById('opt-batch-op').value,
        angle: Number(document.getElementById('opt-angle').value),
        text: document.getElementById('opt-wm-text').value.trim()
      };
    default:
      return {};
  }
}

function renderActiveJob(job) {
  document.getElementById('job-status-text').textContent = `${job.operation} — ${job.status}`;
  document.getElementById('job-progress-text').textContent = `${job.progress || 0}%`;
  document.getElementById('job-progress-bar').style.width = `${job.progress || 0}%`;

  const cancelBtn = document.getElementById('cancel-job-btn');
  cancelBtn.disabled = !['CREATED', 'UPLOADING', 'QUEUED', 'PROCESSING'].includes(job.status);

  const link = document.getElementById('download-output-link');
  const meta = document.getElementById('job-meta-text');

  if (job.status === 'COMPLETED' && job.downloadUrl) {
    const out = job.outputs?.[0];
    link.href = job.downloadUrl;
    link.textContent = out?.mimeType === 'application/zip' ? 'Download ZIP Archive' : 'Download PDF Output';
    link.classList.remove('hidden');
    meta.textContent = out
      ? `${out.filename} • ${(out.sizeBytes / 1024).toFixed(1)} KB${out.pageCount ? ` • ${out.pageCount} page(s)` : ''}`
      : '';
  } else if (job.status === 'FAILED') {
    link.classList.add('hidden');
    meta.textContent = `Error (${job.errorCode || 'FAILED'}): ${job.errorMessage || 'Processing failed.'}`;
  } else {
    link.classList.add('hidden');
    meta.textContent = `Expires at: ${new Date(job.expiresAt).toLocaleString()}`;
  }
}

async function refreshJobHistory() {
  try {
    const res = await fetch('/api/v1/jobs/history', { credentials: 'same-origin' });
    if (!res.ok) return;
    const data = await res.json();
    const list = document.getElementById('job-history-list');
    list.innerHTML = '';

    for (const job of data.jobs || []) {
      const li = document.createElement('li');
      li.className = 'rounded-lg border border-slate-200 p-2.5 flex items-center justify-between gap-2';
      const info = document.createElement('span');
      info.textContent = `${job.operation} (${job.status})`;
      li.appendChild(info);

      if (job.downloadUrl) {
        const a = document.createElement('a');
        a.href = job.downloadUrl;
        a.className = 'text-blue-700 font-semibold hover:underline';
        a.textContent = 'Download';
        li.appendChild(a);
      }
      list.appendChild(li);
    }
  } catch {
    // Ignore history refresh failure
  }
}

async function pollJob(jobId) {
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
  try {
    const res = await fetch(`/api/v1/jobs/${jobId}`, { credentials: 'same-origin' });
    if (!res.ok) return;
    const { job } = await res.json();
    renderActiveJob(job);

    if (['CREATED', 'UPLOADING', 'QUEUED', 'PROCESSING'].includes(job.status)) {
      pollTimer = setTimeout(() => pollJob(jobId), 800);
    } else {
      await refreshJobHistory();
    }
  } catch {
    // Retry quietly if transient
  }
}

async function init() {
  updateOperationControls();
  try {
    const [sessionRes, workerRes] = await Promise.all([
      fetch('/api/v1/auth/session', { credentials: 'same-origin' }),
      fetch('/api/v1/jobs/workers/health', { credentials: 'same-origin' })
    ]);

    const sessionData = await sessionRes.json();
    if (sessionData.actorType === 'anonymous') {
      const guestRes = await fetch('/api/v1/auth/guest-session', { method: 'POST', credentials: 'same-origin' });
      const guest = await guestRes.json();
      activeCsrfToken = guest.csrfToken || '';
    } else {
      activeCsrfToken = sessionData.csrfToken || '';
    }

    const workerData = await workerRes.json();
    const pill = document.getElementById('worker-status-pill');
    pill.textContent = workerData.queueAvailable
      ? `Queue Ready (${workerData.activeWorkers} worker)`
      : 'Queue Offline';

    await refreshJobHistory();
  } catch {
    document.getElementById('worker-status-pill').textContent = 'API Unreachable';
  }
}

document.getElementById('pdf-operation').addEventListener('change', () => {
  updateOperationControls();
  inspectSelectedPdfIfSingle(document.getElementById('pdf-files').files);
});

document.getElementById('pdf-files').addEventListener('change', (e) => {
  const files = Array.from(e.target.files || []);
  document.getElementById('selected-files-summary').textContent =
    files.length > 0 ? `${files.length} file(s): ${files.map((f) => f.name).join(', ')}` : 'No files selected.';
  inspectSelectedPdfIfSingle(files);
});

const dropZone = document.getElementById('pdf-drop-zone');
dropZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropZone.classList.add('border-blue-600');
});
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('border-blue-600'));
dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropZone.classList.remove('border-blue-600');
  if (e.dataTransfer?.files?.length) {
    const input = document.getElementById('pdf-files');
    Object.defineProperty(input, 'files', { value: e.dataTransfer.files, configurable: true });
    input.dispatchEvent(new Event('change'));
  }
});

document.getElementById('submit-pdf-job-btn').addEventListener('click', async () => {
  const files = Array.from(document.getElementById('pdf-files').files || []);
  if (files.length === 0) {
    showFeedback('Select at least one file first.', true);
    return;
  }

  const op = document.getElementById('pdf-operation').value;
  const fd = new FormData();
  for (const f of files) {
    fd.append('files', f);
  }
  fd.append('params', JSON.stringify(buildParamsForOp(op)));

  const headers = activeCsrfToken ? { 'X-CSRF-Token': activeCsrfToken } : {};

  try {
    const res = await fetch(`/api/v1/pdf/${op}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: fd
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.message || 'Failed to submit PDF job.');
    }
    currentJobId = data.job.id;
    renderActiveJob(data.job);
    showFeedback(`PDF job submitted (${data.job.status}).`);
    await pollJob(currentJobId);
  } catch (err) {
    showFeedback(err.message, true);
  }
});

document.getElementById('cancel-job-btn').addEventListener('click', async () => {
  if (!currentJobId) return;
  const headers = activeCsrfToken ? { 'X-CSRF-Token': activeCsrfToken } : {};
  try {
    const res = await fetch(`/api/v1/jobs/${currentJobId}/cancel`, {
      method: 'POST',
      credentials: 'same-origin',
      headers
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || 'Could not cancel job.');
    renderActiveJob(data.job);
    showFeedback('Job cancelled.');
    await refreshJobHistory();
  } catch (err) {
    showFeedback(err.message, true);
  }
});

document.getElementById('refresh-history-btn').addEventListener('click', refreshJobHistory);

init();

