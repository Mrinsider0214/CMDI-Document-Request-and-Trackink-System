import { apiRequest } from '../api.js';
import { clearanceTable, bindClearanceActions, escapeHtml, formatDate, setNotice, sortRequestsFifo, statusBadge } from '../workspace-ui.js';

export const title = 'Guidance Counselor';
export const subtitle = 'Guidance clearance decisions and Good Moral Certificate processing.';

function slaLabel(createdAt) {
  const start = new Date(createdAt);
  if (Number.isNaN(start.getTime())) return 'SLA unavailable';
  const today = new Date(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date()) + 'T00:00:00');
  const submitted = new Date(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(start) + 'T00:00:00');
  let elapsed = 0;
  for (const cursor = new Date(submitted); cursor < today; cursor.setDate(cursor.getDate() + 1)) {
    if (cursor.getDay() !== 0 && cursor.getDay() !== 6) elapsed += 1;
  }
  const remaining = 3 - elapsed;
  if (remaining > 1) return remaining + ' working days';
  if (remaining === 1) return '1 working day';
  if (remaining === 0) return 'Due today';
  return Math.abs(remaining) + ' working day' + (remaining < -1 ? 's' : '') + ' overdue';
}

function render(container, data) {
  const clearances = sortRequestsFifo(data.queues?.clearance || []);
  const goodMoral = sortRequestsFifo(data.queues?.goodMoralProcessing || []);
  container.innerHTML =
    '<p class="workspace-alert callout hidden" role="status" aria-live="polite"></p>' +
    '<section class="panel"><header class="panel-header"><div><h2 class="panel-title">Guidance clearance queue</h2><p class="panel-description">Approve or place a documented hold on Guidance Counselor clearance records.</p></div><span class="role-pill">' + clearances.length + ' records</span></header>' +
    '<div class="table-toolbar"><label class="checkbox-field"><input type="checkbox" data-clearance-select-all> Select all eligible</label><button class="button button-primary button-small" type="button" data-clearance-bulk>Bulk Approve / Clear</button><input type="search" data-clearance-filter placeholder="Search name or ID" aria-label="Search guidance clearance records"></div>' +
    '<div class="table-wrap"><table class="data-table"><thead><tr><th scope="col"><span class="sr-only">Select</span></th><th scope="col">Student</th><th scope="col">ID</th><th scope="col">Level</th><th scope="col">Status</th><th scope="col">Deficiency remarks</th><th scope="col">Updated</th><th scope="col">Actions</th></tr></thead><tbody id="guidance-clearance-rows">' + clearanceTable(clearances) + '</tbody></table></div></section>' +
    '<section class="panel"><header class="panel-header"><div><h2 class="panel-title">Good Moral Certificate queue</h2><p class="panel-description">2–3 working day service target. Start processing after payment has been verified.</p></div><span class="role-pill">' + goodMoral.length + ' requests</span></header>' +
    (goodMoral.length ? '<div class="table-wrap"><table class="data-table"><thead><tr><th scope="col">Tracking code</th><th scope="col">Student</th><th scope="col">ID</th><th scope="col">Stage</th><th scope="col">Submitted</th><th scope="col">SLA remaining</th><th scope="col">Payment</th><th scope="col">Action</th></tr></thead><tbody>' +
      goodMoral.map((request) => {
        const canProcess = request.workflow_stage === 'PAYMENT_VERIFICATION' && Boolean(Number(request.payment_verified));
        return '<tr><td class="nowrap">' + escapeHtml(request.tracking_code) + '</td><td>' + escapeHtml(request.full_name) + '</td><td class="nowrap">' + escapeHtml(request.school_or_emp_id) + '</td><td>' + statusBadge(request.workflow_stage) + '</td><td class="nowrap">' + escapeHtml(formatDate(request.created_at)) + '</td><td>' + escapeHtml(slaLabel(request.created_at)) + '</td><td>' + (request.payment_verified ? statusBadge('VERIFIED') : statusBadge('PENDING')) + '</td><td class="cell-actions">' +
          (canProcess ? '<button type="button" class="button button-primary button-small" data-process-good-moral="' + escapeHtml(request.id) + '">Start processing</button>' : '<span class="account-label">Awaiting payment verification</span>') + '</td></tr>';
      }).join('') + '</tbody></table></div>' : '<div class="state state-empty">No Good Moral requests are waiting for processing.</div>') +
    '</section>';

  bindClearanceActions(container, {
    templates: ['Pending guidance requirement', 'Required counseling follow-up', 'Other deficiency — add details below'],
    reload: () => load(container),
  });
  if (!container.dataset.guidanceBound) {
    container.dataset.guidanceBound = 'true';
    container.addEventListener('input', (event) => {
      if (!event.target.matches('[data-clearance-filter]')) return;
      const term = event.target.value.trim().toLowerCase();
      container.querySelectorAll('#guidance-clearance-rows tr').forEach((row) => {
        row.hidden = term && !row.textContent.toLowerCase().includes(term);
      });
    });
    container.addEventListener('click', async (event) => {
      const button = event.target.closest('[data-process-good-moral]');
      if (!button) return;
      button.disabled = true;
      try {
        await apiRequest('/staff/requests/' + encodeURIComponent(button.dataset.processGoodMoral), {
          method: 'PATCH', body: { workflow_stage: 'PROCESSING' },
        });
        setNotice(container, 'Good Moral Certificate processing has started.', 'success');
        await load(container);
      } catch (error) {
        setNotice(container, error.message || 'The request could not be moved into processing.', 'error');
        button.disabled = false;
      }
    });
  }
}

async function load(container) {
  try {
    const data = await apiRequest('/staff/workspace');
    if (data.role !== 'Guidance Counselor') throw new Error('This queue is not assigned to the signed-in role.');
    render(container, data);
  } catch (error) {
    container.innerHTML = '<div class="panel"><div class="state state-error" role="alert">' + escapeHtml(error.message || 'Guidance workspace could not be loaded.') + '</div></div>';
  }
}

export function mount(container, workspace) {
  if (workspace.role !== 'Guidance Counselor') throw new Error('Guidance workspace role mismatch.');
  render(container, workspace);
}
