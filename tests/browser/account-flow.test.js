import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { CookieJar } from 'tough-cookie';
import { openFrontendPage, startBrowserTestServer } from './browser-harness.js';

describe('M2 Browser-Level Flows: Guest, Registration, Profile, Login, Logout & Deletion', () => {
  let server;
  let page;

  afterEach(async () => {
    if (page) {
      page.close();
      page = null;
    }
    if (server) {
      await server.close();
      server = null;
    }
  });

  it('completes full browser lifecycle: guest init -> register -> edit profile -> reload -> logout -> login -> delete account', async () => {
    server = await startBrowserTestServer();
    const jar = new CookieJar();
    let nextConfirmResult = true;

    page = await openFrontendPage(server.baseUrl, jar, () => nextConfirmResult);

    // 1. Guest session initializes automatically on load
    await page.waitFor((doc) => doc.getElementById('session-pill').textContent.includes('Guest Session'));
    await page.waitFor((doc) => doc.getElementById('api-status-text').textContent.includes('API Online'));

    const guestCookies = await jar.getCookies(server.baseUrl);
    assert.ok(guestCookies.some((c) => c.key === 'ah_guest_sid' && c.httpOnly));

    // 2. Open optional account panel & register
    page.document.getElementById('toggle-account-panel').click();
    assert.equal(page.document.getElementById('account-panel').classList.contains('hidden'), false);

    page.document.getElementById('reg-email').value = 'browser.aspirant@example.in';
    page.document.getElementById('reg-password').value = 'BrowserPass#2026';
    page.document.getElementById('reg-name').value = 'Ananya Rao';
    page.document.getElementById('register-form').dispatchEvent(new page.dom.window.Event('submit', { bubbles: true, cancelable: true }));

    await page.waitFor((doc) => doc.getElementById('session-pill').textContent.includes('browser.aspirant@example.in'));
    assert.equal(page.document.getElementById('user-profile-panel').classList.contains('hidden'), false);
    assert.equal(page.document.getElementById('guest-auth-forms').classList.contains('hidden'), true);

    // 3. Edit profile preferences and verify persistence across page reload
    page.document.getElementById('prof-name').value = 'Ananya S Rao';
    page.document.getElementById('prof-dob').value = '1998-08-21';
    page.document.getElementById('prof-lang').value = 'kn';
    page.document.getElementById('prof-exams').value = 'UPSC CSE, KPSC';
    page.document.getElementById('profile-form').dispatchEvent(new page.dom.window.Event('submit', { bubbles: true, cancelable: true }));

    await page.waitFor((doc) => doc.getElementById('account-feedback').textContent.includes('Profile preferences saved'));

    // Simulate full browser reload with same CookieJar
    page.close();
    page = await openFrontendPage(server.baseUrl, jar, () => nextConfirmResult);
    await page.waitFor((doc) => doc.getElementById('session-pill').textContent.includes('browser.aspirant@example.in'));
    assert.equal(page.document.getElementById('prof-name').value, 'Ananya S Rao');
    assert.equal(page.document.getElementById('prof-dob').value, '1998-08-21');
    assert.equal(page.document.getElementById('prof-lang').value, 'kn');
    assert.equal(page.document.getElementById('prof-exams').value, 'UPSC CSE, KPSC');

    // 4. Logout -> returns to fresh guest session
    page.document.getElementById('logout-btn').click();
    await page.waitFor((doc) => doc.getElementById('session-pill').textContent === 'Guest Session');
    assert.equal(page.document.getElementById('user-profile-panel').classList.contains('hidden'), true);
    assert.equal(page.document.getElementById('guest-auth-forms').classList.contains('hidden'), false);

    // 5. Log back in via #login-form
    page.document.getElementById('login-email').value = 'browser.aspirant@example.in';
    page.document.getElementById('login-password').value = 'BrowserPass#2026';
    page.document.getElementById('login-form').dispatchEvent(new page.dom.window.Event('submit', { bubbles: true, cancelable: true }));

    await page.waitFor((doc) => doc.getElementById('session-pill').textContent.includes('browser.aspirant@example.in'));
    assert.equal(page.document.getElementById('prof-name').value, 'Ananya S Rao');

    // 6a. Account deletion cancelled when confirm returns false
    nextConfirmResult = false;
    page.document.getElementById('delete-account-btn').click();
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(page.document.getElementById('session-pill').textContent.includes('browser.aspirant@example.in'));

    // 6b. Account deletion succeeds when confirm returns true
    nextConfirmResult = true;
    page.document.getElementById('delete-account-btn').click();
    await page.waitFor((doc) => doc.getElementById('session-pill').textContent === 'Guest Session');
    assert.ok(page.document.getElementById('account-feedback').textContent.includes('Account permanently deleted'));

    // Deleted credentials no longer work
    page.document.getElementById('login-email').value = 'browser.aspirant@example.in';
    page.document.getElementById('login-password').value = 'BrowserPass#2026';
    page.document.getElementById('login-form').dispatchEvent(new page.dom.window.Event('submit', { bubbles: true, cancelable: true }));
    await page.waitFor((doc) => doc.getElementById('account-feedback').textContent.includes('Invalid email or password'));
  });
});
