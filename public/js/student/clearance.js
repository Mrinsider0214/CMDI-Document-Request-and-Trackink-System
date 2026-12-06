import { apiRequest } from './api.js';

const SIGNATORIES = [
  'Guidance Counselor', 'Librarian', 'OSAS', 'Research',
  'Cashier / Finance', 'Program Head', 'Registrar',
];
const PROCEED_WARNING = 'You can proceed to the next step only after all signatories have signed off on your clearance.';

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

export function renderClearance(records = [], request = null) {
  const list = document.getElementById('clearance-list');
  const state = document.getElementById('clearance-state');
  const byRole = new Map(records.map((record) => [record.signatory_role, record]));
  const tier = request?.clearance_tier || 'FULL';
  const roles = request?.required_signatories || (tier === 'DIPLOMA' ? ['Cashier / Finance', 'Registrar'] : tier === 'NONE' ? [] : SIGNATORIES);
  const allCleared = roles.every((role) => byRole.get(role)?.status === 'CLEARED');
  list.innerHTML = tier === 'NONE'
    ? '<li class="state state-empty">' + escapeHtml(request?.document_name || 'This document') + ' does not require clearance.</li>'
    : renderClearanceCards(records.filter((record) => roles.includes(record.signatory_role)), { roles });
  state.classList.add('hidden');
  document.getElementById('download-clearance').disabled = tier === 'NONE' || !allCleared;
  document.getElementById('clearance-download-status').textContent = tier === 'NONE'
    ? 'This document does not require clearance.'
    : !records.length
    ? '0 clearance records. Records will appear after you choose a document and start a request.'
    : allCleared
      ? 'All ' + roles.length + ' required signatories are cleared. Your print-friendly copy is ready.'
      : records.filter((record) => record.status === 'CLEARED' && roles.includes(record.signatory_role)).length + ' of ' + roles.length + ' signatories are cleared. The download becomes available when all required signatories are cleared.';
}

export function renderClearanceCards(records = [], { compact = false, roles = SIGNATORIES } = {}) {
  const byRole = new Map(records.map((record) => [record.signatory_role, record]));
  return roles.map((role) => {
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

export function initClearance({ getClearances = () => [], getActiveRequest = () => null, onProceed = () => {} } = {}) {
  const proceedButton = document.getElementById('clearance-proceed');
  const inlineAlert = document.getElementById('clearance-proceed-alert');
  const toast = document.getElementById('clearance-proceed-toast');
  let toastTimer;
  proceedButton.addEventListener('click', (event) => {
    event.preventDefault();
    const records = getClearances() || [];
    const byRole = new Map(records.map((record) => [record.signatory_role, record]));
    const active = getActiveRequest();
    const roles = active?.required_signatories || (active?.clearance_tier === 'DIPLOMA' ? ['Cashier / Finance', 'Registrar'] : active?.clearance_tier === 'NONE' ? [] : SIGNATORIES);
    const requiredRemaining = roles.filter((role) => {
      const status = String(byRole.get(role)?.status || 'PENDING').trim().toUpperCase().replaceAll('_', ' ');
      return !['CLEARED', 'APPROVED'].includes(status);
    });
    if (requiredRemaining.length) {
      const detail = PROCEED_WARNING + ' Remaining: ' + requiredRemaining.join(', ') + '.';
      inlineAlert.textContent = detail;
      inlineAlert.classList.remove('hidden');
      toast.textContent = detail;
      toast.classList.remove('hidden');
      window.clearTimeout(toastTimer);
      toastTimer = window.setTimeout(() => toast.classList.add('hidden'), 7000);
      inlineAlert.focus();
      return;
    }
    inlineAlert.textContent = '';
    inlineAlert.classList.add('hidden');
    toast.textContent = '';
    toast.classList.add('hidden');
    window.clearTimeout(toastTimer);
    onProceed();
  });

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
