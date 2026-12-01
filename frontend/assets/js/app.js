async function loadPlatformStatus() {
  const badgeDot = document.getElementById('api-status-dot');
  const badgeText = document.getElementById('api-status-text');
  const retentionBanner = document.getElementById('retention-banner');

  try {
    const [healthRes, metaRes] = await Promise.all([
      fetch('/api/v1/health', { credentials: 'same-origin' }),
      fetch('/api/v1/meta', { credentials: 'same-origin' })
    ]);

    if (!healthRes.ok || !metaRes.ok) {
      throw new Error(`HTTP ${healthRes.status}/${metaRes.status}`);
    }

    const health = await healthRes.json();
    const meta = await metaRes.json();

    if (health.status === 'ok') {
      badgeDot.className = 'h-2 w-2 rounded-full bg-emerald-400';
      badgeText.textContent = `API Online (${health.environment})`;
    }

    const { guestRetentionMinutes, registeredRetentionHours } = meta.storagePolicy;
    const { image, pdf, ocr, platformMax } = meta.uploadLimitsMb;
    retentionBanner.textContent =
      `Retention policy: Guest temporary files auto-delete in ${guestRetentionMinutes} min; ` +
      `registered temporary jobs up to ${registeredRetentionHours} hr. ` +
      `Upload caps — Image: ${image} MB, PDF: ${pdf} MB, OCR: ${ocr} MB (Platform max: ${platformMax} MB).`;

    for (const [key, state] of Object.entries(meta.modules || {})) {
      const el = document.querySelector(`[data-module-status="${key}"]`);
      if (el) {
        el.textContent = `Status: ${state}`;
      }
    }
  } catch {
    badgeDot.className = 'h-2 w-2 rounded-full bg-amber-400';
    badgeText.textContent = 'API Unreachable';
    retentionBanner.textContent =
      'Backend API is currently unavailable. Start the Docker Compose stack or backend server to inspect live limits.';
  }
}

loadPlatformStatus();
