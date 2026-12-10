import { apiRequest, getSessionUser } from '../api.js';
import { submitSignatoryHumanReview } from '../../guidanceClearanceClient.js';
import { bindClearanceActions, bindSignatoryChecklist, clearanceTable, escapeHtml, filterUnresolvedClearances, filterWorkspaceToActiveStudents, formatDate, setNotice, sortRequestsFifo, statusBadge } from '../workspace-ui.js';

export const title = 'Program Head';
export const subtitle = 'Cashier / Finance, Guidance, Librarian, OSAS, and Research must be cleared before endorsement.';

function render(container, data) {
  const students = sortRequestsFifo(data.queues?.academicEndorsement || []);
  const heldRequests = sortRequestsFifo(filterUnresolvedClearances(data.queues?.clearance || []));
  container.programHeadData = data;
  container.innerHTML =
    '<p class="workspace-alert callout hidden" role="status" aria-live="polite"></p>' +
    '<section class="panel"><header class="panel-header"><div><h2 class="panel-title">Clearance Queue</h2><p class="panel-description">Active document requests awaiting Program Head review.</p></div><span class="role-pill">' + heldRequests.length + ' records</span></header><div class="table-toolbar"><label class="checkbox-field"><input type="checkbox" data-clearance-select-all> Select all eligible</label><button class="button button-primary button-small" type="button" data-clearance-bulk>Bulk Approve / Clear</button></div><div class="table-wrap"><table class="data-table"><thead><tr><th scope="col"><span class="sr-only">Select</span></th><th scope="col">Student</th><th scope="col">ID</th><th scope="col">Level</th><th scope="col">Document Type</th><th scope="col">Status</th><th scope="col">Deficiency remarks</th><th scope="col">Updated</th><th scope="col">Actions</th></tr></thead><tbody>' + clearanceTable(heldRequests) + '</tbody></table></div></section>' +
    '<section class="panel"><header class="panel-header"><div><h2 class="panel-title">Academic endorsement queue</h2><p class="panel-description">Cashier / Finance, Guidance, Librarian, OSAS, and Research must be cleared before endorsement.</p></div><span class="role-pill">' + students.length + ' records</span></header>' +
    '<div class="table-toolbar"><span class="queue-summary"><strong>Endorsement prerequisites</strong> Cashier / Finance and all four Level 2 clearances (Guidance, Librarian, OSAS, and Research) must show CLEARED.</span><input class="compact-input" type="search" data-program-search placeholder="Search name or ID" aria-label="Search endorsement queue"></div>' +
    (students.length ? '<div class="table-wrap"><table class="data-table"><thead><tr><th scope="col">Student</th><th scope="col">ID</th><th scope="col">Program</th><th scope="col">Cashier / Finance</th><th scope="col">Guidance</th><th scope="col">Librarian</th><th scope="col">OSAS</th><th scope="col">Research</th><th scope="col">Endorsement</th><th scope="col">Action</th></tr></thead><tbody>' +
      students.map((student) => {
        const complete = Boolean(student.levelTwoComplete);
        const financeComplete = student.finance_status === 'CLEARED';
        const canEndorse = complete && financeComplete && student.endorsement_status !== 'CLEARED';
        return '<tr><td><strong>' + escapeHtml(student.full_name) + '</strong></td><td class="nowrap">' + escapeHtml(student.school_or_emp_id) + '</td><td>' + escapeHtml(student.program_level) + '</td>' +
          '<td>' + statusBadge(student.finance_status || 'PENDING') + '</td><td>' + statusBadge(student.guidance_status || 'PENDING') + '</td><td>' + statusBadge(student.librarian_status || 'PENDING') + '</td>' +
          '<td>' + statusBadge(student.osas_status || 'PENDING') + '</td><td>' + statusBadge(student.research_status || 'PENDING') + '</td>' +
          '<td>' + statusBadge(student.endorsement_status) + '</td><td class="cell-actions">' +
          '<button class="button button-secondary button-small" type="button" data-open-signatory-checklist data-signatory-role="Program Head" data-request-id="' + escapeHtml(student.request_id) + '" data-student-id="' + escapeHtml(student.student_user_id) + '" data-document-type="' + escapeHtml(student.document_type || 'TOR') + '">Checklist</button> ' +
          (canEndorse ? '<button class="button button-success button-small" type="button" data-endorse-clearance="' + escapeHtml(student.clearance_id) + '">Endorse</button>' :
            student.endorsement_status === 'CLEARED' ? '<span class="account-label">Complete</span>' : !financeComplete && !complete ? '<span class="account-label">Waiting for Cashier / Finance &amp; Level 2</span>' : !financeComplete ? '<span class="account-label">Waiting for Cashier / Finance approval</span>' : '<span class="account-label">Waiting for Level 2</span>') +
          '</td></tr>';
      }).join('') + '</tbody></table></div>' : '<div class="state state-empty">No academic endorsements are waiting.</div>') +
    '<div class="panel-body"><p class="callout">Cashier / Finance, Guidance, Librarian, OSAS, and Research must be cleared before endorsement can be triggered.</p></div></section>';
  bindSignatoryChecklist(container, students.map((student) => ({
    ...student,
    signatory_role: 'Program Head',
    document_type: student.document_type || 'TOR',
    tracking_code: student.request_id,
  })));
  bindClearanceActions(container, { reload: () => load(container) });
  if (!container.dataset.programHeadBound) {
    container.dataset.programHeadBound = 'true';
    container.addEventListener('input', (event) => {
      if (!event.target.matches('[data-program-search]')) return;
      const term = event.target.value.trim().toLowerCase();
      container.querySelectorAll('.data-table tbody tr').forEach((row) => { row.hidden = term && !row.textContent.toLowerCase().includes(term); });
    });
    container.addEventListener('click', async (event) => {
      const button = event.target.closest('[data-endorse-clearance]');
      if (!button) return;
      const student = (container.programHeadData?.queues?.academicEndorsement || []).find((item) => String(item.clearance_id) === String(button.dataset.endorseClearance));
      if (!student || !student.levelTwoComplete || student.finance_status !== 'CLEARED' || student.endorsement_status === 'CLEARED') {
        setNotice(container, 'Cashier / Finance, Guidance, Librarian, OSAS, and Research must be cleared before endorsement.', 'error');
        return;
      }
      button.disabled = true;
      try {
        const user = getSessionUser() || {};
        await submitSignatoryHumanReview({
          signatory_role: 'PROGRAM_HEAD',
          request_id: student.request_id,
          student_id: student.student_user_id,
          decision: 'APPROVED',
          reviewed_by: user.fullName || user.email || 'Program Head',
          notes: 'Academic endorsement approved after staff review.',
        });
        await apiRequest('/staff/clearance/' + encodeURIComponent(button.dataset.endorseClearance), {
          method: 'PATCH', body: { status: 'CLEARED' },
        });
        setNotice(container, 'Academic endorsement recorded.', 'success');
        await load(container);
      } catch (error) {
        setNotice(container, error.message || 'The endorsement could not be recorded.', 'error');
        button.disabled = false;
      }
    });
  }
}

async function load(container) {
  try {
    const data = await apiRequest('/staff/workspace');
    if (data.role !== 'Program Head') throw new Error('This queue is not assigned to the signed-in role.');
    render(container, await filterWorkspaceToActiveStudents(data));
  } catch (error) {
    container.innerHTML = '<div class="panel"><div class="state state-error" role="alert">' + escapeHtml(error.message || 'Endorsement queue could not be loaded.') + '</div></div>';
  }
}

export function mount(container, workspace) {
  if (workspace.role !== 'Program Head') throw new Error('Program Head workspace role mismatch.');
  render(container, workspace);
}
