import { apiRequest } from '../api.js';
import { bindClearanceActions, clearanceTable, escapeHtml, formatDate, setNotice, statusBadge } from '../workspace-ui.js';

export const title = 'Registrar';
export const subtitle = 'Approval queue and document claims counter.';

const NEXT_STAGE = {
  SUBMITTED: 'CLEARANCE_CHECK',
  CLEARANCE_CHECK: 'PAYMENT_VERIFICATION',
  PAYMENT_VERIFICATION: 'PROCESSING',
  PROCESSING: 'READY_FOR_PICKUP',
};
const FILTERS = [
  ['ALL', 'All'],
  ['ONE_DAY', '1-Day Release Window · 9–11 AM / 2–4 PM'],
  ['PRE_CUTOFF', 'Pre-12:00 NN Cut-Off Batch'],
  ['PEAK_TOR', 'Peak-Season TOR · 16–60 Days'],
  ['URGENT', 'Urgent Flagged'],
  ['FINAL_CLEARANCE', 'Final Clearance Sign-Off'],
];

function localHourMinute(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Manila', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return { weekday: values.weekday, minuteOfDay: Number(values.hour) * 60 + Number(values.minute) };
}

function matchesFilter(request, filter, peakSeason) {
  if (filter === 'ONE_DAY') return /1 working day|same day/i.test(request.processing_days_label || '');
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
    return '<tr data-registrar-row="' + escapeHtml(request.id) + '">' +
      '<td class="nowrap"><strong>' + escapeHtml(request.tracking_code) + '</strong><br>' + statusBadge(request.workflow_stage) + '</td>' +
      '<td><strong>' + escapeHtml(request.full_name) + '</strong><br><span class="account-label">' + escapeHtml(request.school_or_emp_id) + ' · ' + escapeHtml(request.program_level) + '</span></td>' +
      '<td class="wide-cell">' + escapeHtml(request.document_name) + '<br><span class="account-label">' + escapeHtml(request.processing_days_label) + '</span></td>' +
      '<td class="nowrap">' + escapeHtml(formatDate(request.created_at)) + '</td>' +
      '<td>' + (request.queued_for_next_day ? statusBadge('HOLD') : statusBadge('CLEARED')) + '</td>' +
      '<td>' + (urgent ? statusBadge('URGENT') : '—') + '</td>' +
      '<td><select class="compact-select" data-release-window aria-label="Release window for ' + escapeHtml(request.tracking_code) + '"><option value="">Unassigned</option><option value="09:00-11:00"' + (releaseValue === '09:00-11:00' ? ' selected' : '') + '>9–11 AM</option><option value="14:00-16:00"' + (releaseValue === '14:00-16:00' ? ' selected' : '') + '>2–4 PM</option></select></td>' +
      '<td><label class="checkbox-field"><input data-urgent-flag type="checkbox"' + (urgent ? ' checked' : '') + '> Urgent</label></td>' +
      '<td class="cell-actions">' +
        (next ? '<button class="button button-primary button-small" type="button" data-advance-stage="' + escapeHtml(next) + '">' + (next === 'READY_FOR_PICKUP' ? 'Ready for Claim' : 'Advance') + '</button>' : '<span class="account-label">Ready for Claim</span>') +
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
  const requests = (data.queues?.processing || []).filter((request) => !['READY_FOR_PICKUP', 'RELEASED'].includes(request.workflow_stage));
  const finalRecords = renderFinalRows(data.queues?.finalClearanceSignOff || []);
  const peakSeason = Number(data.queueSettings?.peak_season_tor || 0) === 1;
  const visibleRequests = requests.filter((request) => matchesFilter(request, activeFilter, peakSeason));
  const finalMode = activeFilter === 'FINAL_CLEARANCE';
  container.innerHTML =
    '<p class="workspace-alert callout hidden" role="status" aria-live="polite"></p>' +
    '<section class="panel"><div class="table-toolbar" role="group" aria-label="Queue filters">' +
      FILTERS.map(([key, label]) => '<button type="button" class="button ' + (activeFilter === key ? 'button-primary' : 'button-secondary') + ' button-small" aria-pressed="' + (activeFilter === key) + '" data-registrar-filter="' + key + '">' + label + '</button>').join('') +
    '</div>' +
    '<div class="panel-header"><div><h2 class="panel-title">' + (finalMode ? 'Final clearance sign-off' : 'Master SLA processing queue') + '</h2><p class="panel-description">' +
      (finalMode ? 'The other six signatories must be cleared before the Registrar can sign off.' :
        'Advance one workflow stage at a time. Pickup authorization requires verified payment and a release window.') +
    '</p></div><span class="role-pill">' + (finalMode ? finalRecords.length : visibleRequests.length) + ' records</span></div>' +
    (finalMode
      ? '<div class="table-toolbar"><label class="checkbox-field"><input type="checkbox" data-clearance-select-all> Select all eligible sign-offs</label><button class="button button-primary button-small" type="button" data-clearance-bulk>Bulk Final Sign-Off</button></div><div class="table-wrap"><table class="data-table"><thead><tr><th scope="col"><span class="sr-only">Select</span></th><th scope="col">Student</th><th scope="col">ID</th><th scope="col">Level</th><th scope="col">Status</th><th scope="col">Remarks</th><th scope="col">Updated</th><th scope="col">Actions</th></tr></thead><tbody>' + clearanceTable(finalRecords) + '</tbody></table></div>'
      : '<div class="table-wrap"><table class="data-table"><thead><tr><th scope="col">Tracking / Stage</th><th scope="col">Student</th><th scope="col">Document / SLA</th><th scope="col">Submitted</th><th scope="col">Queue</th><th scope="col">Priority</th><th scope="col">Release window</th><th scope="col">Urgency</th><th scope="col">Registrar actions</th></tr></thead><tbody>' + renderQueueRows(visibleRequests) + '</tbody></table></div>') +
    '<div class="panel-body"><div class="queue-summary"><strong>Peak-season TOR:</strong> ' + (peakSeason ? '16–60 working days' : 'off · 15 working days') +
    '<strong>Cut-off:</strong> ' + escapeHtml(data.queueSettings?.cutoff_start || '08:30:00') + '–' + escapeHtml(data.queueSettings?.cutoff_end || '12:00:00') + ' Asia/Manila</div></div></section>';

  container.insertAdjacentHTML('beforeend', '<section class="panel" data-claim-panel><header class="panel-header"><div><h2 class="panel-title">Claims &amp; Release Counter</h2><p class="panel-description">Look up a ready claimant, verify their payment and clearances, prepare the document, then confirm release.</p></div></header><div class="panel-body"><form data-claim-form><label for="claim-code-input">Claim number or tracking / transaction code</label><div class="claim-verify-bar"><input id="claim-code-input" class="claim-search-input" data-claim-input autocomplete="off" placeholder="Type CLM-2026-0001 or CMDI-2026-000001"><button class="button button-primary" type="submit">Verify Claim</button><button class="button button-secondary" type="button" data-camera-scan>Scan with Camera</button></div></form><div data-camera-reader class="hidden"></div><p data-claim-message class="form-message" role="status" aria-live="polite"></p><div data-claim-result></div></div></section>');
  buildRegistrarViews(container, data);
  bindClaimPanel(container);
  if (finalMode) {
    bindClearanceActions(container, {
      templates: ['Pending final Registrar requirement', 'Other deficiency — add details below'],
      reload: () => load(container, activeFilter),
    });
  }
  if (!container.dataset.registrarBound) {
    container.dataset.registrarBound = 'true';
    container.dataset.activeFilter = activeFilter;
    container.addEventListener('click', async (event) => {
      const navButton = event.target.closest('[data-registrar-view]');
      if (navButton) { activateRegistrarView(container, navButton.dataset.registrarView); return; }
      const quickReprint = event.target.closest('[data-quick-reprint]');
      if (quickReprint) { await reprintDocument(container, quickReprint); return; }
      const quickClaim = event.target.closest('[data-quick-claim]');
      if (quickClaim) { const input = container.querySelector('[data-claim-input]'); input.value = quickClaim.dataset.quickClaim; activateRegistrarView(container, 'claims'); container.querySelector('[data-claim-form]').requestSubmit(); return; }
      const printButton = event.target.closest('[data-print-document]');
      if (printButton) { printDocument(container); return; }
      const releaseAction = event.target.closest('[data-release-document]');
      if (releaseAction) { await releaseDocument(container, releaseAction, false); return; }
      const printReleaseAction = event.target.closest('[data-print-release]');
      if (printReleaseAction) { await releaseDocument(container, printReleaseAction, true); return; }
      const reprintAction = event.target.closest('[data-reprint-document]');
      if (reprintAction) { await reprintDocument(container, reprintAction); return; }
      if (event.target.closest('[data-camera-scan]')) { startCameraScan(container); return; }
      const releaseButton = event.target.closest('[data-release-document], [data-print-release], [data-reprint-document]');
      if (releaseButton) { if (releaseButton.hasAttribute('data-reprint-document')) await reprintDocument(container, releaseButton); else await releaseDocument(container, releaseButton, releaseButton.hasAttribute('data-print-release')); return; }
      const filterButton = event.target.closest('[data-registrar-filter]');
      if (filterButton) {
        container.dataset.activeFilter = filterButton.dataset.registrarFilter;
        await load(container, filterButton.dataset.registrarFilter);
        return;
      }
      const row = event.target.closest('[data-registrar-row]');
      if (!row) return;
      const requestId = row.dataset.registrarRow;
      const action = event.target.closest('[data-advance-stage], [data-save-controls]');
      if (!action) return;
      const releaseWindow = row.querySelector('[data-release-window]').value || null;
      const urgentFlag = row.querySelector('[data-urgent-flag]').checked;
      const body = { release_window: releaseWindow, urgent_flag: urgentFlag };
      if (action.hasAttribute('data-advance-stage')) body.workflow_stage = action.dataset.advanceStage;
      action.disabled = true;
      try {
        await apiRequest('/staff/requests/' + encodeURIComponent(requestId), { method: 'PATCH', body });
        setNotice(container, body.workflow_stage === 'READY_FOR_PICKUP' ? 'Claim number and QR issued. Request is Ready for Claim.' : 'Request controls saved.', 'success');
        await load(container, container.dataset.activeFilter || 'ALL');
      } catch (error) {
        setNotice(container, error.message || 'The request could not be updated.', 'error');
        action.disabled = false;
      }
    });
  } else {
    container.dataset.activeFilter = activeFilter;
  }
}

function buildRegistrarViews(container, data) {
  const queuePanel = container.querySelector(':scope > .panel');
  const claimPanel = container.querySelector('[data-claim-panel]');
  const ready = data.queues?.readyForClaim || (data.queues?.processing || []).filter((request) => request.workflow_stage === 'READY_FOR_PICKUP');
  const released = data.queues?.recentlyReleased || (data.queues?.processing || []).filter((request) => request.workflow_stage === 'RELEASED').slice(0, 20);
  const layout = document.createElement('div'); layout.className = 'registrar-layout';
  layout.innerHTML = '<aside class="registrar-sidebar" data-registrar-sidebar><button class="registrar-sidebar-toggle" type="button" data-sidebar-toggle aria-label="Collapse sidebar" title="Collapse sidebar"><span aria-hidden="true">☰</span><span class="sidebar-label">Collapse menu</span></button><nav aria-label="Registrar workspace"><button class="registrar-nav-item is-active" type="button" data-registrar-view="approval" title="Approval & Processing Queue"><span class="registrar-nav-icon" aria-hidden="true">▤</span><span class="sidebar-label">Approval &amp; Processing Queue</span><span class="registrar-count">' + (data.queues?.processing || []).filter((request) => !['READY_FOR_PICKUP', 'RELEASED'].includes(request.workflow_stage)).length + '</span></button><button class="registrar-nav-item" type="button" data-registrar-view="claims" title="Claims & Release Counter"><span class="registrar-nav-icon" aria-hidden="true">▣</span><span class="sidebar-label">Claims &amp; Release Counter</span><span class="registrar-count">' + ready.length + '</span></button></nav></aside><div class="registrar-view-host"><section class="registrar-view" data-view-panel="approval"></section><section class="registrar-view" data-view-panel="claims" hidden></section></div></div>';
  container.append(layout);
  const views = layout.querySelectorAll('[data-view-panel]');
  views[0].append(queuePanel); views[1].append(claimPanel);
  views[1].insertAdjacentHTML('afterbegin', quickTransactionList(ready, released));
  layout.querySelector('[data-sidebar-toggle]').addEventListener('click', () => {
    const collapsed = layout.classList.toggle('is-collapsed');
    layout.querySelector('[data-sidebar-toggle]').setAttribute('aria-label', collapsed ? 'Expand sidebar' : 'Collapse sidebar');
  });
  if (container.dataset.registrarView === 'claims') activateRegistrarView(container, 'claims');
}

function quickTransactionList(ready, released) {
  const rows = (items, releasedMode = false) => items.length ? items.map((request) => '<tr><td><strong>' + escapeHtml(request.full_name) + '</strong><br><span class="account-label">' + escapeHtml(request.school_or_emp_id) + '</span></td><td>' + escapeHtml(request.document_name) + '</td><td class="nowrap">' + escapeHtml(request.claim_code || 'No claim code') + '<br><span class="account-label">' + escapeHtml(request.tracking_code) + '</span></td><td>' + escapeHtml(releasedMode ? formatDate(request.released_at) : formatDate(request.created_at)) + '</td><td><button class="button button-secondary button-small" type="button" data-quick-claim="' + escapeHtml(request.claim_code || request.tracking_code) + '">' + (releasedMode ? 'Reprint' : 'Open claimant') + '</button></td></tr>').join('') : '<tr><td colspan="5" class="state state-empty">No transactions yet.</td></tr>';
  return '<section class="panel registrar-quick-list"><header class="panel-header"><div><h2 class="panel-title">Ready for Claim</h2><p class="panel-description">Select a waiting claimant to verify and prepare the document.</p></div><span class="role-pill">' + ready.length + ' waiting</span></header><div class="table-wrap"><table class="data-table"><thead><tr><th>Student</th><th>Document</th><th>Claim / Tracking</th><th>Ready since</th><th>Action</th></tr></thead><tbody>' + rows(ready) + '</tbody></table></div></section><section class="panel registrar-quick-list"><header class="panel-header"><div><h2 class="panel-title">Recently Released</h2><p class="panel-description">Released transactions remain available for authorized reprints.</p></div><span class="role-pill">' + released.length + ' recent</span></header><div class="table-wrap"><table class="data-table"><thead><tr><th>Student</th><th>Document</th><th>Claim / Tracking</th><th>Released</th><th>Action</th></tr></thead><tbody>' + rows(released, true) + '</tbody></table></div></section>';
}

function activateRegistrarView(container, name) {
  container.dataset.registrarView = name;
  container.querySelectorAll('[data-view-panel]').forEach((view) => { view.hidden = view.dataset.viewPanel !== name; });
  container.querySelectorAll('[data-registrar-view]').forEach((button) => button.classList.toggle('is-active', button.dataset.registrarView === name));
  if (name === 'claims') container.querySelector('[data-claim-input]')?.focus();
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
      result.innerHTML = '<section class="callout"><h3>' + escapeHtml(request.full_name) + '</h3><p>' + escapeHtml(request.school_or_emp_id) + ' · ' + escapeHtml(request.program_level) + '</p><p><strong>' + escapeHtml(request.document_name) + '</strong></p><p>Tracking: ' + escapeHtml(request.tracking_code) + '</p><p>Claim: <strong>' + escapeHtml(request.claim_code || 'Not issued') + '</strong></p><p>Payment: ' + (request.payment_verified ? 'Verified' : 'Unverified') + ' · Clearance: ' + (request.clearance_complete ? 'Complete' : 'Incomplete') + '</p>' + (data.blockers.length ? '<p>' + data.blockers.map(escapeHtml).join('<br>') + '</p>' : '<button class="button button-primary" type="button" data-generate-release data-code="' + escapeHtml(request.claim_code) + '">Generate &amp; Release Document</button>') + '</section>';
      message.textContent = data.eligible ? 'Claim verified. Eligible for release.' : 'Release blocked: ' + data.blockers.join(' ');
    } catch (error) { message.textContent = error.message || 'Claim verification failed.'; }
  });
}

async function generateAndRelease(container, button) {
  button.disabled = true;
  const message = container.querySelector('[data-claim-message]');
  const win = window.open('', '_blank');
  if (!win) { message.textContent = 'Allow pop-ups before releasing the document.'; button.disabled = false; return; }
  try {
    const { request, issuedAt } = await apiRequest('/staff/claims/release', { method: 'POST', body: { code: button.dataset.code } });
    const safe = (value) => escapeHtml(value);
    win.document.write('<!doctype html><html><head><meta charset="utf-8"><title>CMDI Official Document</title><style>body{font:16px Arial,sans-serif;color:#172033;max-width:850px;margin:2rem auto;padding:1rem}header{text-align:center;border-bottom:3px double #172033;padding-bottom:1rem}.mark{font-size:1.5rem;font-weight:bold}h1{text-align:center;margin-top:2rem}table{width:100%;border-collapse:collapse;margin:2rem 0}th,td{text-align:left;padding:.7rem;border:1px solid #9aa4b2}.sign{margin:5rem 0 0 auto;width:16rem;text-align:center;border-top:1px solid #172033;padding-top:.5rem}.print{padding:.7rem 1rem;margin-bottom:1rem}@media print{.print{display:none}body{margin:0}}</style></head><body><button class="print" onclick="window.print()">Print / Save as PDF</button><header><div class="mark">CARD-MRI DEVELOPMENT INSTITUTE, INC.</div><div>Registrar’s Office</div></header><h1>' + safe(request.document_name) + '</h1><p>This certifies the issuance of the requested document to:</p><table><tr><th>Student</th><td>' + safe(request.full_name) + '</td></tr><tr><th>Student ID</th><td>' + safe(request.school_or_emp_id) + '</td></tr><tr><th>Program</th><td>' + safe(request.program_level + ' · ' + (request.strand_or_course || '')) + '</td></tr><tr><th>Document</th><td>' + safe(request.document_name) + '</td></tr><tr><th>Tracking Code</th><td>' + safe(request.tracking_code) + '</td></tr><tr><th>Claim Number</th><td>' + safe(request.claim_code) + '</td></tr><tr><th>Issue Date</th><td>' + safe(new Intl.DateTimeFormat('en-PH', { dateStyle: 'long', timeZone: 'Asia/Manila' }).format(new Date(issuedAt))) + '</td></tr></table><div class="sign"><strong>REGISTRAR</strong><br>Authorized Signatory<br>CARD-MRI Development Institute, Inc.</div></body></html>');
    win.document.close(); message.textContent = 'Document released and logged. Use Print / Save as PDF in the preview.';
    await load(container, container.dataset.activeFilter || 'ALL');
  } catch (error) { win.close(); message.textContent = error.message || 'Release failed.'; button.disabled = false; }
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
      if (request.workflow_stage === 'RELEASED') {
        result.innerHTML = claimantSummary(request) + '<div class="callout callout-success">Already released ' + escapeHtml(formatDate(request.released_at)) + ' by ' + escapeHtml(request.released_by_name || 'Registrar') + ' · Claimed ' + escapeHtml(request.claim_mode === 'representative' ? 'via Representative' : 'Personally') + '</div>' + documentPreview(request, request.released_at, request.claim_mode) + '<div class="registrar-actions"><button class="button button-secondary" type="button" data-reprint-document data-code="' + escapeHtml(request.claim_code) + '">Reprint Document</button></div>';
        message.textContent = 'This transaction is already released. Reprint is available for printer issues.';
        return;
      }
      result.innerHTML = claimantSummary(request) + (data.eligible
        ? '<fieldset class="claimant-mode"><legend>Claimant Mode</legend><label><input type="radio" name="claim-mode" value="personal" checked> Claimed Personally</label><label><input type="radio" name="claim-mode" value="representative"> Claimed via Representative</label></fieldset>' + documentPreview(request, new Date().toISOString(), 'personal') + '<div class="registrar-actions"><button class="button button-secondary" type="button" data-print-document>Print Document</button><button class="button button-primary" type="button" data-release-document data-code="' + escapeHtml(request.claim_code) + '">Confirm &amp; Mark Released</button><button class="button button-primary" type="button" data-print-release data-code="' + escapeHtml(request.claim_code) + '">Print &amp; Mark Released</button></div>'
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

function printDocument() {
  document.body.classList.add('print-cmdi-document');
  window.print();
  window.setTimeout(() => document.body.classList.remove('print-cmdi-document'), 500);
}

async function releaseDocument(container, button, printFirst = false) {
  button.disabled = true;
  try {
    const mode = container.querySelector('input[name="claim-mode"]:checked')?.value || 'personal';
    const { request, issuedAt } = await apiRequest('/staff/claims/release', { method: 'POST', body: { code: button.dataset.code, claim_mode: mode } });
    const result = container.querySelector('[data-claim-result]');
    result.innerHTML = claimantSummary(request) + '<div class="callout callout-success">Release saved ' + escapeHtml(formatDate(issuedAt)) + ' · ' + escapeHtml(mode === 'representative' ? 'Claimed via Representative' : 'Claimed Personally') + '</div>' + documentPreview(request, issuedAt, mode) + '<div class="registrar-actions"><button class="button button-secondary" type="button" data-print-document>Print Document</button><button class="button button-secondary" type="button" data-reprint-document data-code="' + escapeHtml(request.claim_code) + '">Reprint Document</button></div>';
    container.querySelector('[data-claim-message]').textContent = 'Request marked RELEASED and recorded in the audit log.';
    if (printFirst) printDocument();
    await load(container, container.dataset.activeFilter || 'ALL');
    activateRegistrarView(container, 'claims');
    const refreshedResult = container.querySelector('[data-claim-result]');
    refreshedResult.innerHTML = claimantSummary(request) + '<div class="callout callout-success">Release saved ' + escapeHtml(formatDate(issuedAt)) + ' · ' + escapeHtml(mode === 'representative' ? 'Claimed via Representative' : 'Claimed Personally') + '</div>' + documentPreview(request, issuedAt, mode) + '<div class="registrar-actions"><button class="button button-secondary" type="button" data-print-document>Print Document</button><button class="button button-secondary" type="button" data-reprint-document data-code="' + escapeHtml(request.claim_code) + '">Reprint Document</button></div>';
    container.querySelector('[data-claim-message]').textContent = 'Request marked RELEASED and recorded in the audit log.';
  } catch (error) { container.querySelector('[data-claim-message]').textContent = error.message || 'Release failed.'; button.disabled = false; }
}

async function reprintDocument(container, button) {
  button.disabled = true;
  try {
    const { request, issuedAt } = await apiRequest('/staff/claims/reprint', { method: 'POST', body: { code: button.dataset.code || button.dataset.quickReprint } });
    const result = container.querySelector('[data-claim-result]');
    result.innerHTML = claimantSummary(request) + '<div class="callout callout-success">Released ' + escapeHtml(formatDate(issuedAt)) + ' · ' + escapeHtml(request.claim_mode === 'representative' ? 'Claimed via Representative' : 'Claimed Personally') + '</div>' + documentPreview(request, issuedAt, request.claim_mode) + '<div class="registrar-actions"><button class="button button-secondary" type="button" data-print-document>Print Document</button><button class="button button-secondary" type="button" data-reprint-document data-code="' + escapeHtml(request.claim_code) + '">Reprint Document</button></div>';
    printDocument();
  } catch (error) { container.querySelector('[data-claim-message]').textContent = error.message || 'Could not reprint document.'; button.disabled = false; }
}

async function load(container, filter) {
  try {
    const data = await apiRequest('/staff/workspace');
    if (data.role !== 'Registrar') throw new Error('This queue is not assigned to the signed-in role.');
    render(container, data, filter || 'ALL');
  } catch (error) {
    container.innerHTML = '<div class="panel"><div class="state state-error" role="alert">' + escapeHtml(error.message || 'Registrar queue could not be loaded.') + '</div></div>';
  }
}

export function mount(container, workspace) {
  if (workspace.role !== 'Registrar') throw new Error('Registrar workspace role mismatch.');
  render(container, workspace, 'ALL');
}
