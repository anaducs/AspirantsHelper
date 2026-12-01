let activeCsrfToken = '';

function showFeedback(message, isError = false) {
  const el = document.getElementById('account-feedback');
  el.textContent = message;
  el.className = isError
    ? 'rounded-lg px-3 py-2 text-xs bg-red-50 text-red-700 border border-red-200'
    : 'rounded-lg px-3 py-2 text-xs bg-emerald-50 text-emerald-800 border border-emerald-200';
}

function renderSession(sessionData) {
  const pill = document.getElementById('session-pill');
  const summary = document.getElementById('account-summary');
  const guestForms = document.getElementById('guest-auth-forms');
  const userPanel = document.getElementById('user-profile-panel');

  if (sessionData.csrfToken) {
    activeCsrfToken = sessionData.csrfToken;
  }

  if (sessionData.actorType === 'user' && sessionData.user) {
    pill.textContent = `Account: ${sessionData.user.email}`;
    summary.textContent = 'Signed in with optional profile preferences. Uploaded documents remain temporary.';
    guestForms.classList.add('hidden');
    userPanel.classList.remove('hidden');

    document.getElementById('profile-email-display').textContent = sessionData.user.email;
    document.getElementById('prof-name').value = sessionData.user.fullName || '';
    document.getElementById('prof-dob').value = sessionData.user.dateOfBirth || '';
    document.getElementById('prof-lang').value = sessionData.user.preferredLanguage || 'en';
    document.getElementById('prof-exams').value = (sessionData.user.examPreferences || []).join(', ');
  } else {
    pill.textContent = 'Guest Session';
    summary.textContent =
      'You are using a temporary guest session. No sign-up is required to prepare exam documents.';
    guestForms.classList.remove('hidden');
    userPanel.classList.add('hidden');
  }
}

async function apiRequest(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body) {
    headers['Content-Type'] = 'application/json';
  }
  if (activeCsrfToken && options.method && options.method !== 'GET') {
    headers['X-CSRF-Token'] = activeCsrfToken;
  }

  const res = await fetch(url, {
    credentials: 'same-origin',
    ...options,
    headers
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.message || `Request failed (${res.status})`);
  }
  if (data.csrfToken) {
    activeCsrfToken = data.csrfToken;
  }
  return data;
}

async function initializeApp() {
  const badgeDot = document.getElementById('api-status-dot');
  const badgeText = document.getElementById('api-status-text');
  const retentionBanner = document.getElementById('retention-banner');

  try {
    const [health, meta] = await Promise.all([
      apiRequest('/api/v1/health'),
      apiRequest('/api/v1/meta')
    ]);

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

    let session = await apiRequest('/api/v1/auth/session');
    if (session.actorType === 'anonymous') {
      session = await apiRequest('/api/v1/auth/guest-session', { method: 'POST' });
    }
    renderSession(session);
  } catch {
    badgeDot.className = 'h-2 w-2 rounded-full bg-amber-400';
    badgeText.textContent = 'API Unreachable';
    retentionBanner.textContent =
      'Backend API is currently unavailable. Start the Docker Compose stack or backend server to inspect live limits.';
  }
}

document.getElementById('toggle-account-panel').addEventListener('click', () => {
  document.getElementById('account-panel').classList.toggle('hidden');
});

document.getElementById('register-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const fullName = document.getElementById('reg-name').value.trim();
    const data = await apiRequest('/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        email: document.getElementById('reg-email').value,
        password: document.getElementById('reg-password').value,
        ...(fullName ? { fullName } : {})
      })
    });
    renderSession(data);
    showFeedback('Account created and active guest session transitioned.');
  } catch (err) {
    showFeedback(err.message, true);
  }
});

document.getElementById('login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const data = await apiRequest('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        email: document.getElementById('login-email').value,
        password: document.getElementById('login-password').value
      })
    });
    renderSession(data);
    showFeedback('Signed in successfully.');
  } catch (err) {
    showFeedback(err.message, true);
  }
});

document.getElementById('profile-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const fullName = document.getElementById('prof-name').value.trim();
    const dob = document.getElementById('prof-dob').value;
    const examPreferences = document
      .getElementById('prof-exams')
      .value.split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const data = await apiRequest('/api/v1/profile', {
      method: 'PATCH',
      body: JSON.stringify({
        fullName: fullName || null,
        dateOfBirth: dob || null,
        preferredLanguage: document.getElementById('prof-lang').value,
        examPreferences
      })
    });
    renderSession({ actorType: 'user', user: data.profile });
    showFeedback('Profile preferences saved.');
  } catch (err) {
    showFeedback(err.message, true);
  }
});

document.getElementById('clear-profile-btn').addEventListener('click', async () => {
  try {
    const data = await apiRequest('/api/v1/profile', { method: 'DELETE' });
    renderSession({ actorType: 'user', user: data.profile });
    showFeedback('Optional profile fields cleared.');
  } catch (err) {
    showFeedback(err.message, true);
  }
});

document.getElementById('logout-btn').addEventListener('click', async () => {
  try {
    await apiRequest('/api/v1/auth/logout', { method: 'POST' });
    const guest = await apiRequest('/api/v1/auth/guest-session', { method: 'POST' });
    renderSession(guest);
    showFeedback('Signed out. Returned to temporary guest session.');
  } catch (err) {
    showFeedback(err.message, true);
  }
});

document.getElementById('delete-account-btn').addEventListener('click', async () => {
  if (!window.confirm('Permanently delete your account and profile preferences?')) {
    return;
  }
  try {
    await apiRequest('/api/v1/auth/account', { method: 'DELETE' });
    const guest = await apiRequest('/api/v1/auth/guest-session', { method: 'POST' });
    renderSession(guest);
    showFeedback('Account permanently deleted.');
  } catch (err) {
    showFeedback(err.message, true);
  }
});

initializeApp();
