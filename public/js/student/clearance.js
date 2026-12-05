import { apiRequest } from './api.js';

const SIGNATORIES = [
  'Guidance Counselor', 'Librarian', 'OSAS', 'Research',
  'Cashier / Finance', 'Program Head', 'Registrar',
];

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[character]));
}

function formatDate(value) {
  if (!value) return 'No update recorded';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : new Intl.DateTimeFormat('en-PH', {
    timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short',
  }).format(date);
}

export function renderClearance(records = []) {
  const list = document.getElementById('clearance-list');
  const state = document.getElementById('clearance-state');
  const byRole = new Map(records.map((record) => [record.signatory_role, record]));
  const allCleared = SIGNATORIES.every((role) => byRole.get(role)?.status === 'CLEARED');
  list.innerHTML = renderClearanceCards(records);
  state.classList.add('hidden');
  document.getElementById('download-clearance').disabled = !allCleared;
  document.getElementById('clearance-download-status').textContent = !records.length
    ? '0 clearance records. Records will appear after registration.'
    : allCleared
      ? 'All seven signatories are cleared. Your print-friendly copy is ready.'
      : records.filter((record) => record.status === 'CLEARED').length + ' of 7 signatories are cleared. The download becomes available when all seven are cleared.';
}

export function renderClearanceCards(records = [], { compact = false } = {}) {
  if (!records.length) return '<li class="state state-empty">0 clearance records.</li>';
  const byRole = new Map(records.map((record) => [record.signatory_role, record]));
  return SIGNATORIES.map((role) => {
    const record = byRole.get(role);
    const status = record?.status || 'PENDING';
    const style = status === 'CLEARED' ? 'status-cleared' : status === 'HOLD' ? 'status-hold' : 'status-pending';
    return '<li class="clearance-item' + (compact ? ' clearance-item-compact' : '') + (status === 'CLEARED' ? ' is-cleared' : '') + '">' +
      '<div class="clearance-header"><p class="clearance-role">' + escapeHtml(role) + '</p><span class="status-badge ' + style + '">' + escapeHtml(status) + '</span></div>' +
      '<p class="clearance-time">Updated ' + escapeHtml(formatDate(record?.updated_at)) + '</p>' +
      (status === 'HOLD' && record?.remarks ? '<p class="clearance-remarks"><strong>Deficiency:</strong> ' + escapeHtml(record.remarks) + '</p>' : '') +
      '</li>';
  }).join('');
}

export function showClearanceError(error) {
  const state = document.getElementById('clearance-state');
  state.className = 'error-state';
  state.textContent = error?.message || 'Clearance status could not be loaded.';
}

export function setClearanceLoading() {
  const state = document.getElementById('clearance-state');
  state.className = 'loading-state';
  state.textContent = 'Loading clearance records…';
}

export function initClearance() {
  document.getElementById('download-clearance').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    if (button.disabled) return;
    button.disabled = true;
    try {
      const documentBlob = await apiRequest('/student/clearance/copy', { responseType: 'blob' });
      const url = URL.createObjectURL(documentBlob);
      const download = document.createElement('a');
      download.href = url;
      download.download = 'cmdi-student-clearance.html';
      download.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      document.getElementById('clearance-download-status').textContent = error.message || 'The clearance copy could not be downloaded.';
    } finally {
      button.disabled = false;
    }
  });
}
