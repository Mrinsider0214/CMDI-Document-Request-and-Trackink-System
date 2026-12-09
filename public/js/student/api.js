import { localRequest, LocalRuleError, refreshSharedStore } from '../local-demo-store.js';

const TOKEN_KEY = 'cmdi_student_token';
const USER_KEY = 'cmdi_student_user';

export class ApiError extends Error {
  constructor(message, { status = 0, code = 'LOCAL_DEMO_ERROR', details = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function getToken() { return sessionStorage.getItem(TOKEN_KEY); }

export function getSessionUser() {
  try { return JSON.parse(sessionStorage.getItem(USER_KEY) || 'null'); }
  catch { sessionStorage.removeItem(USER_KEY); return null; }
}

export function setSession(token, user) {
  if (typeof token !== 'string' || !token) throw new TypeError('A student session token is required.');
  sessionStorage.setItem(TOKEN_KEY, token);
  if (user && typeof user === 'object') sessionStorage.setItem(USER_KEY, JSON.stringify(user));
}

export function clearSession() {
  sessionStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(USER_KEY);
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

export function logout(reason = 'signed-out') {
  clearSession();
  window.dispatchEvent(new CustomEvent('cmdi:student-logout', { detail: { reason } }));
}

export { refreshSharedStore };

export async function apiRequest(path, { method = 'GET', body, responseType = 'json', authenticated = true, signal } = {}) {
  if (typeof path !== 'string' || !path.startsWith('/')) throw new TypeError('Offline route must start with /.');
  const token = authenticated ? getToken() : null;
  try {
    return await localRequest('student', path, { method, body, responseType, token, signal });
  } catch (error) {
    if (error instanceof LocalRuleError) {
      if (error.status === 401 && authenticated && token) logout('session-expired');
      throw new ApiError(error.message, { status: error.status, code: error.code, details: error.details });
    }
    if (error.name === 'AbortError') throw error;
    throw new ApiError(error.message || 'The local CMDI demo could not complete this action.');
  }
}
