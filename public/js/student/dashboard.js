import { renderClearanceCards } from './clearance.js';
import { getSessionUser, getOfficeHoursNotice } from './api.js';

const CLEARANCE_READ_KEY = 'cmdi_student_clearance_notifications_v1';
let lastDashboardData = null;
let clearanceNotificationsExpanded = false;

const STAGES = [
  ['SUBMITTED', 'Submitted'],
  ['CLEARANCE_CHECK', 'Clearance check'],
  ['PAYMENT_VERIFICATION', 'Payment verification'],
  ['PROCESSING', 'Processing'],
  ['READY_FOR_PICKUP', 'Ready for claim'],
  ['RELEASED', 'Released'],
];
const REQUEST_STAGES = [
  ['SUBMITTED', 'Document Requested'], ['CLEARANCE_CHECK', 'Clearance Cleared'],
  ['PAYMENT_VERIFICATION', 'Payment & Processing'], ['PROCESSING', 'Payment & Processing'],
  ['READY_FOR_PICKUP', 'Ready for Pickup'], ['RELEASED', 'Released'],
];

function formatDate(value) {
  if (!value) return 'Date not available';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat('en-PH', {
    timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short',
  }).format(date);
}

function money(value) {
  return new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' }).format(Number(value || 0));
}

function statusClass(request) {
  const stage = String(request.workflow_stage || request.status || '').trim().toUpperCase().replaceAll(' ', '_');
  if ([request.status, request.workflow_stage].some((value) => ['CANCELLED', 'CANCELED'].includes(String(value || '').trim().toUpperCase().replaceAll(' ', '_')))) return 'status-cancelled';
  if (['READY_FOR_PICKUP', 'READY_FOR_CLAIM'].includes(stage)) return 'status-ready';
  if (stage === 'RELEASED') return 'status-ready';
  if (request.clearance_hold) return 'status-hold';
  if (request.queued_for_next_day && !request.clearance_complete) return 'status-queued';
  return 'status-pending';
}

function studentStageLabel(request) {
  const stage = String(request.workflow_stage || request.status || '').trim().toUpperCase().replaceAll(' ', '_');
  if ([request.status, request.workflow_stage].some((value) => ['CANCELLED', 'CANCELED'].includes(String(value || '').trim().toUpperCase().replaceAll(' ', '_')))) return 'Cancelled';
  if ([request.status, request.workflow_stage].some((value) => ['RELEASED', 'COMPLETED'].includes(String(value || '').trim().toUpperCase().replaceAll(' ', '_')))) return String(request.status || request.workflow_stage);
  if (['READY_FOR_PICKUP', 'READY_FOR_CLAIM', 'READY_FOR_CLAIM'].includes(stage)) return 'Ready for Pickup';
  if (request.clearance_hold || ['HOLD', 'ON_HOLD'].includes(stage)) return 'Clearance on Hold';
  if (['CLEARANCE_CHECK', 'CLEARANCE', 'SIGNATORY_REVIEW', 'CLEARANCE_REVIEW', 'AWAITING_CLEARANCE'].includes(stage)) {
    const cleared = Number(request.cleared_signatories ?? request.clearance_cleared_count ?? 0);
    return 'Clearance on Process';
  }
  if (['PAYMENT_VERIFICATION', 'PAYMENT_VERIFIED', 'PAYMENT VERIFICATION', 'AWAITING_PAYMENT'].includes(stage)
      || ['PENDING_VERIFICATION', 'PENDING'].includes(String(request.payment_status || '').toUpperCase())) return 'Payment Verification';
  if (['PROCESSING', 'DOCUMENT_PROCESSING', 'IN_PROCESS'].includes(stage) || request.payment_verified) return 'Document Processing';
  if (request.queued_for_next_day || ['QUEUED', 'QUEUED_NEXT_DAY'].includes(stage)) return 'Queued for Next Working Day';
  if (stage === 'SUBMITTED') return 'Request Submitted';
  return 'In Queue';
}

function canCancelRequest(request) {
  const states = [request.status, request.workflow_stage].map((value) => String(value || '').trim().toUpperCase().replaceAll(/[\s/-]+/g, '_'));
  return !states.some((state) => ['COMPLETED', 'RELEASED', 'CANCELLED', 'CANCELED'].includes(state))
    && !request.released_at && !request.completed_at;
}

function renderStepper(currentStage) {
  const currentIndex = STAGES.findIndex(([stage]) => stage === currentStage);
  return '<ol class="stepper" aria-label="Request processing progress">' + STAGES.map(([stage, label], index) => {
    const state = index < currentIndex ? 'is-complete' : index === currentIndex ? 'is-current' : '';
    const current = index === currentIndex ? ' aria-current="step"' : '';
    return '<li class="stepper-step ' + state + '"' + current + '>' + escapeHtml(label) + '</li>';
  }).join('') + '</ol>';
}

function renderRequestProgress(request) {
  const stage = String(request.workflow_stage || request.status || '').trim().toUpperCase().replaceAll(' ', '_');
  const released = stage === 'RELEASED' || Boolean(request.released_at);
  const stageIndex = REQUEST_STAGES.findIndex(([item]) => item === stage);
  const position = Math.max(0, Math.min(3, stageIndex < 0 ? 0 : stageIndex > 3 ? 3 : stageIndex));
  const noClearance = request.clearance_tier === 'NONE';
  const labels = ['1. Document Requested', noClearance ? '2. Clearance (Not Required)' : '2. Clearance Cleared', '3. Payment & Processing', released ? '4. Document Released' : '4. Ready for Pickup'];
  return '<ol class="stepper request-progress" aria-label="Four-stage request progress">' + labels.map((label, index) =>
    '<li class="stepper-step ' + (released || index < position ? 'is-complete' : index === position ? 'is-current' : '') + '"' + (!released && index === position ? ' aria-current="step"' : '') + '>' + escapeHtml(label) + '</li>').join('') + '</ol>';
}

function notificationId(record) {
  return String(record.signatory_role || '') + '|' + String(record.updated_at || '');
}

function readNotificationState() {
  try {
    const state = JSON.parse(localStorage.getItem(CLEARANCE_READ_KEY) || '{}');
    return state && typeof state === 'object' ? state : {};
  } catch { return {}; }
}

function writeNotificationState(state) {
  try { localStorage.setItem(CLEARANCE_READ_KEY, JSON.stringify(state)); }
  catch { /* Keep notifications usable if browser storage is unavailable. */ }
}

function bindNotificationControls(summary) {
  if (summary.dataset.notificationsBound) return;
  summary.dataset.notificationsBound = 'true';
  summary.addEventListener('click', (event) => {
    const panelToggle = event.target.closest('[data-clearance-notice-toggle]');
    const markAll = event.target.closest('[data-mark-all-read]');
    const toggle = event.target.closest('[data-notification-toggle]');
    if (panelToggle) {
      clearanceNotificationsExpanded = !clearanceNotificationsExpanded;
      renderDashboard(lastDashboardData, { preserveNotificationExpansion: true });
      return;
    }
    if (!markAll && !toggle) return;
    const student = getSessionUser();
    if (!student?.id || !lastDashboardData) return;
    const allState = readNotificationState();
    const accountState = allState[String(student.id)] || {};
    if (markAll) {
      (lastDashboardData.clearances || []).filter((record) => record.status === 'CLEARED')
        .forEach((record) => { accountState[notificationId(record)] = true; });
    } else {
      const id = toggle.dataset.notificationToggle;
      accountState[id] = toggle.dataset.read === 'true' ? false : true;
    }
    allState[String(student.id)] = accountState;
    writeNotificationState(allState);
    renderDashboard(lastDashboardData, { preserveNotificationExpansion: true });
  });
}

export function renderCutoffBanner(cutoff) {
  const banner = document.getElementById('cutoff-banner');
  const title = document.getElementById('cutoff-title');
  const detail = document.getElementById('cutoff-detail');
  const symbol = banner.querySelector('.status-symbol span');
  let parts = {};
  try {
    parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date()).reduce((result, part) => (result[part.type] = part.value, result), {});
  } catch { /* Use server supplied queue status if local time-zone support is unavailable. */ }
  const closed = ['Sat', 'Sun'].includes(parts.weekday) || Number(parts.hour) < 8 || Number(parts.hour) >= 17;
  const queued = cutoff?.status === 'QUEUED_NEXT_DAY' || closed;
  banner.classList.toggle('is-queued', queued);
  title.textContent = queued ? 'Office review queued for next working day' : 'AI clearance verification is available 24/7';
  symbol.textContent = queued ? '!' : '✓';
  if (!queued) {
    detail.textContent = 'AI Clearance verification runs 24/7 and reflects live requirement records immediately. Signatory offices and Registrar counters operate Monday–Friday, 8:00 AM–5:00 PM (closed on weekends). Manual office review, physical processing, and counter release are handled during this window.';
  } else {
    const reason = {
      WEEKEND: 'The request window is closed for the weekend.',
      NON_WORKING_DAY: 'The request window is closed for a non-working day.',
      BEFORE_OPEN: 'Office counters have not opened yet.',
      AFTER_HOURS: 'Office counters have closed for today.',
      AFTER_CUTOFF: 'The daily processing cutoff has passed.',
    }[cutoff.reason] || 'Office review is outside regular office hours.';
    const date = cutoff.officeNextWorkingDay || cutoff.nextWorkingDay || (() => {
      const day = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)));
      if (Number(parts.hour) >= 17 || ['Sat', 'Sun'].includes(parts.weekday)) do { day.setUTCDate(day.getUTCDate() + 1); } while ([0, 6].includes(day.getUTCDay()));
      return day.toISOString().slice(0, 10);
    })();
    detail.textContent = 'AI Clearance verification runs 24/7 and reflects live requirement records immediately. ' + reason + ' Signatory offices and Registrar counters operate Monday–Friday, 8:00 AM–5:00 PM (closed on weekends). Manual office review for HOLD items, physical processing, and counter release are queued for the next working day window: ' + date + '.';
  }
}

export function updateManilaClock() {
  const clock = document.getElementById('live-clock');
  clock.textContent = new Intl.DateTimeFormat('en-PH', {
    timeZone: 'Asia/Manila', weekday: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: true,
  }).format(new Date()) + ' · Manila time';
}

export function renderDashboard(data, { preserveNotificationExpansion = false } = {}) {
  if (!preserveNotificationExpansion) clearanceNotificationsExpanded = false;
  lastDashboardData = data;
  renderCutoffBanner(data.cutoff || {});
  const overviewState = document.getElementById('overview-state');
  const content = document.getElementById('overview-content');
  overviewState.classList.add('hidden');
  content.classList.remove('hidden');

  const kpis = [
    [data.kpis?.activeRequests ?? 0, 'Active requests'],
    [data.kpis?.readyForPickup ?? 0, 'Ready for pickup'],
    [(data.clearanceProgress?.cleared ?? 0) + ' of ' + (data.clearanceProgress?.total ?? 0), 'Signatories cleared'],
    [data.kpis?.queuedRequests ?? 0, 'Queued requests'],
  ];
  document.getElementById('kpi-grid').innerHTML = kpis.map(([value, label]) =>
    '<div class="kpi-card"><span class="kpi-value">' + escapeHtml(value) + '</span><span class="kpi-label">' + escapeHtml(label) + '</span></div>').join('');

  const list = document.getElementById('request-list');
  const requests = data.requests || [];
  if (!requests.length) {
    list.innerHTML = '<div class="empty-state"><strong>No requests yet.</strong><br>Start a document request to see its progress here.</div>';
  } else {
    list.innerHTML = requests.map((request) => {
      const stage = String(request.workflow_stage || request.status || '').trim().toUpperCase().replaceAll(' ', '_');
      const ready = ['READY_FOR_PICKUP', 'READY_FOR_CLAIM'].includes(stage);
      const status = studentStageLabel(request);
      const cancelled = [request.status, request.workflow_stage].some((value) => ['CANCELLED', 'CANCELED'].includes(String(value || '').trim().toUpperCase().replaceAll(' ', '_')));
      const released = stage === 'RELEASED' || Boolean(request.released_at);
      const pickupPass = ready ? '<section class="pickup-pass-content" aria-label="Official pickup pass"><div class="pickup-qr">' + (request.qr_code ? '<img class="pickup-qr-image" src="' + escapeHtml(request.qr_code) + '" alt="Scannable claim QR code">' : '') + '</div><div class="pickup-pass-details"><h4 class="card-title">' + escapeHtml(request.document_name) + '</h4><p class="claim-number">Claim Number: ' + escapeHtml(request.claim_number || request.claim_code || 'Pending') + '</p><p class="card-description">Release window: ' + escapeHtml(request.release_window || 'Contact the Registrar') + '</p><p class="card-description">' + escapeHtml(getOfficeHoursNotice('pickup')) + '</p></div></section>' : '';
      const paymentStage = ['PAYMENT_VERIFICATION', 'PAYMENT_VERIFIED', 'PAYMENT VERIFICATION', 'FOR_PAYMENT', 'PAYMENT'].includes(stage)
        || Boolean(request.payment_submitted || request.payment_proof_ref);
      const paymentNotice = paymentStage && !ready && !released ? '<p class="policy-callout">' + escapeHtml(getOfficeHoursNotice('payment')) + '</p>' : '';
      return '<article class="request-card">' +
        '<div class="request-topline"><div><h3 class="request-name">' + escapeHtml(request.document_name) + '</h3><span class="tracking-code">' + escapeHtml(request.tracking_code) + '</span></div>' +
        '<span class="status-badge ' + statusClass(request) + '">' + escapeHtml(status) + '</span></div>' +
        '<div class="request-meta"><span>Quantity: ' + escapeHtml(request.quantity) + '</span><span>Submitted ' + escapeHtml(formatDate(request.created_at)) + '</span>' +
        '<span>Printable when ready for claim</span><span>Total: ' + escapeHtml(money(request.computed_total_fee)) + '</span>' +
        (request.urgent_flag ? '<span>Urgent request · coordinate directly with CMDI.</span>' : '') +
        (request.clearance_total > 0 && ['CLEARANCE_CHECK', 'CLEARANCE', 'SIGNATORY_REVIEW', 'CLEARANCE_REVIEW', 'AWAITING_CLEARANCE'].includes(stage) ? '<span>' + escapeHtml(Number(request.cleared_signatories || 0)) + ' of ' + escapeHtml(request.clearance_total) + ' signatories cleared</span>' : request.clearance_tier === 'NONE' ? '<span>Clearance: Not Required</span>' : '') + '</div>' +
        paymentNotice + renderRequestProgress(request) + pickupPass + (ready && !released && !cancelled ? '<button class="button button-secondary button-small request-pickup-link" type="button" data-open-tab="pickup">View Pickup Pass</button>' : '') +
        (canCancelRequest(request) && !released && !cancelled ? '<button class="button button-danger button-small" type="button" data-cancel-request="' + escapeHtml(request.id) + '">Cancel</button>' : '') + '</article>';
    }).join('');
  }

  const clearanceCount = data.clearanceProgress?.cleared ?? 0;
  const clearedRecords = (data.clearances || []).filter((record) => record.status === 'CLEARED')
    .sort((a, b) => new Date(b.updated_at || 0) - new Date(a.updated_at || 0));
  const student = getSessionUser();
  const allReadStates = readNotificationState();
  const accountReadStates = allReadStates[String(student?.id || '')] || {};
  const unreadCount = clearedRecords.filter((record) => !accountReadStates[notificationId(record)]).length;
  const clearanceNotice = (clearedRecords.length ?
    '<section class="clearance-notice' + (unreadCount ? ' has-unread' : ' is-muted') + (clearanceNotificationsExpanded ? ' is-expanded' : '') + '" aria-label="Clearance approval notifications">' +
      '<div class="clearance-notice-heading"><div><strong>Clearance approvals</strong><span class="notification-count' + (unreadCount ? '' : ' is-zero') + '" aria-label="' + unreadCount + ' unread notifications">' + unreadCount + ' Unread</span></div><div class="clearance-notice-actions">' +
      (unreadCount ? '<button class="button button-secondary button-small" type="button" data-mark-all-read>Mark All as Read</button>' : '') + '</div>' +
      '<button class="clearance-notice-toggle" type="button" data-clearance-notice-toggle aria-label="' + (clearanceNotificationsExpanded ? 'Collapse' : 'Expand') + ' clearance approval notifications" aria-expanded="' + clearanceNotificationsExpanded + '">' + (clearanceNotificationsExpanded ? '&#9652;' : '&#9662;') + '</button></div>' +
      (clearanceCount && clearanceCount === (data.clearanceProgress?.total || 0) ? '<div class="clearance-notice-complete"' + (clearanceNotificationsExpanded ? '' : ' hidden') + ' role="status"><strong>All required signatories have cleared your record.</strong><span>Your document request can proceed to payment.</span></div>' : '') +
      '<ul class="clearance-updates"' + (clearanceNotificationsExpanded ? '' : ' hidden') + ' aria-label="Signatory clearance approvals">' + clearedRecords.map((record) => {
        const id = notificationId(record);
        const isRead = Boolean(accountReadStates[id]);
        return '<li class="clearance-update' + (isRead ? ' is-read' : ' is-unread') + '">' +
          '<div class="clearance-update-copy"><strong>' + escapeHtml(record.signatory_role) + '</strong> approved · ' + escapeHtml(formatDate(record.updated_at)) +
          (isRead ? '' : '<span class="notification-new">New</span>') + '</div>' +
          '<button class="button button-secondary button-small notification-toggle" type="button" data-notification-toggle="' + escapeHtml(id) + '" data-read="' + isRead + '" aria-label="Mark ' + escapeHtml(record.signatory_role) + ' approval as ' + (isRead ? 'unread' : 'read') + '">Mark as ' + (isRead ? 'Unread' : 'Read') + '</button></li>';
      }).join('') + '</ul></section>' : '');
  const summary = document.getElementById('clearance-summary');
  const activeRequest = requests.find((request) => !['RELEASED', 'CANCELLED', 'CANCELED'].includes(String(request.workflow_stage || '').toUpperCase()));
  const clearanceTotal = activeRequest?.clearance_total ?? 0;
  const clearanceRoles = activeRequest?.required_signatories || [];
  summary.innerHTML = clearanceNotice + (activeRequest?.clearance_tier === 'NONE'
    ? '<p class="card-description">' + escapeHtml(activeRequest.document_name) + ' does not require clearance.</p>'
    : '<p><strong>' + clearanceCount + ' of ' + clearanceTotal + ' signatories cleared</strong></p><progress class="clearance-progress" aria-label="Clearance progress" max="' + clearanceTotal + '" value="' + clearanceCount + '"></progress><p class="card-description">' +
    (clearanceCount === clearanceTotal ? 'Your clearance is complete.' : 'Required signatories must clear your record.') + '</p>') +
    (clearanceRoles.length ? '<ul class="status-list clearance-list clearance-list-compact" aria-label="Clearance signatory summary">' + renderClearanceCards(data.clearances || [], { compact: true, roles: clearanceRoles }) + '</ul>' : '');
  bindNotificationControls(summary);
}

export function showDashboardError(error) {
  const state = document.getElementById('overview-state');
  document.getElementById('overview-content').classList.add('hidden');
  state.className = 'error-state';
  state.textContent = error?.message || 'Your dashboard could not be loaded. Try again shortly.';
}

export function renderDashboardLoading() {
  const state = document.getElementById('overview-state');
  document.getElementById('overview-content').classList.add('hidden');
  state.className = 'loading-state';
  state.textContent = 'Loading your requests…';
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[character]));
}
