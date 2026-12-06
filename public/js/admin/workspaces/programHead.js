import { apiRequest } from '../api.js';
import { escapeHtml, formatDate, setNotice, sortRequestsFifo, statusBadge } from '../workspace-ui.js';

export const title = 'Program Head';
export const subtitle = 'Review Finance and academic clearances before endorsement.';

function render(container, data) {
  const students = sortRequestsFifo(data.queues?.academicEndorsement || []);
  container.programHeadData = data;
  container.innerHTML =
    '<p class="workspace-alert callout hidden" role="status" aria-live="polite"></p>' +
    '<section class="panel"><header class="panel-header"><div><h2 class="panel-title">Academic endorsement queue</h2><p class="panel-description">Cashier / Finance, Guidance, Librarian, OSAS, and Research must be cleared before endorsement. Attached request payments must also be verified.</p></div><span class="role-pill">' + students.length + ' records</span></header>' +
    '<div class="table-toolbar"><span class="queue-summary"><strong>Endorsement prerequisites</strong> Finance and all four Level 2 clearances must show CLEARED; attached request payments must be verified.</span><input class="compact-input" type="search" data-program-search placeholder="Search name or ID" aria-label="Search endorsement queue"></div>' +
    (students.length ? '<div class="table-wrap"><table class="data-table"><thead><tr><th scope="col">Student</th><th scope="col">ID</th><th scope="col">Program</th><th scope="col">Cashier / Finance</th><th scope="col">Guidance</th><th scope="col">Librarian</th><th scope="col">OSAS</th><th scope="col">Research</th><th scope="col">Payment verification</th><th scope="col">Endorsement</th><th scope="col">Action</th></tr></thead><tbody>' +
      students.map((student) => {
        const complete = Boolean(student.levelTwoComplete);
        const financeComplete = student.finance_status === 'CLEARED';
        const paymentComplete = (student.payment_verification_status || 'CLEARED') === 'CLEARED';
        const canEndorse = complete && financeComplete && paymentComplete && student.endorsement_status !== 'CLEARED';
        return '<tr><td><strong>' + escapeHtml(student.full_name) + '</strong></td><td class="nowrap">' + escapeHtml(student.school_or_emp_id) + '</td><td>' + escapeHtml(student.program_level) + '</td>' +
          '<td>' + statusBadge(student.finance_status || 'PENDING') + '</td><td>' + statusBadge(student.guidance_status || 'PENDING') + '</td><td>' + statusBadge(student.librarian_status || 'PENDING') + '</td>' +
          '<td>' + statusBadge(student.osas_status || 'PENDING') + '</td><td>' + statusBadge(student.research_status || 'PENDING') + '</td>' +
          '<td>' + statusBadge(student.payment_verification_status || 'CLEARED') + '</td><td>' + statusBadge(student.endorsement_status) + '</td><td class="cell-actions">' +
          (canEndorse ? '<button class="button button-success button-small" type="button" data-endorse-clearance="' + escapeHtml(student.clearance_id) + '">Endorse</button>' :
            student.endorsement_status === 'CLEARED' ? '<span class="account-label">Complete</span>' : !financeComplete && !complete ? '<span class="account-label">Waiting for Finance &amp; Level 2</span>' : !financeComplete ? '<span class="account-label">Waiting for Cashier approval</span>' : !paymentComplete ? '<span class="account-label">Waiting for payment verification</span>' : '<span class="account-label">Waiting for Level 2</span>') +
          '</td></tr>';
      }).join('') + '</tbody></table></div>' : '<div class="state state-empty">No academic endorsements are waiting.</div>') +
    '<div class="panel-body"><p class="callout">Cashier / Finance approval, Guidance, Librarian, OSAS, and Research clearance, plus verification of any attached request payments, are required before endorsement can be triggered.</p></div></section>';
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
      if (!student || !student.levelTwoComplete || student.finance_status !== 'CLEARED' || (student.payment_verification_status || 'CLEARED') !== 'CLEARED' || student.endorsement_status === 'CLEARED') {
        setNotice(container, 'Cashier / Finance approval, all four Level 2 clearances, and verification of attached request payments are required before endorsement.', 'error');
        return;
      }
      button.disabled = true;
      try {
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
    render(container, data);
  } catch (error) {
    container.innerHTML = '<div class="panel"><div class="state state-error" role="alert">' + escapeHtml(error.message || 'Endorsement queue could not be loaded.') + '</div></div>';
  }
}

export function mount(container, workspace) {
  if (workspace.role !== 'Program Head') throw new Error('Program Head workspace role mismatch.');
  render(container, workspace);
}
