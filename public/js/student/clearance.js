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
  let office = {};
  try {
    office = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date()).reduce((result, part) => (result[part.type] = part.value, result), {});
  } catch { /* Keep the informational notice visible when time-zone formatting is unavailable. */ }
  const closed = ['Sat', 'Sun'].includes(office.weekday) || Number(office.hour) < 8 || Number(office.hour) >= 17;
  const next = new Date(Date.UTC(Number(office.year), Number(office.month) - 1, Number(office.day)));
  if (Number(office.hour) >= 17 || ['Sat', 'Sun'].includes(office.weekday)) do { next.setUTCDate(next.getUTCDate() + 1); } while ([0, 6].includes(next.getUTCDay()));
  const officeDate = closed ? next.toISOString().slice(0, 10) : null;
  const officeNotice = document.createElement('li');
  officeNotice.className = 'policy-callout';
  officeNotice.textContent = 'AI Clearance verification runs 24/7 and reflects live requirement records immediately. Signatory offices and Registrar counters operate Monday–Friday, 8:00 AM–5:00 PM (closed on weekends).' + (closed ? ' Manual office review for HOLD items, physical processing, and counter release are queued for the next working day window: ' + officeDate + '.' : ' Manual office review, physical processing, and counter release are handled during this office window.');
  list.innerHTML = tier === 'NONE'
    ? '<li class="state state-empty">' + escapeHtml(request?.document_name || 'This document') + ' does not require clearance.</li>'
    : renderClearanceCards(records.filter((record) => roles.includes(record.signatory_role)), { roles });
  list.prepend(officeNotice);
  const guidance = request?.guidance;
  if (guidance?.routing?.next_step) {
    const item = document.createElement('li');
    item.className = 'clearance-item' + (guidance.routing.next_step === 'ADVANCE_TO_NEXT_SIGNATORY' ? ' is-cleared' : '');
    const title = document.createElement('p');
    title.className = 'clearance-role';
    const nextStep = guidance.routing.next_step;
    title.textContent = nextStep === 'ADVANCE_TO_NEXT_SIGNATORY'
      ? (guidance.evaluation?.actor_type === 'human' ? 'Cleared (Counselor Verified)' : 'Cleared (AI Verified)')
      : nextStep === 'GUIDANCE_REVIEW_QUEUE' ? 'Needs Guidance Review' : 'On Hold / Rejected';
    item.append(title);
    if (nextStep === 'ADVANCE_TO_NEXT_SIGNATORY') {
      const advancement = document.createElement('p');
      advancement.textContent = 'Advanced to the next signatory.';
      item.append(advancement);
    }
    const reasons = guidance.evaluation?.reasons || [];
    if (reasons.length) {
      const detail = document.createElement('p');
      detail.textContent = reasons.join(' · ');
      item.append(detail);
    }
    if (guidance.office_hours_notice) {
      const notice = document.createElement('p');
      notice.className = 'policy-callout';
      notice.textContent = guidance.office_hours_notice;
      item.append(notice);
    }
    list.prepend(item);
  }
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
    const status = String(record?.status || 'PENDING').toUpperCase();
    const isCleared = ['CLEARED', 'APPROVED'].includes(status);
    const displayStatus = status === 'NEEDS_REVIEW' ? 'HOLD' : status;
    const holdStatus = record?.hold_status;
    const activeHold = record?.has_active_hold === true || holdStatus === true || holdStatus?.active === true
      || ['ACTIVE', 'HOLD', 'ON_HOLD'].includes(String(holdStatus || '').toUpperCase());
    const decisionHold = ['HOLD', 'ON_HOLD', 'REJECTED', 'NEEDS_REVIEW'].includes(status);
    const isHold = activeHold || decisionHold;
    const style = isCleared ? 'status-cleared' : isHold ? 'status-hold' : 'status-pending';
    const reasonClass = isCleared
      ? ' is-cleared clearance-remarks-cleared'
      : isHold ? ' is-hold clearance-remarks-hold' : '';
    const reasonLabel = decisionHold || (activeHold && !isCleared) ? 'Hold Status: ' : 'Reasons: ';
    const reasonText = record?.reasons?.join(' · ') || record?.remarks || '';
    return '<li class="clearance-item' + (compact ? ' clearance-item-compact' : '') + (isCleared ? ' is-cleared' : '') + '">' +
      '<div class="clearance-header"><p class="clearance-role">' + escapeHtml(role) + '</p><span class="status-badge ' + style + '">' + escapeHtml(displayStatus) + '</span></div>' +
      '<p class="clearance-time">Updated ' + escapeHtml(formatDate(record?.updated_at)) + (record?.actor_type ? ' · ' + escapeHtml(record.actor_type === 'human' ? 'Human' : 'AI Agent') : '') + (record?.reviewed_by ? ' · ' + escapeHtml(record.reviewed_by) : '') + '</p>' +
      ((record?.reasons?.length || record?.remarks) ? '<p class="clearance-remarks' + reasonClass + '"><strong>' + reasonLabel + '</strong>' + escapeHtml(reasonText) + '</p>' : '') +
      (activeHold && isCleared ? '<p class="clearance-remarks is-hold clearance-remarks-hold"><strong>Hold Status:</strong> ' + escapeHtml(record.hold_reason || record.hold_status || 'An active hold requires resolution.') + '</p>' : '') +
      (activeHold && !record?.reasons?.length && !record?.remarks && !isCleared ? '<p class="clearance-remarks is-hold clearance-remarks-hold"><strong>Hold Status:</strong> ' + escapeHtml(record.hold_reason || record.hold_status || 'An active hold requires resolution.') + '</p>' : '') +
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
