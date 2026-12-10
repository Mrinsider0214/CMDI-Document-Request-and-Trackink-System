import { apiRequest, getToken } from '../api.js';
import { readRegistrarImport } from '../registrarImport.js';
import { bindClearanceActions, clearanceTable, escapeHtml, filterUnresolvedClearances, filterWorkspaceToActiveStudents, formatDate, setNotice, sortRequestsFifo, statusBadge } from '../workspace-ui.js';

export const title = 'Registrar';
export const subtitle = 'Final clearance sign-off, document processing, and claims release.';

const NEXT_STAGE = { SUBMITTED: 'CLEARANCE_CHECK', CLEARANCE_CHECK: 'PAYMENT_VERIFICATION' };
const READY_STAGES = new Set(['READY_FOR_PICKUP', 'READY_FOR_CLAIM', 'READY FOR CLAIM']);
const isReady = (request) => READY_STAGES.has(String(request.workflow_stage || '').toUpperCase());
const FILTERS = [
  ['ALL', 'All'],
  ['PRE_CUTOFF', 'Pre-12:00 NN Cut-Off Batch'],
  ['URGENT', 'Urgent Flagged'],
];

let markReadyDelegateBound = false;
const verifiedClaims = new WeakMap();

function setVerifiedClaim(container, request) {
  if (container && request) verifiedClaims.set(container, request);
}

function getVerifiedClaim(container) {
  return container ? verifiedClaims.get(container) || null : null;
}

function bindMarkReadyDelegate() {
  if (markReadyDelegateBound) return;
  markReadyDelegateBound = true;
  document.addEventListener('click', async (event) => {
    const target = event.target instanceof Element ? event.target : event.target?.parentElement;
    const button = target?.closest('button[data-action="mark-ready-for-claim"]');
    if (!button) return;
    const container = button.closest('#role-workspace');
    const row = button.closest('[data-registrar-row]');
    if (!container || !row) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    await markRequestReady(container, row, button);
  });
}

async function markRequestReady(container, row, button) {
  const requestId = row.dataset.requestId || row.dataset.requestKey || row.dataset.registrarRow;
  const trackingCode = row.dataset.requestTracking || row.querySelector('td strong')?.textContent?.trim();
  const lookupKey = requestId || trackingCode;
  if (!lookupKey) {
    setNotice(container, 'Could not identify this request by ID or tracking number.', 'error');
    return;
  }
  button.disabled = true;
  try {
    await apiRequest('/staff/requests/' + encodeURIComponent(lookupKey), {
      method: 'PATCH',
      body: {
        workflow_stage: 'READY_FOR_CLAIM',
        release_window: row.querySelector('[data-release-window]')?.value || null,
        urgent_flag: Boolean(row.querySelector('[data-urgent-flag]')?.checked),
      },
    });
    await load(container, container.dataset.activeFilter || 'ALL');
    const readyRowExists = [...container.querySelectorAll('[data-view-panel="claims"] [data-ready-request], [data-view-panel="claims"] [data-ready-tracking]')]
      .some((readyRow) => (requestId && [readyRow.dataset.readyRequest, readyRow.dataset.readyKey].includes(requestId))
        || (trackingCode && readyRow.dataset.readyTracking === trackingCode));
    if (!readyRowExists) throw new Error('The request was updated, but no ready claim appeared after refresh. Reload the workspace and verify the request.');
    activateRegistrarView(container, 'claims');
    setNotice(container, 'Marked Ready for Claim — Claim Number and QR Code issued and moved to Claims & Release Counter.', 'success');
  } catch (error) {
    console.warn('Registrar claim issuance failed', { requestId, trackingCode, error });
    if (!container.querySelector('.workspace-alert')) {
      container.insertAdjacentHTML('afterbegin', '<p class="workspace-alert callout callout-danger" role="alert" aria-live="assertive"></p>');
    }
    setNotice(container, error.message || 'The request could not be marked ready for claim.', 'error');
    const currentRow = [...container.querySelectorAll('[data-registrar-row]')]
      .find((candidate) => candidate.dataset.registrarRow === row.dataset.registrarRow);
    const currentButton = currentRow?.querySelector('[data-mark-ready-for-claim]');
    if (currentButton) currentButton.disabled = false;
  }
}

function localHourMinute(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Manila', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return { weekday: values.weekday, minuteOfDay: Number(values.hour) * 60 + Number(values.minute) };
}

function matchesFilter(request, filter) {
  if (filter === 'PRE_CUTOFF') {
    const local = localHourMinute(request.created_at);
    return !request.queued_for_next_day && local && !['Sat', 'Sun'].includes(local.weekday) && local.minuteOfDay <= 12 * 60;
  }
  if (filter === 'PEAK_TOR') return peakSeason && request.document_code === 'TOR';
  if (filter === 'URGENT') return Boolean(Number(request.urgent_flag));
  return true;
}

function renderQueueRows(requests) {
  if (!requests.length) return '<tr><td colspan="10" class="state state-empty">No requests match this filter.</td></tr>';
  return requests.map((request) => {
    const next = NEXT_STAGE[request.workflow_stage];
    const releaseValue = request.release_window || '';
    const urgent = Boolean(Number(request.urgent_flag));
    const requestKey = request.id ?? request.request_id ?? request.requestId ?? request.tracking_number ?? request.trackingNumber ?? request.tracking_code;
    const trackingCode = request.tracking_code ?? request.tracking_number ?? request.trackingNumber ?? '';
    return '<tr data-registrar-row="' + escapeHtml(requestKey) + '" data-request-key="' + escapeHtml(requestKey) + '" data-request-id="' + escapeHtml(request.id ?? request.request_id ?? request.requestId ?? '') + '" data-request-tracking="' + escapeHtml(trackingCode) + '">' +
      '<td class="nowrap"><strong>' + escapeHtml(trackingCode) + '</strong><br>' + statusBadge(request.workflow_stage) + '</td>' +
      '<td><strong>' + escapeHtml(request.full_name) + '</strong><br><span class="account-label">' + escapeHtml(request.school_or_emp_id) + ' · ' + escapeHtml(request.program_level) + '</span></td>' +
      '<td class="wide-cell">' + escapeHtml(request.document_name) + '</td>' +
      '<td class="nowrap">' + escapeHtml(formatDate(request.created_at)) + '</td>' +
      '<td>' + (request.clearance_hold ? statusBadge('HOLD') : request.payment_verified ? statusBadge('FOR PROCESSING') : statusBadge('IN QUEUE')) + '</td>' +
      '<td>' + (urgent ? statusBadge('URGENT') : '—') + '</td>' +
      '<td><select class="compact-select" data-release-window aria-label="Release window for ' + escapeHtml(request.tracking_code) + '"><option value="">Unassigned</option><option value="09:00-11:00"' + (releaseValue === '09:00-11:00' ? ' selected' : '') + '>9–11 AM</option><option value="14:00-16:00"' + (releaseValue === '14:00-16:00' ? ' selected' : '') + '>2–4 PM</option></select></td>' +
      '<td><label class="checkbox-field"><input data-urgent-flag type="checkbox"' + (urgent ? ' checked' : '') + '> Urgent</label></td>' +
      '<td class="cell-actions">' +
        (request.payment_verified && request.clearance_complete && !isReady(request) && request.workflow_stage !== 'RELEASED'
          ? '<button class="button button-primary button-small" type="button" data-action="mark-ready-for-claim" data-mark-ready-for-claim>Mark Ready for Claim</button>'
          : next ? '<button class="button button-primary button-small" type="button" data-advance-stage="' + escapeHtml(next) + '">Advance</button>' : '') +
        '<button class="button button-secondary button-small" type="button" data-save-controls>Save controls</button>' +
      '</td></tr>';
  }).join('');
}

function renderFinalRows(records) {
  return records.map((record) => ({
    ...record,
    clearance_id: record.id,
    program_level: '—',
    signatory_role: 'Registrar',
  }));
}

function render(container, data, activeFilter = 'ALL') {
  const requests = sortRequestsFifo((data.queues?.processing || []).filter((request) => !isReady(request) && request.workflow_stage !== 'RELEASED'));
  const visibleRequests = requests.filter((request) => matchesFilter(request, activeFilter));
  container.innerHTML =
    '<p class="workspace-alert callout hidden" role="status" aria-live="polite"></p>' +
    '<section class="panel"><div class="table-toolbar" role="group" aria-label="Queue filters">' +
      FILTERS.map(([key, label]) => '<button type="button" class="button ' + (activeFilter === key ? 'button-primary' : 'button-secondary') + ' button-small" aria-pressed="' + (activeFilter === key) + '" data-registrar-filter="' + key + '">' + label + '</button>').join('') +
    '</div>' +
    '<div class="panel-header"><div><h2 class="panel-title">Document Processing</h2><p class="panel-description">Prepare documents and manage claim release windows. Documents are printable when ready for claim.</p></div><span class="role-pill">' + visibleRequests.length + ' records</span></div>' +
    '<div class="table-wrap registrar-processing-wrap"><table class="data-table registrar-processing-table"><thead><tr><th scope="col">Tracking / Stage</th><th scope="col">Student</th><th scope="col">Document</th><th scope="col">Submitted</th><th scope="col">Queue</th><th scope="col">Priority</th><th scope="col">Release window</th><th scope="col">Urgency</th><th scope="col">Registrar actions</th></tr></thead><tbody>' + renderQueueRows(visibleRequests) + '</tbody></table></div>' +
    '<div class="panel-body"><div class="queue-summary"><strong>Cut-off:</strong> ' + escapeHtml(data.queueSettings?.cutoff_start || '08:30:00') + '–' + escapeHtml(data.queueSettings?.cutoff_end || '12:00:00') + ' Asia/Manila</div></div></section>';

  container.insertAdjacentHTML('beforeend', '<section class="panel" data-claim-panel><header class="panel-header"><div><h2 class="panel-title">Claims &amp; Release Counter</h2><p class="panel-description">Look up a ready claimant, verify their payment and clearances, prepare the document, then confirm release.</p></div></header><div class="panel-body"><form data-claim-form><label for="claim-code-input">Claim number or tracking / transaction code</label><div class="claim-verify-bar"><input id="claim-code-input" class="claim-search-input" data-claim-input autocomplete="off" placeholder="Type CLM-2026-0001 or CMDI-2026-000001"><button class="button button-primary" type="submit">Verify Claim</button><button class="button button-secondary" type="button" data-camera-scan>Scan with Camera</button></div></form><div data-camera-reader class="hidden"></div><p data-claim-message class="form-message" role="status" aria-live="polite"></p><div data-claim-result></div></div></section>');
  const finalRecords = renderFinalRows(sortRequestsFifo(filterUnresolvedClearances(data.queues?.finalClearanceSignOff || [])));
  container.insertAdjacentHTML('beforeend', '<section class="panel" data-final-clearance-panel><header class="panel-header"><div><h2 class="panel-title">Final Clearance Sign-Off</h2><p class="panel-description">Review and clear FULL and DIPLOMA requests after their applicable prior signatories have signed off. Holds require itemized deficiency remarks.</p></div><span class="role-pill">' + finalRecords.length + ' records</span></header><div class="table-toolbar"><label class="checkbox-field"><input type="checkbox" data-clearance-select-all> Select all eligible sign-offs</label><button class="button button-primary button-small" type="button" data-clearance-bulk>Bulk Final Sign-Off</button></div><div class="table-wrap"><table class="data-table"><thead><tr><th scope="col"><span class="sr-only">Select</span></th><th scope="col">Student</th><th scope="col">ID</th><th scope="col">Level</th><th scope="col">Document Type</th><th scope="col">Status</th><th scope="col">Remarks</th><th scope="col">Updated</th><th scope="col">Actions</th></tr></thead><tbody>' + clearanceTable(finalRecords) + '</tbody></table></div></section>');
  buildRegistrarViews(container, data);
  bindClaimPanel(container);
  bindClearanceActions(container.querySelector('[data-final-clearance-panel]'), {
    templates: ['Pending final Registrar requirement', 'Other deficiency — add details below'],
    reload: () => load(container, container.dataset.activeFilter || 'ALL'),
  });
  bindMarkReadyDelegate();
  if (!container.dataset.registrarBound) {
    container.dataset.registrarBound = 'true';
    container.dataset.activeFilter = activeFilter;
    container.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target : event.target?.parentElement;
      const printButton = target?.closest('[data-print-document]');
      if (printButton) {
        event.preventDefault();
        event.stopImmediatePropagation();
        printDocument(container);
        return;
      }
      const releaseButton = target?.closest('[data-print-release]');
      if (releaseButton) {
        event.preventDefault();
        event.stopImmediatePropagation();
        void releaseDocument(container, releaseButton, event);
      }
    }, true);
    container.addEventListener('click', async (event) => {
      const navButton = event.target.closest('[data-registrar-view]');
      if (navButton) {
        activateRegistrarView(container, navButton.dataset.registrarView);
        if (navButton.dataset.registrarView === 'analytics') void loadRegistrarAnalytics(container);
        return;
      }
      const quickReprint = event.target.closest('[data-quick-reprint]');
      if (quickReprint) { await reprintDocument(container, quickReprint); return; }
      const quickClaim = event.target.closest('[data-quick-claim]');
      if (quickClaim) { const input = container.querySelector('[data-claim-input]'); input.value = quickClaim.dataset.quickClaim; activateRegistrarView(container, 'claims'); container.querySelector('[data-claim-form]').requestSubmit(); return; }
      const reprintAction = event.target.closest('[data-reprint-document]');
      if (reprintAction) { await reprintDocument(container, reprintAction); return; }
      if (event.target.closest('[data-camera-scan]')) { startCameraScan(container); return; }
      const releasedRow = event.target.closest('[data-released-request]');
      if (releasedRow && !event.target.closest('button')) {
        await reprintDocument(container, { dataset: { code: releasedRow.dataset.releasedCode } });
        return;
      }
      const filterButton = event.target.closest('[data-registrar-filter]');
      if (filterButton) {
        container.dataset.activeFilter = filterButton.dataset.registrarFilter;
        await load(container, filterButton.dataset.registrarFilter);
        return;
      }
      const row = event.target.closest('[data-registrar-row]');
      if (!row) return;
      const requestId = row.dataset.requestId || row.dataset.registrarRow;
      const action = event.target.closest('[data-advance-stage], [data-save-controls]');
      if (!action) return;
      const isMarkReady = false;
      const releaseWindow = row.querySelector('[data-release-window]')?.value || null;
      const urgentFlag = Boolean(row.querySelector('[data-urgent-flag]')?.checked);
      const body = { release_window: releaseWindow, urgent_flag: urgentFlag };
      if (action.hasAttribute('data-advance-stage')) body.workflow_stage = action.dataset.advanceStage;
      action.disabled = true;
      try {
        const trackingCode = row.dataset.requestTracking || row.querySelector('td strong')?.textContent?.trim();
        const lookupKey = requestId || trackingCode;
        if (!lookupKey) throw new Error('Could not identify this request by ID or tracking number.');
        await apiRequest('/staff/requests/' + encodeURIComponent(lookupKey), { method: 'PATCH', body });
        await load(container, container.dataset.activeFilter || 'ALL');
        setNotice(container, isMarkReady
          ? 'Marked Ready for Claim — Claim Number and QR Code issued and moved to Claims & Release Counter.'
          : 'Request controls saved.', 'success');
      } catch (error) {
        console.warn('Registrar request action failed', { requestId, action: 'update', error });
        if (!container.querySelector('.workspace-alert')) {
          container.insertAdjacentHTML('afterbegin', '<p class="workspace-alert callout callout-danger" role="alert" aria-live="assertive"></p>');
        }
        setNotice(container, error.message || 'The request could not be updated.', 'error');
        const currentRow = [...container.querySelectorAll('[data-registrar-row]')].find((candidate) => candidate.dataset.registrarRow === requestId);
        const currentAction = currentRow?.querySelector('[data-mark-ready-for-claim], [data-advance-stage], [data-save-controls]');
        if (currentAction) currentAction.disabled = false;
      }
    });
    container.addEventListener('keydown', async (event) => {
      const row = event.target.closest('[data-released-request]');
      if (!row || !['Enter', ' '].includes(event.key)) return;
      event.preventDefault();
      await reprintDocument(container, { dataset: { code: row.dataset.releasedCode } });
    });
    container.addEventListener('submit', (event) => {
      if (event.target.matches('[data-analytics-import-form]')) void importRegistrarHistory(container, event);
    });
    container.addEventListener('change', (event) => {
      if (event.target.matches('[data-analytics-granularity], [data-analytics-document], [data-analytics-source]')) void loadRegistrarAnalytics(container);
    });
  } else {
    container.dataset.activeFilter = activeFilter;
  }
  container.dispatchEvent(new CustomEvent('cmdi:registrar-rendered', { detail: { workspace: data } }));
}

function buildRegistrarViews(container, data) {
  const queuePanel = container.querySelector(':scope > .panel');
  const claimPanel = container.querySelector('[data-claim-panel]');
  const finalPanel = container.querySelector('[data-final-clearance-panel]');
  const allRequests = [...(data.queues?.processing || []), ...(data.queues?.readyForClaim || []), ...(data.queues?.recentlyReleased || [])];
  const uniqueRequests = [...new Map(allRequests.map((request) => [String(request.id), request])).values()];
  const ready = sortRequestsFifo(uniqueRequests.filter(isReady));
  const released = uniqueRequests.filter((request) => request.workflow_stage === 'RELEASED').sort((a, b) => new Date(b.released_at || 0) - new Date(a.released_at || 0)).slice(0, 20);
  const layout = document.createElement('div'); layout.className = 'registrar-layout';
  const processingCount = (data.queues?.processing || []).filter((request) => !isReady(request) && request.workflow_stage !== 'RELEASED').length;
  const finalCount = (data.queues?.finalClearanceSignOff || []).length;
  layout.innerHTML = '<aside class="registrar-sidebar" data-registrar-sidebar><button class="registrar-sidebar-toggle" type="button" data-sidebar-toggle aria-label="Collapse sidebar" aria-expanded="true" title="Collapse sidebar"><span aria-hidden="true">☰</span><span class="sidebar-label">Collapse menu</span></button><nav aria-label="Registrar workspace"><button class="registrar-nav-item" type="button" data-registrar-view="final" title="Final Clearance Sign-Off"><span class="registrar-nav-icon" aria-hidden="true">✓</span><span class="sidebar-label">Final Clearance Sign-Off</span><span class="registrar-count">' + finalCount + '</span></button><button class="registrar-nav-item is-active" type="button" data-registrar-view="processing" title="Document Processing"><span class="registrar-nav-icon" aria-hidden="true">▤</span><span class="sidebar-label">Document Processing</span><span class="registrar-count">' + processingCount + '</span></button><button class="registrar-nav-item" type="button" data-registrar-view="claims" title="Claims & Release Counter"><span class="registrar-nav-icon" aria-hidden="true">▣</span><span class="sidebar-label">Claims &amp; Release Counter</span><span class="registrar-count">' + ready.length + '</span></button><button class="registrar-nav-item" type="button" data-registrar-view="records" title="Records"><span class="registrar-nav-icon" aria-hidden="true">▤</span><span class="sidebar-label">Records</span><span class="registrar-count" data-registrar-record-count>0</span></button></nav></aside><div class="registrar-view-host"><section class="registrar-view" data-view-panel="final"></section><section class="registrar-view" data-view-panel="processing" hidden></section><section class="registrar-view" data-view-panel="claims" hidden></section><section class="registrar-view" data-view-panel="records" hidden></section></div></div>';
  container.append(layout);
  layout.querySelector('nav[aria-label="Registrar workspace"]')?.insertAdjacentHTML('beforeend', '<button class="registrar-nav-item" type="button" data-registrar-view="analytics" title="Analytics &amp; Migration"><span class="registrar-nav-icon" aria-hidden="true">▥</span><span class="sidebar-label">Analytics &amp; Migration</span></button>');
  layout.querySelector('.registrar-view-host')?.insertAdjacentHTML('beforeend', '<section class="registrar-view" data-view-panel="analytics" hidden></section>');
  layout.querySelector('[data-view-panel="final"]').append(finalPanel);
  layout.querySelector('[data-view-panel="processing"]').append(queuePanel);
  const claimsView = layout.querySelector('[data-view-panel="claims"]');
  claimsView.append(claimPanel);
  claimsView.insertAdjacentHTML('afterbegin', quickTransactionList(ready, released));
  renderAnalyticsPanel(layout.querySelector('[data-view-panel="analytics"]'));
  layout.querySelector('[data-sidebar-toggle]').addEventListener('click', () => {
    const collapsed = layout.classList.toggle('is-collapsed');
    const toggle = layout.querySelector('[data-sidebar-toggle]');
    toggle.setAttribute('aria-label', collapsed ? 'Expand sidebar' : 'Collapse sidebar');
    toggle.setAttribute('aria-expanded', String(!collapsed));
    toggle.title = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
  });
  activateRegistrarView(container, container.dataset.registrarView || 'processing');
}

function quickTransactionList(ready, released) {
  const rows = (items, releasedMode = false) => items.length ? items.map((request) => '<tr' + (releasedMode ? ' data-released-request data-released-code="' + escapeHtml(request.claim_code || request.tracking_code) + '" tabindex="0" role="button"' : ' data-ready-request="' + escapeHtml(request.id) + '" data-ready-tracking="' + escapeHtml(request.tracking_code) + '"') + '><td><strong>' + escapeHtml(request.full_name) + '</strong><br><span class="account-label">' + escapeHtml(request.school_or_emp_id) + '</span></td><td>' + escapeHtml(request.document_name) + '</td><td class="nowrap"><strong>' + escapeHtml(request.claim_number || request.claim_code || 'No claim code') + '</strong><br>' + (request.qr_code ? '<img class="pickup-qr-image" width="80" height="80" src="' + escapeHtml(request.qr_code) + '" alt="QR for claim ' + escapeHtml(request.claim_number || request.claim_code) + '"><br>' : '') + '<span class="account-label">' + escapeHtml(request.tracking_code) + '</span></td><td>' + escapeHtml(formatDate(releasedMode ? request.released_at : (request.ready_for_claim_at || request.claim_issued_at || request.created_at))) + '</td><td>' + (releasedMode ? '<button class="button button-secondary button-small" type="button" data-quick-reprint data-code="' + escapeHtml(request.claim_code || request.tracking_code) + '">Reprint</button>' : '<button class="button button-primary button-small" type="button" data-quick-claim="' + escapeHtml(request.claim_number || request.claim_code || request.tracking_code) + '">Verify Claim</button>') + '</td></tr>').join('') : '<tr><td colspan="5" class="state state-empty">No transactions yet.</td></tr>';
  return '<section class="panel registrar-quick-list"><header class="panel-header"><div><h2 class="panel-title">Ready for Claim</h2><p class="panel-description">Claim Number and QR Code are ready for verification and release.</p></div><span class="role-pill">' + ready.length + ' waiting</span></header><div class="table-wrap"><table class="data-table"><thead><tr><th>Student</th><th>Document</th><th>Claim / QR / Tracking</th><th>Ready since</th><th>Action</th></tr></thead><tbody>' + rows(ready) + '</tbody></table></div></section><section class="panel registrar-quick-list"><header class="panel-header"><div><h2 class="panel-title">Recently Released</h2><p class="panel-description">Released transactions remain available for authorized reprints.</p></div><span class="role-pill">' + released.length + ' recent</span></header><div class="table-wrap"><table class="data-table"><thead><tr><th>Student</th><th>Document</th><th>Claim Number</th><th>Released</th><th>Action</th></tr></thead><tbody>' + rows(released, true) + '</tbody></table></div></section>';
}

function renderAnalyticsPanel(panel) {
  panel.innerHTML = '<section class="panel"><header class="panel-header"><div><h2 class="panel-title">Registrar Analytics &amp; Historical Migration</h2><p class="panel-description">Historical imports are stored separately from active requests and release queues.</p></div></header>'
    + '<div class="table-toolbar analytics-controls"><label>Granularity <select data-analytics-granularity><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly" selected>Monthly</option><option value="yearly">Yearly</option></select></label>'
    + '<label>Document Type <select data-analytics-document><option value="ALL">All Documents</option></select></label>'
    + '<label>Data Source <select data-analytics-source><option value="all">All Records</option><option value="migrated">Migrated Archive</option><option value="live">Live Requests</option></select></label></div>'
    + '<div class="registrar-kpi-grid" data-analytics-kpis></div><p class="analytics-meta" data-analytics-meta></p><div class="analytics-chart-wrap"><h3>Transactions over time</h3><div data-analytics-chart><div class="state">Choose filters to load analytics.</div></div></div>'
    + '<h3 class="analytics-table-title">Period Breakdown</h3><div class="table-wrap"><table class="data-table"><thead><tr><th>Period</th><th>Requests</th><th>Documents</th><th>Fees (PHP)</th><th>Delay Rate</th></tr></thead><tbody data-analytics-rows></tbody></table></div></section>'
    + '<section class="panel"><header class="panel-header"><div><h2 class="panel-title">Import Historical Transactions</h2><p class="panel-description">Upload an Excel workbook or CSV. XLSX imports prefer the Full_AY_Transactions worksheet.</p></div></header>'
    + '<form class="panel-body analytics-import-form" data-analytics-import-form><label for="registrar-history-file">Excel or CSV file</label><div class="workspace-toolbar"><input id="registrar-history-file" type="file" accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" required><button class="button button-primary" type="submit">Import Historical Data</button></div><p class="form-message" data-import-message role="status" aria-live="polite"></p></form></section>';
}

async function registrarApi(path, { method = 'GET', body, file } = {}) {
  const token = getToken();
  if (!token || token.startsWith('cmdi-local:')) return apiRequest(path, { method, body });
  const headers = { Authorization: `Bearer ${token}` };
  let payload = body;
  if (file) { payload = new FormData(); payload.append('file', file, file.name); }
  else if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`/api${path}`, { method, headers, body: file ? payload : body === undefined ? undefined : JSON.stringify(body) });
  let result = {};
  try { result = await response.json(); } catch { /* Report the HTTP status below. */ }
  if (!response.ok) throw new Error(result?.error?.message || result?.message || `Request failed (${response.status}).`);
  return result?.data || result;
}

function analyticsChart(series = []) {
  if (!series.length) return '<div class="state state-empty">No transactions match these filters.</div>';
  const width = 780; const height = 250; const left = 48; const right = 12; const top = 14; const bottom = 46;
  const innerWidth = width - left - right; const innerHeight = height - top - bottom;
  const max = Math.max(1, ...series.map((item) => Number(item.transactionsCount) || 0));
  const slot = innerWidth / series.length; const bar = Math.max(3, Math.min(26, slot * .62));
  const bars = series.map((item, index) => {
    const amount = Number(item.transactionsCount) || 0;
    const barHeight = amount / max * innerHeight;
    const x = left + index * slot + (slot - bar) / 2;
    const y = top + innerHeight - barHeight;
    const label = series.length <= 12 || index % Math.ceil(series.length / 12) === 0 ? item.period : '';
    return `<g><title>${escapeHtml(item.period)}: ${amount} requests; ${Number(item.delayedCount) || 0} delayed</title><rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bar.toFixed(1)}" height="${Math.max(1, barHeight).toFixed(1)}" rx="3" fill="#1f6f8b"/><text x="${(x + bar / 2).toFixed(1)}" y="${height - 23}" text-anchor="middle" class="analytics-axis-label">${escapeHtml(label)}</text></g>`;
  }).join('');
  const grid = [0, .5, 1].map((fraction) => {
    const y = top + innerHeight * (1 - fraction);
    return `<line x1="${left}" x2="${width - right}" y1="${y}" y2="${y}" stroke="#dce4eb"/><text x="${left - 8}" y="${y + 4}" text-anchor="end" class="analytics-axis-label">${Math.round(max * fraction)}</text>`;
  }).join('');
  return `<svg class="registrar-analytics-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Requests by period bar chart">${grid}${bars}</svg><p class="chart-legend"><span></span> Requests per period</p>`;
}

function moneyPhp(value) { return Number(value || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }

function renderRegistrarAnalytics(container, data) {
  const summary = data.kpis || data.summary || {};
  container.querySelector('[data-analytics-kpis]').innerHTML = [
    ['Total Requests', Number(summary.totalTransactions || 0).toLocaleString('en-PH')],
    ['Total Documents Requested', Number(summary.totalDocuments || 0).toLocaleString('en-PH')],
    ['Total Fees PHP', `₱${moneyPhp(summary.totalFeesPhp)}`],
    ['Delay Rate', `${Number(summary.delayRatePct || 0).toFixed(2)}%`],
    ['Peak Period', summary.peakPeriod || '—'],
  ].map(([label, value]) => `<article class="registrar-kpi"><span>${label}</span><strong>${escapeHtml(value)}</strong></article>`).join('');
  container.querySelector('[data-analytics-meta]').textContent = `Average bundle size: ${Number(summary.avgBundleSize || 0).toFixed(2)} · Peak period: ${summary.peakPeriod || '—'}`;
  container.querySelector('[data-analytics-chart]').innerHTML = analyticsChart(data.series || []);
  const body = container.querySelector('[data-analytics-rows]');
  const breakdown = data.breakdown || data.series || [];
  body.innerHTML = breakdown.length ? breakdown.map((row) => `<tr><td>${escapeHtml(row.period)}</td><td>${Number(row.transactionsCount || 0).toLocaleString('en-PH')}</td><td>${Number(row.documentsCount || 0).toLocaleString('en-PH')}</td><td>₱${moneyPhp(row.feesPhp)}</td><td>${Number(row.delayRatePct || 0).toFixed(2)}%</td></tr>`).join('')
    : '<tr><td colspan="5" class="state state-empty">No transactions match these filters.</td></tr>';
  const documentSelect = container.querySelector('[data-analytics-document]');
  const previous = documentSelect.value || 'ALL';
  const options = ['<option value="ALL">All Documents</option>', ...(data.documentTypes || []).map((type) => `<option value="${escapeHtml(type)}">${escapeHtml(type)}</option>`), ...Array.from({ length: 15 }, (_, index) => `Doc_${['Certification','Good_Moral','Copy_of_Grades','COR','Certified_True_Copy','TOR_Regular','Form_137','Diploma','Honorable_Dismissal','Request_Letter','CAV_CHED','TOR_Courier','CAV_Internal','Photocopy','Units_Earned'][index]}`).map((key) => `<option value="${key}">${key.replace('Doc_', '').replaceAll('_', ' ')}</option>`)];
  documentSelect.innerHTML = [...new Set(options)].join('');
  if ([...documentSelect.options].some((option) => option.value === previous)) documentSelect.value = previous;
}

async function loadRegistrarAnalytics(container) {
  const panel = container.querySelector('[data-view-panel="analytics"]');
  if (!panel) return;
  const params = new URLSearchParams({
    granularity: panel.querySelector('[data-analytics-granularity]')?.value || 'monthly',
    documentType: panel.querySelector('[data-analytics-document]')?.value || 'ALL',
    source: panel.querySelector('[data-analytics-source]')?.value || 'all',
  });
  panel.querySelector('[data-analytics-chart]').innerHTML = '<div class="state">Loading analytics…</div>';
  try { renderRegistrarAnalytics(panel, await registrarApi(`/registrar/analytics?${params}`)); }
  catch (error) { panel.querySelector('[data-analytics-chart]').innerHTML = `<div class="state state-error" role="alert">${escapeHtml(error.message || 'Analytics could not be loaded.')}</div>`; }
}

async function importRegistrarHistory(container, event) {
  event.preventDefault();
  const form = event.currentTarget;
  const input = form.querySelector('input[type="file"]');
  const message = form.querySelector('[data-import-message]');
  const button = form.querySelector('[type="submit"]');
  const file = input.files?.[0];
  if (!file) { message.textContent = 'Choose an Excel or CSV file to import.'; return; }
  button.disabled = true; message.textContent = 'Reading historical transactions…';
  try {
    let result;
    const token = getToken();
    if (token && !token.startsWith('cmdi-local:')) result = await registrarApi('/registrar/migration/import', { method: 'POST', file });
    else {
      const rows = await readRegistrarImport(file);
      result = await registrarApi('/registrar/migration/import', { method: 'POST', body: { filename: file.name, rows } });
    }
    message.textContent = `Import complete: ${result.inserted || 0} inserted, ${result.updated || 0} updated, ${result.skipped || 0} skipped.`;
    input.value = '';
    await loadRegistrarAnalytics(container);
  } catch (error) { message.textContent = error.message || 'Historical transactions could not be imported.'; }
  finally { button.disabled = false; }
}

function activateRegistrarView(container, name) {
  if (!['final', 'processing', 'claims', 'records', 'analytics'].includes(name)) name = 'processing';
  container.dataset.registrarView = name;
  container.querySelectorAll('[data-view-panel]').forEach((view) => { view.hidden = view.dataset.viewPanel !== name; });
  container.querySelectorAll('[data-registrar-view]').forEach((button) => button.classList.toggle('is-active', button.dataset.registrarView === name));
  if (name === 'claims') container.querySelector('[data-claim-input]')?.focus();
}

async function startCameraScan(container) {
  const reader = container.querySelector('[data-camera-reader]');
  const input = container.querySelector('[data-claim-input]');
  const message = container.querySelector('[data-claim-message]');
  if (!navigator.mediaDevices?.getUserMedia) { message.textContent = 'Camera scanning requires HTTPS and camera permission.'; return; }
  try {
    if ('BarcodeDetector' in window) {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      const video = document.createElement('video'); video.autoplay = true; video.playsInline = true; video.srcObject = stream;
      reader.replaceChildren(video); reader.classList.remove('hidden'); await video.play();
      const detector = new BarcodeDetector({ formats: ['qr_code'] });
      const scan = async () => { if (reader.classList.contains('hidden')) { stream.getTracks().forEach((track) => track.stop()); return; } try { const codes = await detector.detect(video); if (codes[0]) { input.value = codes[0].rawValue; reader.classList.add('hidden'); stream.getTracks().forEach((track) => track.stop()); container.querySelector('[data-claim-form]').requestSubmit(); return; } } catch { /* Wait for the next usable camera frame. */ } requestAnimationFrame(scan); };
      requestAnimationFrame(scan);
    } else {
      if (!window.Html5Qrcode) await new Promise((resolve, reject) => { const script = document.createElement('script'); script.src = 'https://unpkg.com/html5-qrcode'; script.onload = resolve; script.onerror = reject; document.head.append(script); });
      reader.id ||= 'registrar-claim-reader'; reader.classList.remove('hidden');
      const scanner = new Html5Qrcode(reader.id);
      await scanner.start({ facingMode: 'environment' }, { fps: 10, qrbox: 240 }, (decoded) => { input.value = decoded; scanner.stop().finally(() => { reader.classList.add('hidden'); container.querySelector('[data-claim-form]').requestSubmit(); }); });
    }
  } catch (error) { message.textContent = error.message || 'Could not start camera scanner.'; }
}

function bindClaimPanel(container) {
  const form = container.querySelector('[data-claim-form]');
  if (!form || form.dataset.bound) return;
  form.dataset.bound = 'true';
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = form.querySelector('[data-claim-input]');
    const message = container.querySelector('[data-claim-message]');
    const result = container.querySelector('[data-claim-result]');
    message.textContent = 'Checking claim…'; result.replaceChildren();
    try {
      const data = await apiRequest('/staff/claims/verify', { method: 'POST', body: { code: input.value } });
      const request = data.request;
      setVerifiedClaim(container, request);
      container.dataset.claimNumber = request.claim_code || request.claim_number || input.value.trim();
      if (request.workflow_stage === 'RELEASED') {
        result.innerHTML = claimantSummary(request) + '<div class="callout callout-success">Already released ' + escapeHtml(formatDate(request.released_at)) + ' by ' + escapeHtml(request.released_by_name || 'Registrar') + ' · Claimed ' + escapeHtml(request.claim_mode === 'representative' ? 'via Representative' : 'Personally') + '</div>' + printableView(request, request.released_at, request.claim_mode) + '<div class="registrar-actions"><button class="button button-secondary" type="button" data-reprint-document data-code="' + escapeHtml(request.claim_code) + '">Reprint Document</button></div>';
        message.textContent = 'This transaction is already released. Reprint is available for printer issues.';
        return;
      }
      result.innerHTML = claimantSummary(request) + (data.eligible
        ? '<fieldset class="claimant-mode"><legend>Claimant Mode</legend><label><input type="radio" name="claim-mode" value="personal" checked> Claimed Personally</label><label><input type="radio" name="claim-mode" value="representative"> Claimed via Representative</label></fieldset><p data-release-validation class="form-message" role="alert" aria-live="assertive"></p>' + printableView(request, new Date().toISOString(), 'personal') + '<div class="registrar-actions"><button class="button button-primary" type="button" data-print-release data-code="' + escapeHtml(request.claim_code) + '">Print &amp; Mark Released</button></div>'
        : '<div class="callout callout-danger">' + data.blockers.map(escapeHtml).join('<br>') + '</div>');
      message.textContent = data.eligible ? 'Claim verified. Confirm claimant mode and release.' : 'Release blocked until all checks pass.';
    } catch (error) { message.textContent = error.message || 'Claim verification failed.'; }
  });
}

function claimantSummary(request) {
  return '<section class="claimant-summary"><h3>Claimant &amp; Request Summary</h3><dl><div><dt>Student Name</dt><dd>' + escapeHtml(request.full_name) + '</dd></div><div><dt>Student ID</dt><dd>' + escapeHtml(request.school_or_emp_id) + '</dd></div><div><dt>Program / Year Level</dt><dd>' + escapeHtml(request.program_level + ' / ' + (request.year_level || request.strand_or_course || 'Not provided')) + '</dd></div><div><dt>Document Requested</dt><dd>' + escapeHtml(request.document_name) + '</dd></div><div><dt>Purpose</dt><dd>' + escapeHtml(request.purpose || 'Official use') + '</dd></div><div><dt>Tracking Code</dt><dd>' + escapeHtml(request.tracking_code) + '</dd></div><div><dt>Claim Number</dt><dd><strong>' + escapeHtml(request.claim_code) + '</strong></dd></div><div><dt>Payment</dt><dd>' + (request.payment_verified ? 'Verified' : 'Not verified') + '</dd></div><div><dt>Clearance</dt><dd>' + (request.clearance_complete ? 'Complete' : 'Incomplete') + '</dd></div></dl></section>';
}

function documentPreview(request, issueDate, claimMode) {
  const name = escapeHtml(request.full_name), id = escapeHtml(request.school_or_emp_id);
  const program = escapeHtml(request.program_level + ' ' + (request.strand_or_course || ''));
  const purpose = escapeHtml(request.purpose || 'official academic and employment purposes');
  const type = String(request.document_name || '').toLowerCase();
  let body;
  if (/good moral/.test(type)) body = '<p>To Whom It May Concern:</p><p>This is to certify that <strong>' + name + '</strong>, Student ID <strong>' + id + '</strong>, from ' + program + ', is a student of this institution and, based on records available to this Office, is of good moral character.</p><p>Issued upon the student’s request for ' + purpose + '.</p>';
  else if (/enrollment|registration|cor/.test(type)) body = '<p>To Whom It May Concern:</p><p>This certifies that <strong>' + name + '</strong> (Student ID: <strong>' + id + '</strong>), under ' + program + ', is/was duly enrolled at CARD-MRI Development Institute, Inc. for the applicable academic period on record.</p><p>Issued for ' + purpose + '.</p>';
  else if (/transcript|\btor\b/.test(type)) body = '<p>OFFICIAL TRANSCRIPT OF RECORDS</p><p>This official Transcript of Records is issued to <strong>' + name + '</strong>, Student ID <strong>' + id + '</strong>, ' + program + '. Academic entries and grades are those reflected in the official records maintained by the Registrar.</p><p>Issued for ' + purpose + '.</p>';
  else if (/honorable dismissal|transfer credential/.test(type)) body = '<p>To Whom It May Concern:</p><p>This certifies that <strong>' + name + '</strong> (Student ID: <strong>' + id + '</strong>), from ' + program + ', has been issued the requested Honorable Dismissal / Transfer Credential, subject to the official records of the Institute.</p><p>Issued for ' + purpose + '.</p>';
  else if (/certified true copy|\bctc\b/.test(type)) body = '<p>CERTIFICATION</p><p>This is a certified true copy of the document requested by <strong>' + name + '</strong>, Student ID <strong>' + id + '</strong>, ' + program + '. The copy has been compared with the original record on file in the Office of the College Registrar.</p><p>Issued for ' + purpose + '.</p>';
  else body = '<p>To Whom It May Concern:</p><p>This document is issued to <strong>' + name + '</strong> (Student ID: <strong>' + id + '</strong>), ' + program + ', for the requested <strong>' + escapeHtml(request.document_name) + '</strong>.</p><p>Purpose: ' + purpose + '.</p><p>Prepared from official information held by the Office of the College Registrar.</p>';
  return '<article class="official-document" data-official-document><header class="official-header"><strong>CARD-MRI DEVELOPMENT INSTITUTE, INC. (CMDI)</strong><span>Purok 5, Brgy. Tranca, Bay, Laguna</span><span>Office of the College Registrar</span></header><h2>' + escapeHtml(request.document_name) + '</h2><div class="official-body">' + body + '</div><div class="registrar-signatory"><strong>REGISTRAR</strong><span>College Registrar</span><span>CARD-MRI Development Institute, Inc.</span></div><footer class="document-verification"><span>Tracking Code: ' + escapeHtml(request.tracking_code) + '</span><span>Claim Number: ' + escapeHtml(request.claim_code) + '</span><span>Issue Date: ' + escapeHtml(formatDate(issueDate)) + '</span><span>Claimant Mode: ' + escapeHtml(claimMode === 'representative' ? 'Representative' : 'Personal') + '</span></footer></article>';
}

function printDocument(container) {
  const preview = container.querySelector('[data-printable-view] [data-official-document]');
  if (!preview) {
    const message = container?.querySelector('[data-claim-message]');
    if (message) message.textContent = 'Open a verified or released document before printing.';
    return;
  }
  // Printing is presentation only: do not submit, reload, or rebuild the counter.
  document.body.classList.add('print-cmdi-document');
  const cleanup = () => {
    document.body.classList.remove('print-cmdi-document');
    window.removeEventListener('afterprint', cleanup);
  };
  window.addEventListener('afterprint', cleanup, { once: true });
  window.print();
  // Some browsers do not emit afterprint (for example when printing is canceled).
  window.setTimeout(cleanup, 30000);
}

function printableView(request, issuedAt, claimMode) {
  return '<section class="printable-view" data-printable-view><div class="printable-toolbar"><strong>Printable Document</strong><button class="button button-primary" type="button" data-print-document>Print / Save PDF</button></div>' +
    documentPreview(request, issuedAt, claimMode) + '</section>';
}

async function releaseDocument(container, button, event) {
  event?.preventDefault();
  event?.stopPropagation();
  const mode = container.querySelector('input[name="claim-mode"]:checked')?.value;
  const validation = container.querySelector('[data-release-validation]');
  if (!mode) { if (validation) validation.textContent = 'Choose whether the document was claimed personally or by an authorized representative.'; return; }
  const claim = getVerifiedClaim(container);
  if (!claim || String(claim.claim_code || '') !== String(button.dataset.code || '')) {
    if (validation) validation.textContent = 'Verify this claim again before releasing the document.';
    return;
  }
  if (mode === 'representative' && !(claim.auth_letter_ref && claim.rep_id_ref && claim.student_id_ref)) {
    if (validation) validation.textContent = 'Representative release requires the authorization letter, representative ID, and student ID on the request.';
    return;
  }
  if (validation) validation.textContent = '';
  // Print inside the original click gesture before the asynchronous release save.
  const issuedAtForPrint = new Date().toISOString();
  const existingPreview = container.querySelector('[data-claim-result] [data-printable-view]');
  if (existingPreview) existingPreview.outerHTML = printableView(claim, issuedAtForPrint, mode);
  printDocument(container);
  button.disabled = true;
  try {
    const { request, issuedAt } = await apiRequest('/staff/claims/release', { method: 'POST', body: { code: button.dataset.code, claim_mode: mode } });
    if (request?.workflow_stage !== 'RELEASED' || request?.status !== 'RELEASED' || !request.released_at || !issuedAt) {
      throw new Error('The release service did not confirm RELEASED status and a release timestamp.');
    }
    setVerifiedClaim(container, request);
    container.dataset.claimNumber = request.claim_code || button.dataset.code;
    container.dataset.registrarView = 'claims';
    // Refresh the queue so the request moves from Ready for Claim to Recently Released.
    const scrollX = window.scrollX, scrollY = window.scrollY;
    const refreshed = await load(container, container.dataset.activeFilter || 'ALL');
    requestAnimationFrame(() => window.scrollTo(scrollX, scrollY));
    if (!refreshed) {
      const message = container.querySelector('[data-claim-message]');
      if (message) message.textContent = 'Release was saved, but the counter could not refresh. Reload the workspace to update the lists.';
      return;
    }
    activateRegistrarView(container, 'claims');
    const readyRows = container.querySelectorAll('[data-view-panel="claims"] [data-ready-request], [data-view-panel="claims"] [data-ready-tracking]');
    const releasedRows = container.querySelectorAll('[data-view-panel="claims"] [data-released-request]');
    const wasRemovedFromReady = ![...readyRows].some((row) => row.dataset.readyRequest === String(request.id)
      || row.dataset.readyTracking === request.tracking_code);
    const wasAddedToReleased = [...releasedRows].some((row) => row.dataset.releasedCode === String(request.claim_code || request.tracking_code));
    const refreshedResult = container.querySelector('[data-claim-result]');
    refreshedResult.innerHTML = claimantSummary(request) + '<div class="callout callout-success">Release saved ' + escapeHtml(formatDate(issuedAt)) + ' · ' + escapeHtml(mode === 'representative' ? 'Claimed via Representative' : 'Claimed Personally') + '</div>' + printableView(request, issuedAt, mode) + '<div class="registrar-actions"><button class="button button-secondary" type="button" data-reprint-document data-code="' + escapeHtml(request.claim_code) + '">Reprint Document</button></div>';
    container.querySelector('[data-claim-message]').textContent = wasRemovedFromReady && wasAddedToReleased
      ? 'Release saved. Status: RELEASED. The request was removed from Ready for Claim and added to Recently Released.'
      : 'Release saved as RELEASED, but the refreshed lists did not confirm the queue move. Reload the workspace and verify the request.';
  } catch (error) {
    const message = container.querySelector('[data-claim-message]');
    if (message) message.textContent = error.message || 'Release failed.';
    if (validation) validation.textContent = error.message || 'Release failed. The request was not confirmed as released.';
    button.disabled = false;
  }
}

async function reprintDocument(container, button) {
  button.disabled = true;
  try {
    const { request, issuedAt } = await apiRequest('/staff/claims/reprint', { method: 'POST', body: { code: button.dataset.code || button.dataset.quickReprint } });
    setVerifiedClaim(container, request);
    container.dataset.claimNumber = request.claim_code || '';
    const result = container.querySelector('[data-claim-result]');
    result.innerHTML = claimantSummary(request) + '<div class="callout callout-success">Released ' + escapeHtml(formatDate(issuedAt)) + ' · ' + escapeHtml(request.claim_mode === 'representative' ? 'Claimed via Representative' : 'Claimed Personally') + '</div>' + printableView(request, issuedAt, request.claim_mode) + '<div class="registrar-actions"><button class="button button-secondary" type="button" data-reprint-document data-code="' + escapeHtml(request.claim_code) + '">Reprint Document</button></div>';
    printDocument(container);
  } catch (error) { container.querySelector('[data-claim-message]').textContent = error.message || 'Could not reprint document.'; button.disabled = false; }
}

async function load(container, filter) {
  try {
    const claimNumber = container.dataset.claimNumber || container.querySelector('[data-claim-input]')?.value || '';
    const data = await apiRequest('/staff/workspace');
    if (data.role !== 'Registrar') throw new Error('This queue is not assigned to the signed-in role.');
    render(container, await filterWorkspaceToActiveStudents(data), filter || 'ALL');
    const claimInput = container.querySelector('[data-claim-input]');
    if (claimInput && claimNumber) claimInput.value = claimNumber;
    return true;
  } catch (error) {
    container.innerHTML = '<div class="panel"><div class="state state-error" role="alert">' + escapeHtml(error.message || 'Registrar queue could not be loaded.') + '</div></div>';
    return false;
  }
}

export function mount(container, workspace) {
  if (workspace.role !== 'Registrar') throw new Error('Registrar workspace role mismatch.');
  render(container, workspace, 'ALL');
}
