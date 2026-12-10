import { initAuth } from './auth.js';
import { apiRequest, refreshSharedStore, getSessionUser, getStudentClearanceRecords } from './api.js';
import { evaluateAllClearances } from '../guidanceClearanceClient.js';
import { getStudentClearanceFlags, syncClearanceAgentResults } from '../local-demo-store.js';
import {
  renderDashboard, renderDashboardLoading, showDashboardError, updateManilaClock,
} from './dashboard.js';
import {
  initClearance, renderClearance, setClearanceLoading, showClearanceError,
} from './clearance.js';
import { initWizard } from './wizard.js';
import { renderPickup, setPickupLoading, showPickupError } from './pickup.js';

const studentUrl = new URL(window.location.href);
if (studentUrl.searchParams.has('email') || studentUrl.searchParams.has('password')) {
  studentUrl.searchParams.delete('email');
  studentUrl.searchParams.delete('password');
  window.history.replaceState(window.history.state, '', `${studentUrl.pathname}${studentUrl.search}${studentUrl.hash}`);
}

let snapshot = null;
let wizardPromise = null;
let activeTab = 'overview';
let refreshTimer = null;
let pendingCancelRequestId = null;
const clearanceEvaluationsInFlight = new Map();
const clearanceEvaluatedRequests = new Set();

const clearanceStudentFlags = {
  has_open_guidance_hold: false,
  pending_counseling_sessions: 0,
  disciplinary_status: 'CLEAR',
  has_financial_hold: false,
  unpaid_balance: 0,
  has_pending_promissory_note: false,
  unverified_scholarship: false,
  has_academic_hold: false,
  academic_status: 'CLEAR',
  incomplete_grades_count: 0,
  curriculum_audit_needed: false,
  overdue_books_count: 0,
  library_fines: 0,
  pending_book_inspection: false,
  has_osas_hold: false,
  unreturned_school_property: false,
  pending_community_service_hours: 0,
  exit_survey_incomplete: false,
  research_exempt: false,
  missing_final_manuscript: false,
  pending_plagiarism_check: false,
  pending_adviser_signoff: false,
  missing_admission_credentials: false,
  record_discrepancy_flag: false,
};

async function evaluateStudentClearance(request, documentRecord, { force = false } = {}) {
  if (!request?.id || !documentRecord) return null;
  if ([request.status, request.workflow_stage].some((value) => ['CANCELLED', 'CANCELED'].includes(String(value || '').trim().toUpperCase().replaceAll(/[\s/-]+/g, '_')))) return null;
  const key = String(request.id);
  if (clearanceEvaluationsInFlight.has(key)) return clearanceEvaluationsInFlight.get(key);
  if (!force && clearanceEvaluatedRequests.has(key)) return null;
  const user = getSessionUser() || {};
  const documentCode = String(documentRecord.code || documentRecord.name || '').toUpperCase();
  const documentType = documentCode.includes('FORM') && documentCode.includes('137') ? 'FORM_137'
    : documentCode.includes('TOR') ? 'TOR'
      : documentCode.includes('DIPLOMA') ? 'DIPLOMA' : documentCode.replace(/[^A-Z0-9]+/g, '_');
  const evaluation = (async () => {
    try {
      const studentData = await getStudentClearanceFlags(request.id, {
        studentId: user.schoolOrEmpId || user.school_or_emp_id || request.school_or_emp_id || request.student_id,
        email: user.email || request.email,
      });
      const flags = Object.fromEntries(Object.entries(clearanceStudentFlags).map(([field, fallback]) => [
        field, studentData[field] ?? request[field] ?? user[field] ?? fallback,
      ]));
      const result = await evaluateAllClearances({
        ...flags,
        request_id: request.id,
        email: studentData.email || user.email || request.email,
        status: request.status,
        workflow_stage: request.workflow_stage,
        queued_for_next_day: request.queued_for_next_day,
        next_working_day: request.next_working_day || request.nextWorkingDay,
        student_id: studentData.school_or_emp_id || studentData.student_id || user.schoolOrEmpId || request.school_or_emp_id || request.student_id || request.student_user_id || user.id,
        document_type: documentType,
        checklists: studentData.checklists || {},
        signatory_student_records: studentData.signatory_student_records || {},
        prior_signatory_records: studentData.prior_signatory_records || [],
      });
      const clearances = await syncClearanceAgentResults(request.id, result);
      clearanceEvaluatedRequests.add(key);
      if (snapshot && String(activeStudentRequest()?.id) === key) {
        snapshot.clearances = clearances;
        renderClearance(clearances, activeStudentRequest());
        const wizard = await wizardPromise;
        wizard?.refreshClearances();
      }
      return result;
    } catch (error) {
      clearanceEvaluatedRequests.delete(key);
      const description = document.getElementById('prerequisite-message');
      if (description) description.textContent = 'Clearance evaluation could not be loaded: ' + (error.message || 'Please try again.');
      return null;
    } finally {
      clearanceEvaluationsInFlight.delete(key);
    }
  })();
  clearanceEvaluationsInFlight.set(key, evaluation);
  return evaluation;
}

function activeStudentRequest() {
  return (snapshot?.requests || []).find((request) => {
    const states = [request.status, request.workflow_stage].map((value) => String(value || '').trim().toUpperCase().replaceAll(/[\s/-]+/g, '_'));
    return Boolean(request.document_id) && !states.some((status) => ['RELEASED', 'COMPLETED', 'CANCELLED', 'CANCELED'].includes(status));
  }) || null;
}

function resetStudentViews() {
  snapshot = null;
  clearanceEvaluatedRequests.clear();
  activeTab = 'overview';
  document.getElementById('request-success-modal')?.classList.add('hidden');
  document.getElementById('user-greeting').textContent = '';
  renderDashboard({ requests: [], clearances: [], kpis: { activeRequests: 0, readyForPickup: 0, queuedRequests: 0, clearedSignatories: 0 }, clearanceProgress: { cleared: 0, total: 7 } });
  renderClearance([]);
  renderPickup([]);
  updateRequestEntryVisibility();
  switchTab('overview');
  wizardPromise?.then((wizard) => wizard?.resetDraft());
}

function updateRequestEntryVisibility() {
  const hasActiveRequest = Number(snapshot?.kpis?.activeRequests ?? (activeStudentRequest() ? 1 : 0)) > 0;
  document.getElementById('tab-request')?.classList.toggle('hidden', hasActiveRequest);
  document.querySelectorAll('[data-open-tab="request"]').forEach((button) => {
    button.classList.toggle('hidden', hasActiveRequest);
  });
}

function switchTab(name, focusButton = false, resetRequest = false) {
  if (!['overview', 'clearance', 'request', 'pickup'].includes(name)) return;
  activeTab = name;
  document.querySelectorAll('[data-tab]').forEach((button) => {
    const selected = button.dataset.tab === name;
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
    if (focusButton && selected) button.focus();
  });
  document.querySelectorAll('.dashboard-panel').forEach((panel) => {
    panel.classList.toggle('hidden', panel.id !== 'panel-' + name);
  });
  if (name === 'clearance' && snapshot) renderClearance(snapshot.clearances || [], activeStudentRequest());
  if (name === 'pickup' && snapshot) renderPickup(snapshot.requests || []);
  if (name === 'request') {
    ensureWizard().then((wizard) => {
      if (resetRequest && !activeStudentRequest()) wizard?.resetDraft();
    });
  }
}

async function proceedToWizardPayment() {
  switchTab('request', true);
  const wizard = await ensureWizard();
  wizard?.goToPayment();
}

function closeCancelRequestModal() {
  const modal = document.getElementById('request-cancel-modal');
  modal?.classList.add('hidden');
  pendingCancelRequestId = null;
}

async function cancelStudentRequest(requestId, cancelButton) {
  const confirmButton = document.getElementById('confirm-request-cancel');
  if (cancelButton) {
    cancelButton.disabled = true;
    cancelButton.textContent = 'Cancelling…';
  }
  if (confirmButton) {
    confirmButton.disabled = true;
    confirmButton.textContent = 'Cancelling…';
  }
  try {
    const result = await apiRequest('/student/requests/' + encodeURIComponent(requestId) + '/cancel', { method: 'POST' });
    const request = snapshot?.requests?.find((item) => String(item.id) === String(requestId));
    if (request) Object.assign(request, result.request || result.data?.request || {}, { status: 'Cancelled', workflow_stage: 'CANCELLED' });
    if (snapshot) {
      snapshot.kpis.activeRequests = Math.max(0, Number(snapshot.kpis?.activeRequests || 0) - 1);
      applySnapshot(snapshot);
    }
    closeCancelRequestModal();
    const wizard = await wizardPromise;
    wizard?.resetDraft();
    await refreshDashboard().catch(() => {});
  } catch (error) {
    closeCancelRequestModal();
    if (cancelButton?.isConnected) {
      cancelButton.disabled = false;
      cancelButton.textContent = 'Cancel';
    }
    window.alert(error.message || 'The request could not be cancelled.');
  } finally {
    if (confirmButton) {
      confirmButton.disabled = false;
      confirmButton.textContent = 'Confirm cancellation';
    }
  }
}

function wireTabs() {
  document.querySelectorAll('[data-tab]').forEach((button) => {
    button.addEventListener('click', () => switchTab(button.dataset.tab, false, button.dataset.tab === 'request'));
    button.addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const tabs = [...document.querySelectorAll('[data-tab]')];
      const current = tabs.indexOf(button);
      const nextIndex = event.key === 'Home' ? 0
        : event.key === 'End' ? tabs.length - 1
          : (current + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
      const nextTab = tabs[nextIndex].dataset.tab;
      switchTab(nextTab, true, nextTab === 'request');
    });
  });
  document.querySelectorAll('[data-open-tab]').forEach((button) => {
    button.addEventListener('click', () => {
      const tab = button.dataset.openTab;
      switchTab(tab, true, tab === 'request');
    });
  });
  document.getElementById('request-list')?.addEventListener('click', (event) => {
    if (event.target.closest('[data-open-tab="pickup"]')) switchTab('pickup', true);
    const cancelButton = event.target.closest('[data-cancel-request]');
    if (!cancelButton || cancelButton.disabled) return;
    const requestId = cancelButton.dataset.cancelRequest;
    if (!requestId) {
      window.alert('This request is missing its request ID. Refresh the dashboard and try again.');
      return;
    }
    const modal = document.getElementById('request-cancel-modal');
    if (!modal) {
      if (typeof window.confirm === 'function' && window.confirm('Cancel this document request?')) {
        void cancelStudentRequest(requestId, cancelButton);
      }
      return;
    }
    pendingCancelRequestId = requestId;
    const request = snapshot?.requests?.find((item) => String(item.id) === String(requestId));
    const detail = document.getElementById('request-cancel-message');
    if (detail && request?.tracking_code) detail.textContent = `Cancel request ${request.tracking_code}? It will be removed from active processing.`;
    modal.classList.remove('hidden');
    document.getElementById('confirm-request-cancel')?.focus();
  });
  const cancelModal = document.getElementById('request-cancel-modal');
  cancelModal?.addEventListener('click', (event) => {
    if (event.target.closest('[data-dismiss-request-cancel]')) closeCancelRequestModal();
  });
  cancelModal?.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeCancelRequestModal();
  });
  document.getElementById('confirm-request-cancel')?.addEventListener('click', () => {
    if (pendingCancelRequestId) void cancelStudentRequest(pendingCancelRequestId);
  });
}

function closeSuccessModal(event) {
  event?.preventDefault();
  document.getElementById('request-success-modal')?.classList.add('hidden');
}

function showSuccessModal(request) {
  if (!request) return;
  const queued = Boolean(request.queued_for_next_day);
  const status = ['READY_FOR_PICKUP', 'READY_FOR_CLAIM', 'READY FOR CLAIM'].includes(String(request.workflow_stage || '').toUpperCase()) ? 'READY FOR CLAIM'
    : request.workflow_stage === 'RELEASED' ? 'RELEASED'
      : queued ? 'QUEUED FOR NEXT WORKING DAY' : 'FOR PROCESSING';
  const summary = document.getElementById('request-success-summary');
  summary.replaceChildren();
  const rows = [
    ['Document', request.document_name], ['Quantity', request.quantity],
    ['Total fee', new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' }).format(Number(request.computed_total_fee || 0))],
    ['Claiming method', request.claiming_mode === 'REPRESENTATIVE' ? 'Authorized Representative' : 'Claiming Personally'],
  ];
  for (const [label, value] of rows) {
    const row = document.createElement('div');
    row.className = 'success-summary-row';
    const key = document.createElement('strong'); key.textContent = label;
    const detail = document.createElement('span'); detail.textContent = value ?? '—';
    row.append(key, detail); summary.append(row);
  }
  const badge = document.createElement('span');
  badge.className = 'status-badge ' + (queued ? 'status-queued' : ['READY_FOR_PICKUP', 'READY_FOR_CLAIM', 'READY FOR CLAIM'].includes(String(request.workflow_stage || '').toUpperCase()) ? 'status-ready' : 'status-pending');
  badge.textContent = status;
  summary.append(badge);
  document.getElementById('request-success-modal').classList.remove('hidden');
}

function wireSuccessModal() {
  const modal = document.getElementById('request-success-modal');
  modal.addEventListener('click', (event) => {
    if (event.target.closest('[data-close-success-modal]')) closeSuccessModal(event);
    const action = event.target.closest('[data-success-action]');
    if (!action) return;
    event.preventDefault();
    closeSuccessModal();
    switchTab(action.dataset.successAction === 'pickup' ? 'pickup' : 'overview', true);
  });
}

function ensureWizard() {
  if (wizardPromise) return wizardPromise;
  wizardPromise = initWizard({
    getClearances: () => snapshot?.clearances || [],
    getActiveRequest: activeStudentRequest,
    onClearanceEvaluation: evaluateStudentClearance,
    onDraftStarted: () => refreshDashboard(),
    onRequestCreated: async (result) => {
      await refreshDashboard().catch(() => {});
      const requestId = result?.request?.id;
      const request = snapshot?.requests?.find((item) => String(item.id) === String(requestId)) || activeStudentRequest();
      showSuccessModal(request);
      switchTab('overview');
    },
  }).catch((error) => {
    const state = document.getElementById('wizard-state');
    state.className = 'error-state';
    state.textContent = error.message || 'The request form could not be opened.';
  });
  return wizardPromise;
}

function applySnapshot(data) {
  snapshot = data;
  updateRequestEntryVisibility();
  renderDashboard(data);
  renderClearance(data.clearances || [], activeStudentRequest());
  renderPickup(data.requests || []);
  void syncStudentClearanceRecords().catch(() => {});
  const active = activeStudentRequest();
  const doc = active && ((data.documents || data.catalog || []).find((item) => String(item.id) === String(active.document_id))
    || { code: active.document_code || active.document_type, name: active.document_name });
  if (active && doc && !clearanceEvaluatedRequests.has(String(active.id))) void evaluateStudentClearance(active, doc);
  wizardPromise?.then((wizard) => {
    wizard?.refreshClearances();
    wizard?.resumeActiveRequest(activeStudentRequest());
  });
}

function reevaluateActiveClearance() {
  const active = activeStudentRequest();
  if (!active) return Promise.resolve(null);
  const doc = ((snapshot?.documents || snapshot?.catalog || []).find((item) => String(item.id) === String(active.document_id)))
    || { code: active.document_code || active.document_type, name: active.document_name };
  return evaluateStudentClearance(active, doc, { force: true });
}

async function refreshDashboard() {
  if (!snapshot) renderDashboardLoading();
  try {
    const data = await apiRequest('/student/dashboard');
    applySnapshot(data);
    return data;
  } catch (error) {
    if (error.status !== 401) {
      showDashboardError(error);
      showClearanceError(error);
      showPickupError(error);
    }
    throw error;
  }
}

async function syncStudentClearanceRecords() {
  const result = await getStudentClearanceRecords();
  if (!snapshot || !Array.isArray(result?.records)) return result;
  const byRole = new Map((snapshot.clearances || []).map((record) => [record.signatory_role, record]));
  for (const record of result.records) {
    const current = byRole.get(record.signatory_role);
    const currentTime = new Date(current?.updated_at || 0).getTime();
    const recordTime = new Date(record.updated_at || 0).getTime();
    byRole.set(record.signatory_role, current && current.request_id && currentTime > recordTime ? current : record);
  }
  snapshot.clearances = [...byRole.values()];
  snapshot.clearanceProgress = { ...(snapshot.clearanceProgress || {}), cleared: snapshot.clearances.filter((item) => ['CLEARED', 'APPROVED'].includes(String(item.status || '').toUpperCase())).length, total: 7 };
  renderClearance(snapshot.clearances, activeStudentRequest());
  return result;
}

function enterDashboard(user, dashboard, error) {
  if (error) {
    showDashboardError(error);
    showClearanceError(error);
    showPickupError(error);
    return;
  }
  if (dashboard) applySnapshot(dashboard);
  else refreshDashboard().catch(() => {});
  ensureWizard();
}

function startLiveUpdates() {
  updateManilaClock();
  window.setInterval(updateManilaClock, 1000);
  if (refreshTimer) window.clearInterval(refreshTimer);
  refreshTimer = window.setInterval(() => {
    if (!document.getElementById('app-view').classList.contains('hidden')) {
      refreshSharedStore().then(() => refreshDashboard()).catch(() => {});
    }
  }, 60_000);
}

document.addEventListener('DOMContentLoaded', () => {
  // Bind sign-in and registration before dashboard setup. An error in an
  // unrelated dashboard widget must not leave the auth forms unhandled.
  initAuth(enterDashboard);
  initClearance({
    getClearances: () => snapshot?.clearances || [],
    getActiveRequest: activeStudentRequest,
    onProceed: proceedToWizardPayment,
  });
  wireTabs();
  wireSuccessModal();
  setClearanceLoading();
  setPickupLoading();
  startLiveUpdates();
  window.addEventListener('cmdi:student-dashboard-error', (event) => {
    showDashboardError(event.detail);
  });
  window.addEventListener('cmdi:student-sync-request', async () => {
    const button = document.querySelector('[data-pickup-sync]');
    if (button) { button.disabled = true; button.textContent = 'Syncing…'; }
    try { await refreshSharedStore(); await refreshDashboard(); await syncStudentClearanceRecords(); await reevaluateActiveClearance(); }
    catch (error) { showPickupError(error); }
    finally {
      const current = document.querySelector('[data-pickup-sync]');
      if (current) { current.disabled = false; current.textContent = 'Refresh / Sync Status'; }
    }
  });
  const syncVisibleDashboard = () => {
    if (document.visibilityState === 'visible' && !document.getElementById('app-view').classList.contains('hidden')) {
      refreshSharedStore().then(() => refreshDashboard()).catch(() => {});
    }
  };
  window.addEventListener('focus', syncVisibleDashboard);
  document.addEventListener('visibilitychange', syncVisibleDashboard);
  let hydratedStudentId = null;
  // Clear cached views before another account's dashboard is hydrated.
  window.addEventListener('cmdi:student-account-hydrating', (event) => {
    if (hydratedStudentId !== null && String(hydratedStudentId) !== String(event.detail?.user?.id)) resetStudentViews();
    hydratedStudentId = event.detail?.user?.id ?? null;
  });
  window.addEventListener('cmdi:student-logout', () => { hydratedStudentId = null; resetStudentViews(); });
  document.getElementById('sync-store')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await refreshSharedStore();
      await refreshDashboard();
      await syncStudentClearanceRecords();
      await reevaluateActiveClearance();
      button.textContent = 'Synced';
      window.setTimeout(() => { button.textContent = 'Sync'; }, 1500);
    } catch {
      button.textContent = 'Retry';
      window.setTimeout(() => { button.textContent = 'Sync'; }, 2000);
    } finally {
      button.disabled = false;
    }
  });
  switchTab(activeTab);
});
