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

export async function getStudentClearanceRecords() {
  return apiRequest('/student/clearances/sync');
}

export function getOfficeHoursNotice(kind = 'payment', now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(now).reduce((result, part) => (result[part.type] = part.value, result), {});
  if (kind === 'pickup') return 'Registrar Claims & Release Counter hours: Monday–Friday, 8:00 AM–5:00 PM (closed on weekends). Bring your valid ID and Pickup Pass / Claim Number during office hours.';
  const closed = ['Sat', 'Sun'].includes(parts.weekday) || Number(parts.hour) < 8 || Number(parts.hour) >= 17;
  let nextDate = null;
  if (closed) {
    const date = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)));
    if (Number(parts.hour) >= 17 || ['Sat', 'Sun'].includes(parts.weekday)) do {
      date.setUTCDate(date.getUTCDate() + 1);
    } while ([0, 6].includes(date.getUTCDay()));
    nextDate = date.toISOString().slice(0, 10);
  }
  const standard = 'Payment verification by Cashier / Finance is processed Monday–Friday, 8:00 AM–5:00 PM (closed on weekends).';
  return closed ? `${standard} Payments submitted outside office hours will be verified on the next working day: ${nextDate}.` : `${standard} Payments submitted outside office hours will be verified on the next working day.`;
}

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
