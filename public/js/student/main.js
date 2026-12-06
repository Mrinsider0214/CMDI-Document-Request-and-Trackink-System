import { initAuth } from './auth.js';
import { apiRequest, refreshSharedStore } from './api.js';
import {
  renderDashboard, renderDashboardLoading, showDashboardError, updateManilaClock,
} from './dashboard.js';
import {
  initClearance, renderClearance, setClearanceLoading, showClearanceError,
} from './clearance.js';
import { initWizard } from './wizard.js';
import { renderPickup, setPickupLoading, showPickupError } from './pickup.js';

let snapshot = null;
let wizardPromise = null;
let activeTab = 'overview';
let refreshTimer = null;

function activeStudentRequest() {
  return (snapshot?.requests || []).find((request) => {
    const status = String(request.workflow_stage || request.status || '').trim().toUpperCase().replaceAll(' ', '_');
    return Boolean(request.document_id) && !['RELEASED', 'CANCELLED', 'CANCELED'].includes(status);
  }) || null;
}

function resetStudentViews() {
  snapshot = null;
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
    if (!window.confirm('Cancel this document request? Staff will no longer process it, and you can submit a new request afterward.')) return;
    cancelButton.disabled = true;
    cancelButton.textContent = 'Cancelling…';
    apiRequest('/student/requests/' + encodeURIComponent(requestId) + '/cancel', { method: 'POST' })
      .then(async () => {
        await refreshDashboard();
        const wizard = await wizardPromise;
        wizard?.resetDraft();
      })
      .catch((error) => {
        cancelButton.disabled = false;
        cancelButton.textContent = 'Cancel';
        window.alert(error.message || 'The request could not be cancelled.');
      });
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
  wizardPromise?.then((wizard) => {
    wizard?.refreshClearances();
    wizard?.resumeActiveRequest(activeStudentRequest());
  });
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
    try { await refreshSharedStore(); await refreshDashboard(); }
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
