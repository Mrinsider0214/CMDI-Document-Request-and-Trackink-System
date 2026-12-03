import { apiRequest } from '../api.js';
import { bindClearanceActions, clearanceTable, escapeHtml, formatDate, setNotice, statusBadge } from '../workspace-ui.js';

export const title = 'Registrar';
export const subtitle = 'Master SLA queue, release windows, urgent requests, and final clearance sign-off.';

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
        (next ? '<button class="button button-primary button-small" type="button" data-advance-stage="' + escapeHtml(next) + '">' + (next === 'READY_FOR_PICKUP' ? 'Authorize pickup' : 'Advance') + '</button>' : '<span class="account-label">Release authorized</span>') +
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
  const requests = data.queues?.processing || [];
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
        setNotice(container, body.workflow_stage === 'READY_FOR_PICKUP' ? 'Pickup release authorized.' : 'Request controls saved.', 'success');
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
