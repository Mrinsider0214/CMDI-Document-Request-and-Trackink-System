import { apiRequest, getSessionUser } from './api.js';
import {
  getSignatoryChecklist, saveSignatoryChecklist, submitSignatoryHumanReview,
} from '../guidanceClearanceClient.js';
import { getActiveStudentDirectory, filterToActiveStudents } from '../guidanceClearanceClient.js';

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
    PENDING: 'status-pending', NEEDS_REVIEW: 'status-review', HOLD: 'status-hold', URGENT: 'status-urgent',
    PROCESSING: 'status-processing', PAYMENT_VERIFICATION: 'status-review',
    SUBMITTED: 'status-neutral', CLEARANCE_CHECK: 'status-review', REJECTED: 'status-rejected',
  };
  const label = status.replaceAll('_', ' ');
  return '<span class="status-badge ' + (classes[status] || 'status-neutral') + '">' + escapeHtml(label) + '</span>';
}

export function isUnresolvedClearance(record) {
  const statuses = [record?.status, record?.decision].filter(Boolean).map((value) => String(value).trim().toUpperCase());
  if (statuses.some((value) => value === 'CLEARED' || value === 'APPROVED')) return false;
  return statuses.some((value) => ['HOLD', 'PENDING', 'NEEDS_REVIEW', 'REJECTED'].includes(value));
}

export function filterUnresolvedClearances(records = []) {
  return records.filter(isUnresolvedClearance);
}

export async function filterWorkspaceToActiveStudents(data) {
  data.queues ||= {};
  const activeStudents = await getActiveStudentDirectory();
  data.queues.activeStudents = activeStudents;
  for (const key of ['clearance', 'clearanceRecords', 'finalClearanceSignOff', 'academicEndorsement', 'goodMoralProcessing', 'paymentVerification', 'verifiedPayments']) {
    if (Array.isArray(data.queues[key])) data.queues[key] = filterToActiveStudents(data.queues[key], activeStudents);
  }
  return data;
}

async function refreshWorkspace(container, fallbackReload) {
  const event = new CustomEvent('cmdi:refresh-workspace-request', { bubbles: true, cancelable: true, detail: {} });
  container.dispatchEvent(event);
  if (event.defaultPrevented && event.detail.promise) await event.detail.promise;
  else await fallbackReload?.();
}

export function setNotice(container, text, type = 'info') {
  const notice = container.querySelector('.workspace-alert');
  if (!notice) return;
  notice.textContent = text || '';
  notice.className = 'workspace-alert callout' + (type === 'error' ? ' callout-danger' : type === 'success' ? ' callout-success' : '');
  notice.classList.toggle('hidden', !text);
}

export function clearanceTable(records = []) {
  records = sortRequestsFifo(filterUnresolvedClearances(records));
  if (!records.length) return '<tr><td colspan="9" class="state state-empty">No clearance records are waiting in this queue.</td></tr>';
  return records.map((record) => {
    const clear = record.status === 'CLEARED';
    const id = escapeHtml(record.clearance_id);
    const studentId = record.student_id || record.school_or_emp_id || record.student_user_id;
    const reviewAttributes = ' data-clearance-id="' + id + '" data-signatory-role="' + escapeHtml(record.signatory_role) + '" data-request-id="' + escapeHtml(record.request_id) + '" data-student-id="' + escapeHtml(studentId) + '"';
    const checklistAttributes = ' data-open-signatory-checklist data-signatory-role="' + escapeHtml(record.signatory_role) + '" data-request-id="' + escapeHtml(record.request_id) + '" data-student-id="' + escapeHtml(studentId) + '" data-document-type="' + escapeHtml(record.document_type || 'DIPLOMA') + '"';
    return '<tr>' +
      '<td><input type="checkbox" aria-label="Select clearance for ' + escapeHtml(record.full_name) + '" data-clearance-select value="' + id + '" data-signatory-role="' + escapeHtml(record.signatory_role) + '" data-request-id="' + escapeHtml(record.request_id) + '" data-student-id="' + escapeHtml(studentId) + '"' + (clear ? ' disabled' : '') + '></td>' +
      '<td class="wide-cell"><strong>' + escapeHtml(record.full_name) + '</strong></td>' +
      '<td class="nowrap">' + escapeHtml(record.school_or_emp_id) + '</td>' +
      '<td>' + escapeHtml(record.document_name || record.document_type || '—') + '</td>' +
      '<td>' + escapeHtml(record.program_level || '—') + '</td>' +
      '<td>' + statusBadge(record.status) + '</td>' +
      '<td class="wide-cell">' + escapeHtml(record.remarks || '—') + '</td>' +
      '<td class="nowrap">' + escapeHtml(formatDate(record.updated_at)) + '</td>' +
      '<td class="cell-actions"><button class="button button-secondary button-small" type="button"' + checklistAttributes + '>Checklist</button> ' + (clear ? '<span class="account-label">Complete</span>' :
        '<button class="button button-success button-small" type="button" data-clearance-action="approve"' + reviewAttributes + '>Approve / Clear</button> ' +
        '<button class="button button-danger button-small" type="button" data-clearance-action="hold"' + reviewAttributes + ' data-student-name="' + escapeHtml(record.full_name) + '">Reject / Place Hold</button>') + '</td></tr>';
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
      const user = getSessionUser() || {};
      await submitSignatoryHumanReview({
        signatory_role: dialog.dataset.signatoryRole,
        request_id: dialog.dataset.requestId,
        student_id: dialog.dataset.studentId,
        decision: 'REJECTED',
        reviewed_by: user.fullName || user.email || 'Staff reviewer',
        notes: remarks,
      });
      await apiRequest('/staff/clearance/' + encodeURIComponent(clearanceId), {
        method: 'PATCH', body: { status: 'HOLD', remarks },
      });
      dialog.close();
      setNotice(context.container, 'Clearance placed on hold with the recorded deficiency.', 'success');
      await refreshWorkspace(context.container, context.reload);
    } catch (error) {
      notice.textContent = error.message || 'The clearance could not be placed on hold.';
    } finally {
      confirm.disabled = false;
    }
  });
}

export function bindClearanceActions(container, { templates = [], reload }) {
  activeClearanceContext = { container, reload };
  bindSignatoryChecklist(container);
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
        dialog.dataset.signatoryRole = actionButton.dataset.signatoryRole;
        dialog.dataset.requestId = actionButton.dataset.requestId;
        dialog.dataset.studentId = actionButton.dataset.studentId;
        dialog.showModal();
        return;
      }
      actionButton.disabled = true;
      try {
        const user = getSessionUser() || {};
        await submitSignatoryHumanReview({
          signatory_role: actionButton.dataset.signatoryRole,
          request_id: actionButton.dataset.requestId,
          student_id: actionButton.dataset.studentId,
          decision: 'APPROVED',
          reviewed_by: user.fullName || user.email || 'Staff reviewer',
          notes: 'Approved after staff review.',
        });
        await apiRequest('/staff/clearance/' + encodeURIComponent(actionButton.dataset.clearanceId), {
          method: 'PATCH', body: { status: 'CLEARED' },
        });
        setNotice(container, 'Clearance approved.', 'success');
        await refreshWorkspace(container, reload);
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
        const selections = [...container.querySelectorAll('[data-clearance-select]:checked')];
        const user = getSessionUser() || {};
        for (const input of selections) {
          await submitSignatoryHumanReview({
            signatory_role: input.dataset.signatoryRole,
            request_id: input.dataset.requestId,
            student_id: input.dataset.studentId,
            decision: status === 'HOLD' ? 'REJECTED' : 'APPROVED',
            reviewed_by: user.fullName || user.email || 'Staff reviewer',
            notes: status === 'HOLD' ? remarks : 'Approved after staff review.',
          });
        }
        const result = await apiRequest('/staff/clearance/bulk', { method: 'POST', body: { clearanceIds: ids, status, remarks } });
        const changed = result.updatedIds?.length ?? result.approvedIds?.length ?? 0;
        const actionName = status === 'HOLD' ? 'placed on hold' : 'approved';
        setNotice(container, result.skippedIds?.length
          ? changed + ' records ' + actionName + '. ' + result.skippedIds.length + ' selection(s) skipped because they are outside this queue.'
          : changed + ' records ' + actionName + '.', 'success');
        await refreshWorkspace(container, reload);
      } catch (error) {
        setNotice(container, error.message || 'Bulk approval failed. No records were changed.', 'error');
      } finally {
        bulkButton.disabled = false;
      }
    }
  });
}

export function bindSignatoryChecklist(container, records = null) {
  const queue = records || [...container.querySelectorAll('[data-open-signatory-checklist]')].map((button) => ({
    signatory_role: button.dataset.signatoryRole,
    request_id: button.dataset.requestId,
    student_user_id: button.dataset.studentId,
    document_type: button.dataset.documentType,
    full_name: button.closest('tr')?.querySelector('td:nth-child(2)')?.textContent.trim() || 'Student',
    school_or_emp_id: button.closest('tr')?.querySelector('td:nth-child(3)')?.textContent.trim() || '',
    tracking_code: button.dataset.requestId,
  }));
  container.signatoryChecklistRecords = queue.filter((item) => item.request_id && item.student_user_id && item.signatory_role);
  let panel = container.querySelector('[data-signatory-checklist-panel]');
  if (!panel) {
    panel = document.createElement('section');
    panel.className = 'panel signatory-checklist-panel hidden';
    panel.dataset.signatoryChecklistPanel = '';
    panel.innerHTML = '<header class="panel-header"><div><h2 class="panel-title">Signatory requirement checklist</h2><p class="panel-description">Confirm each requirement for the selected student request.</p></div></header>' +
      '<div class="panel-body"><div class="form-field"><label>Student request</label><select data-checklist-request aria-label="Choose a student request"></select></div>' +
      '<div data-checklist-items class="signatory-checklist-items"></div>' +
      '<label class="checkbox-field"><input type="checkbox" data-checklist-evaluate checked> Evaluate with this checklist after saving</label>' +
      '<div class="workspace-toolbar"><button type="button" class="button button-primary button-small" data-checklist-save>Save Checklist</button><button type="button" class="button button-secondary button-small" data-checklist-close>Close</button></div>' +
      '<p class="form-message" data-checklist-message role="status" aria-live="polite"></p><div data-checklist-result></div></div>';
    container.append(panel);
  }
  const select = panel.querySelector('[data-checklist-request]');
  const selectedValue = select.value || container.signatoryChecklistSelectedRequest || '';
  select.replaceChildren(new Option('Select a student request', ''));
  for (const item of container.signatoryChecklistRecords) {
    const option = new Option(`${item.full_name || 'Student'} · ${item.school_or_emp_id || item.student_user_id} · ${item.tracking_code || item.request_id}`, String(item.request_id));
    option.dataset.studentId = item.school_or_emp_id || item.student_id || item.student_user_id;
    option.dataset.documentType = item.document_type || 'DIPLOMA';
    option.dataset.role = item.signatory_role;
    select.add(option);
  }
  if ([...select.options].some((option) => option.value === selectedValue)) select.value = selectedValue;
  if (select.value) container.signatoryChecklistSelectedRequest = select.value;

  if (!container.dataset.signatoryChecklistBound) {
    container.dataset.signatoryChecklistBound = 'true';
    let checklistLoadRevision = 0;
    const loadChecklist = async (requestId) => {
      const currentPanel = container.querySelector('[data-signatory-checklist-panel]');
      const currentSelect = currentPanel?.querySelector('[data-checklist-request]');
      const option = [...(currentSelect?.options || [])].find((item) => item.value === String(requestId));
      if (!option) return;
      currentPanel.classList.remove('hidden');
      const itemsNode = currentPanel.querySelector('[data-checklist-items]');
      const message = currentPanel.querySelector('[data-checklist-message]');
      const resultNode = currentPanel.querySelector('[data-checklist-result]');
      const loadRevision = ++checklistLoadRevision;
      message.textContent = 'Loading checklist…';
      resultNode.replaceChildren();
      try {
        const result = await getSignatoryChecklist({
          signatory_role: option.dataset.role,
          request_id: option.value,
          student_id: option.dataset.studentId,
          document_type: option.dataset.documentType,
        });
        if (loadRevision !== checklistLoadRevision || currentSelect.value !== String(requestId)) return;
        itemsNode.replaceChildren();
        for (const item of result.checklist?.items || []) {
          const label = document.createElement('label');
          label.className = 'signatory-checklist-item';
          const checkbox = document.createElement('input');
          checkbox.type = 'checkbox';
          checkbox.dataset.requirementKey = item.requirement_key;
          checkbox.checked = Boolean(item.checked);
          checkbox.required = Boolean(item.is_required);
          const text = document.createElement('span');
          text.className = 'checklist-item-content';
          const itemLabel = document.createElement('span');
          itemLabel.textContent = item.label;
          const itemStatus = document.createElement('small');
          itemStatus.className = 'account-label checklist-item-status';
          itemStatus.dataset.checklistStatus = '';
          itemStatus.textContent = item.checked ? 'Verified' : item.is_required === false ? 'Optional' : 'Pending';
          text.append(itemLabel, itemStatus);
          if (item.notes) {
            const notes = document.createElement('small');
            notes.className = 'account-label';
            notes.textContent = item.notes;
            text.append(notes);
          }
          label.append(checkbox, text);
          itemsNode.append(label);
        }
        message.textContent = 'Checklist loaded. Select confirmed requirements, then save.';
      } catch (error) {
        if (loadRevision !== checklistLoadRevision || currentSelect.value !== String(requestId)) return;
        itemsNode.replaceChildren();
        message.textContent = error.message || 'Checklist could not be loaded.';
      }
    };
    container.addEventListener('change', (event) => {
      if (event.target.matches('[data-checklist-request]')) {
        container.signatoryChecklistSelectedRequest = event.target.value;
        void loadChecklist(event.target.value);
        return;
      }
      if (event.target.matches('[data-requirement-key]')) {
        const status = event.target.closest('.signatory-checklist-item')?.querySelector('[data-checklist-status]');
        if (status) status.textContent = event.target.checked ? 'Verified' : event.target.required ? 'Pending' : 'Optional';
      }
    });
    container.addEventListener('click', async (event) => {
      const openButton = event.target.closest('[data-open-signatory-checklist]');
      if (openButton) {
        const currentPanel = container.querySelector('[data-signatory-checklist-panel]');
        const currentSelect = currentPanel.querySelector('[data-checklist-request]');
        currentPanel.classList.remove('hidden');
        currentSelect.value = openButton.dataset.requestId;
        container.signatoryChecklistSelectedRequest = currentSelect.value;
        await loadChecklist(currentSelect.value);
        currentPanel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        return;
      }
      if (event.target.closest('[data-checklist-close]')) {
        container.querySelector('[data-signatory-checklist-panel]')?.classList.add('hidden');
        return;
      }
      if (!event.target.closest('[data-checklist-save]')) return;
      const currentPanel = container.querySelector('[data-signatory-checklist-panel]');
      const currentSelect = currentPanel.querySelector('[data-checklist-request]');
      const option = currentSelect.selectedOptions[0];
      if (!option?.value) {
        currentPanel.querySelector('[data-checklist-message]').textContent = 'Choose a student request first.';
        return;
      }
      const saveButton = currentPanel.querySelector('[data-checklist-save]');
      const message = currentPanel.querySelector('[data-checklist-message]');
      saveButton.disabled = true;
      message.textContent = 'Saving checklist…';
      try {
        const user = getSessionUser() || {};
        const checked_keys = [...currentPanel.querySelectorAll('[data-requirement-key]:checked')].map((input) => input.dataset.requirementKey);
        const checklist_json = [...currentPanel.querySelectorAll('[data-requirement-key]')].map((input) => ({
          requirement_key: input.dataset.requirementKey,
          label: input.closest('label')?.querySelector('span')?.textContent || input.dataset.requirementKey,
          is_required: input.required,
          checked: input.checked,
        }));
        const result = await saveSignatoryChecklist({
          signatory_role: option.dataset.role,
          request_id: option.value,
          student_id: option.dataset.studentId,
          document_type: option.dataset.documentType,
          checked_keys,
          checklist_json,
          checked_by: user.fullName || user.email || 'Staff reviewer',
          evaluate_ai: currentPanel.querySelector('[data-checklist-evaluate]').checked,
        });
        const masterRecordSaved = new CustomEvent('cmdi:signatory-master-record-saved', {
          bubbles: true,
          detail: { role: option.dataset.role, record: result.student_record, promise: null },
        });
        container.dispatchEvent(masterRecordSaved);
        await masterRecordSaved.detail.promise;
        await refreshWorkspace(container, activeClearanceContext?.reload);
        for (const input of currentPanel.querySelectorAll('[data-requirement-key]')) input.dataset.savedChecked = String(input.checked);
        message.textContent = (result.student_record?.storage?.persisted || result.checklist?.storage?.persisted)
          ? 'Checklist saved to Supabase.' : 'Checklist saved in the local runtime fallback.';
        const evaluation = result.clearance;
        const resultNode = currentPanel.querySelector('[data-checklist-result]');
        resultNode.replaceChildren();
        if (evaluation?.evaluation) {
          const heading = document.createElement('p');
          heading.className = 'callout';
          heading.textContent = `AI status: ${evaluation.evaluation.decision}`;
          resultNode.append(heading);
          const reasons = document.createElement('ul');
          for (const reason of evaluation.evaluation.reasons || []) {
            const entry = document.createElement('li');
            entry.textContent = reason;
            reasons.append(entry);
          }
          resultNode.append(reasons);
        }
      } catch (error) {
        message.textContent = error.message || 'Checklist could not be saved.';
      } finally {
        saveButton.disabled = false;
      }
    });
  }
  if (selectedValue && select.value === selectedValue) select.dispatchEvent(new Event('change', { bubbles: true }));
}
