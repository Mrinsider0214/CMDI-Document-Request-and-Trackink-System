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
    return !['READY_FOR_PICKUP', 'RELEASED'].includes(status);
  }) || null;
}

function updateRequestEntryVisibility() {
  const hasActiveRequest = Number(snapshot?.kpis?.activeRequests ?? (activeStudentRequest() ? 1 : 0)) > 0;
  document.getElementById('tab-request')?.classList.toggle('hidden', hasActiveRequest);
  document.querySelectorAll('[data-open-tab="request"]').forEach((button) => {
    button.classList.toggle('hidden', hasActiveRequest);
  });
}

function switchTab(name, focusButton = false) {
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
  if (name === 'clearance' && snapshot) renderClearance(snapshot.clearances || []);
  if (name === 'pickup' && snapshot) renderPickup(snapshot.requests || []);
  if (name === 'request') ensureWizard();
}

async function proceedToWizardPayment() {
  switchTab('request', true);
  const wizard = await ensureWizard();
  wizard?.goToPayment();
}

function wireTabs() {
  document.querySelectorAll('[data-tab]').forEach((button) => {
    button.addEventListener('click', () => switchTab(button.dataset.tab));
    button.addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const tabs = [...document.querySelectorAll('[data-tab]')];
      const current = tabs.indexOf(button);
      const nextIndex = event.key === 'Home' ? 0
        : event.key === 'End' ? tabs.length - 1
          : (current + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
      switchTab(tabs[nextIndex].dataset.tab, true);
    });
  });
  document.querySelectorAll('[data-open-tab]').forEach((button) => {
    button.addEventListener('click', () => switchTab(button.dataset.openTab, true));
  });
}

function ensureWizard() {
  if (wizardPromise) return wizardPromise;
  wizardPromise = initWizard({
    getClearances: () => snapshot?.clearances || [],
    getActiveRequest: activeStudentRequest,
    onRequestCreated: async () => {
      await refreshDashboard().catch(() => {});
      const wizard = await wizardPromise;
      wizard?.resetDraft();
      const notice = document.getElementById('request-success-notice');
      notice.textContent = 'Your document request has been submitted!';
      notice.classList.remove('hidden');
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
  renderClearance(data.clearances || []);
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
  initClearance({
    getClearances: () => snapshot?.clearances || [],
    onProceed: proceedToWizardPayment,
  });
  wireTabs();
  setClearanceLoading();
  setPickupLoading();
  startLiveUpdates();
  window.addEventListener('cmdi:student-dashboard-error', (event) => {
    showDashboardError(event.detail);
  });
  initAuth(enterDashboard);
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
