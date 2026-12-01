export const COOKIE_NAMES = Object.freeze({
  guestSession: 'ah_guest_sid',
  userSession: 'ah_sid',
  refreshToken: 'ah_refresh',
  csrfToken: 'ah_csrf'
});

function shouldUseSecureCookies(request, config) {
  if (config.isProd) {
    return true;
  }
  return request.protocol === 'https' || request.headers['x-forwarded-proto'] === 'https';
}

export function sessionCookieOptions(request, config, maxAgeSeconds) {
  return {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: shouldUseSecureCookies(request, config),
    maxAge: maxAgeSeconds
  };
}

export function refreshCookieOptions(request, config, maxAgeSeconds) {
  return {
    path: '/api/v1/auth',
    httpOnly: true,
    sameSite: 'lax',
    secure: shouldUseSecureCookies(request, config),
    maxAge: maxAgeSeconds
  };
}

export function csrfCookieOptions(request, config, maxAgeSeconds) {
  return {
    path: '/',
    httpOnly: false,
    sameSite: 'lax',
    secure: shouldUseSecureCookies(request, config),
    maxAge: maxAgeSeconds
  };
}

export function clearAuthCookies(request, reply, config) {
  const secure = shouldUseSecureCookies(request, config);
  reply.clearCookie(COOKIE_NAMES.userSession, { path: '/', httpOnly: true, sameSite: 'lax', secure });
  reply.clearCookie(COOKIE_NAMES.refreshToken, { path: '/api/v1/auth', httpOnly: true, sameSite: 'lax', secure });
  reply.clearCookie(COOKIE_NAMES.csrfToken, { path: '/', httpOnly: false, sameSite: 'lax', secure });
}

export function clearGuestCookie(request, reply, config) {
  const secure = shouldUseSecureCookies(request, config);
  reply.clearCookie(COOKIE_NAMES.guestSession, { path: '/', httpOnly: true, sameSite: 'lax', secure });
}
