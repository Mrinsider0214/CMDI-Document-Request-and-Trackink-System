import { apiRequest } from './api.js';

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[character]));
}

export function formatDate(value) {
  if (!value) return '—';
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : new Intl.DateTimeFormat('en-PH', {
    timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short',
  }).format(date);
}

export function money(value) {
  return new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' }).format(Number(value || 0));
}

export function sortRequestsFifo(records = []) {
  const timestamp = (record) => {
    const value = record.created_at || record.submitted_at;
    const parsed = value ? new Date(value).getTime() : NaN;
    return Number.isFinite(parsed) ? parsed : Number.MAX_SAFE_INTEGER;
  };
  const numericKey = (record) => {
    const tracking = String(record.tracking_code || record.tracking_number || '');
    const trackingNumber = tracking.match(/(\d+)$/)?.[1];
    const id = record.id ?? record.request_id ?? record.clearance_id;
    const value = trackingNumber ?? id;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : Number.MAX_SAFE_INTEGER;
  };
  return [...records].sort((a, b) => timestamp(a) - timestamp(b) || numericKey(a) - numericKey(b));
}

export function statusBadge(value) {
  const status = String(value || 'UNKNOWN');
  const classes = {
    CLEARED: 'status-cleared', READY_FOR_PICKUP: 'status-ready', VERIFIED: 'status-verified', ACTIVE: 'status-cleared', INACTIVE: 'status-hold',
    PENDING: 'status-pending', HOLD: 'status-hold', URGENT: 'status-urgent',
    PROCESSING: 'status-processing', PAYMENT_VERIFICATION: 'status-review',
    SUBMITTED: 'status-neutral', CLEARANCE_CHECK: 'status-review', REJECTED: 'status-rejected',
  };
  const label = status.replaceAll('_', ' ');
  return '<span class="status-badge ' + (classes[status] || 'status-neutral') + '">' + escapeHtml(label) + '</span>';
}

export function setNotice(container, text, type = 'info') {
  const notice = container.querySelector('.workspace-alert');
  if (!notice) return;
  notice.textContent = text || '';
  notice.className = 'workspace-alert callout' + (type === 'error' ? ' callout-danger' : type === 'success' ? ' callout-success' : '');
  notice.classList.toggle('hidden', !text);
}

export function clearanceTable(records = []) {
  records = sortRequestsFifo(records);
  if (!records.length) return '<tr><td colspan="8" class="state state-empty">No clearance records are waiting in this queue.</td></tr>';
  return records.map((record) => {
    const clear = record.status === 'CLEARED';
    const id = escapeHtml(record.clearance_id);
    return '<tr>' +
      '<td><input type="checkbox" aria-label="Select clearance for ' + escapeHtml(record.full_name) + '" data-clearance-select value="' + id + '"' + (clear ? ' disabled' : '') + '></td>' +
      '<td class="wide-cell"><strong>' + escapeHtml(record.full_name) + '</strong></td>' +
      '<td class="nowrap">' + escapeHtml(record.school_or_emp_id) + '</td>' +
      '<td>' + escapeHtml(record.program_level || '—') + '</td>' +
      '<td>' + statusBadge(record.status) + '</td>' +
      '<td class="wide-cell">' + escapeHtml(record.remarks || '—') + '</td>' +
      '<td class="nowrap">' + escapeHtml(formatDate(record.updated_at)) + '</td>' +
      '<td class="cell-actions">' + (clear ? '<span class="account-label">Complete</span>' :
        '<button class="button button-success button-small" type="button" data-clearance-action="approve" data-clearance-id="' + id + '">Approve / Clear</button> ' +
        '<button class="button button-danger button-small" type="button" data-clearance-action="hold" data-clearance-id="' + id + '" data-student-name="' + escapeHtml(record.full_name) + '">Place Hold</button>') + '</td></tr>';
  }).join('');
}

let activeClearanceContext = null;

function resetHoldDialog(dialog) {
  dialog.querySelector('#hold-template').selectedIndex = 0;
  dialog.querySelector('#hold-remarks').value = '';
  dialog.querySelector('#hold-message').textContent = '';
  dialog.querySelector('#hold-student').textContent = '';
  dialog.querySelector('#confirm-hold').disabled = false;
  delete dialog.dataset.clearanceId;
}

function bindHoldDialog() {
  const dialog = document.getElementById('hold-dialog');
  const confirm = document.getElementById('confirm-hold');
  if (!dialog || dialog.dataset.bound) return;
  dialog.dataset.bound = 'true';
  dialog.querySelectorAll('[data-dismiss-hold]').forEach((button) => {
    button.addEventListener('click', (event) => {
      event.preventDefault();
      dialog.close();
    });
  });
  dialog.addEventListener('close', () => resetHoldDialog(dialog));
  dialog.querySelector('#hold-template').addEventListener('change', (event) => {
    const remarks = dialog.querySelector('#hold-remarks');
    if (event.target.value && !remarks.value.trim()) remarks.value = event.target.value;
  });
  confirm.addEventListener('click', async () => {
    const context = activeClearanceContext;
    const clearanceId = dialog.dataset.clearanceId;
    const remarks = dialog.querySelector('#hold-remarks').value.trim();
    const notice = dialog.querySelector('#hold-message');
    if (!remarks) {
      notice.textContent = 'Enter the specific deficiency before placing a hold.';
      dialog.querySelector('#hold-remarks').focus();
      return;
    }
    confirm.disabled = true;
    notice.textContent = 'Saving clearance hold…';
    try {
      await apiRequest('/staff/clearance/' + encodeURIComponent(clearanceId), {
        method: 'PATCH', body: { status: 'HOLD', remarks },
      });
      dialog.close();
      setNotice(context.container, 'Clearance placed on hold with the recorded deficiency.', 'success');
      await context.reload();
    } catch (error) {
      notice.textContent = error.message || 'The clearance could not be placed on hold.';
    } finally {
      confirm.disabled = false;
    }
  });
}

export function bindClearanceActions(container, { templates = [], reload }) {
  activeClearanceContext = { container, reload };
  bindHoldDialog();
  const bulkButton = container.querySelector('[data-clearance-bulk]');
  if (bulkButton && !bulkButton.dataset.controlsReady) {
    bulkButton.dataset.controlsReady = 'true';
    bulkButton.textContent = 'Apply to selected';
    const controls = document.createElement('span');
    controls.className = 'workspace-toolbar bulk-clearance-controls';
    const action = document.createElement('select');
    action.dataset.clearanceBulkStatus = '';
    action.setAttribute('aria-label', 'Bulk clearance action');
    action.innerHTML = '<option value="CLEARED">Approve / clear</option><option value="HOLD">Place on hold</option>';
    const remarks = document.createElement('input');
    remarks.type = 'text';
    remarks.maxLength = 1000;
    remarks.placeholder = 'Required hold remarks';
    remarks.setAttribute('aria-label', 'Required remarks for bulk hold');
    remarks.dataset.clearanceBulkRemarks = '';
    remarks.className = 'compact-input hidden';
    action.addEventListener('change', () => {
      remarks.classList.toggle('hidden', action.value !== 'HOLD');
      remarks.required = action.value === 'HOLD';
      if (action.value !== 'HOLD') remarks.value = '';
    });
    bulkButton.parentNode.insertBefore(controls, bulkButton);
    controls.append(action, remarks);
  }
  if (container.dataset.clearanceActionsBound) return;
  container.dataset.clearanceActionsBound = 'true';

  container.addEventListener('change', (event) => {
    if (!event.target.matches('[data-clearance-select-all]')) return;
    container.querySelectorAll('[data-clearance-select]:not(:disabled)').forEach((input) => { input.checked = event.target.checked; });
  });
  container.addEventListener('click', async (event) => {
    const actionButton = event.target.closest('[data-clearance-action]');
    const bulkButton = event.target.closest('[data-clearance-bulk]');
    if (actionButton) {
      const action = actionButton.dataset.clearanceAction;
      if (action === 'hold') {
        const dialog = document.getElementById('hold-dialog');
        const select = dialog.querySelector('#hold-template');
        select.replaceChildren(new Option('Choose a template or write your own', ''));
        templates.forEach((item) => select.add(new Option(item, item)));
        dialog.querySelector('#hold-student').textContent = actionButton.dataset.studentName || '';
        dialog.querySelector('#hold-remarks').value = '';
        dialog.querySelector('#hold-message').textContent = '';
        confirm.disabled = false;
        dialog.dataset.clearanceId = actionButton.dataset.clearanceId;
        dialog.showModal();
        return;
      }
      actionButton.disabled = true;
      try {
        await apiRequest('/staff/clearance/' + encodeURIComponent(actionButton.dataset.clearanceId), {
          method: 'PATCH', body: { status: 'CLEARED' },
        });
        setNotice(container, 'Clearance approved.', 'success');
        await reload();
      } catch (error) {
        setNotice(container, error.message || 'Clearance could not be updated.', 'error');
        actionButton.disabled = false;
      }
      return;
    }
    if (bulkButton) {
      const ids = [...container.querySelectorAll('[data-clearance-select]:checked')].map((input) => input.value);
      if (!ids.length) {
        setNotice(container, 'Select at least one clearance record first.', 'error');
        return;
      }
      const status = container.querySelector('[data-clearance-bulk-status]')?.value || 'CLEARED';
      const remarks = container.querySelector('[data-clearance-bulk-remarks]')?.value.trim() || '';
      if (status === 'HOLD' && !remarks) {
        setNotice(container, 'Enter itemized deficiency remarks before applying a bulk hold.', 'error');
        container.querySelector('[data-clearance-bulk-remarks]')?.focus();
        return;
      }
      bulkButton.disabled = true;
      try {
        const result = await apiRequest('/staff/clearance/bulk', { method: 'POST', body: { clearanceIds: ids, status, remarks } });
        const changed = result.updatedIds?.length ?? result.approvedIds?.length ?? 0;
        const actionName = status === 'HOLD' ? 'placed on hold' : 'approved';
        setNotice(container, result.skippedIds?.length
          ? changed + ' records ' + actionName + '. ' + result.skippedIds.length + ' selection(s) skipped because they are outside this queue.'
          : changed + ' records ' + actionName + '.', 'success');
        await reload();
      } catch (error) {
        setNotice(container, error.message || 'Bulk approval failed. No records were changed.', 'error');
      } finally {
        bulkButton.disabled = false;
      }
    }
  });
}
