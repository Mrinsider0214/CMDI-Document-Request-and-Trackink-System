import { apiRequest } from '../api.js';
import { clearanceTable, bindClearanceActions, escapeHtml, filterUnresolvedClearances, filterWorkspaceToActiveStudents, sortRequestsFifo } from '../workspace-ui.js';

const UNIT_ROLES = ['Librarian', 'OSAS', 'Research'];
const ROLE_TEMPLATES = {
  Librarian: ['Unreturned library book', 'Damaged library material', 'Other library deficiency — add details below'],
  OSAS: ['Unsettled OSAS violation', 'Pending OSAS requirement', 'Other OSAS deficiency — add details below'],
  Research: ['Pending research requirement', 'Research clearance documentation incomplete', 'Other research deficiency — add details below'],
};

function render(container, data) {
  const role = data.role;
  if (!UNIT_ROLES.includes(role)) throw new Error('Unit clearance role mismatch.');
  const records = sortRequestsFifo(filterUnresolvedClearances(data.queues?.clearance || []));
  container.innerHTML =
    '<p class="workspace-alert callout hidden" role="status" aria-live="polite"></p>' +
    '<section class="panel"><header class="panel-header"><div><h2 class="panel-title">' + escapeHtml(role) + ' clearance console</h2><p class="panel-description">Records in this queue match your assigned signatory role.</p></div><span class="role-pill">' + records.length + ' records</span></header>' +
    '<div class="table-toolbar"><label class="checkbox-field"><input type="checkbox" data-clearance-select-all> Select all eligible</label><div class="workspace-toolbar"><input class="compact-input" type="search" data-unit-search placeholder="Search name or ID" aria-label="Search this clearance queue"><button class="button button-primary button-small" type="button" data-clearance-bulk>Bulk Approve / Clear</button></div></div>' +
    '<div class="table-wrap"><table class="data-table"><thead><tr><th scope="col"><span class="sr-only">Select</span></th><th scope="col">Student</th><th scope="col">ID</th><th scope="col">Level</th><th scope="col">Document Type</th><th scope="col">Status</th><th scope="col">Deficiency remarks</th><th scope="col">Updated</th><th scope="col">Actions</th></tr></thead><tbody>' + clearanceTable(records) + '</tbody></table></div>' +
    '<div class="panel-body"><p class="callout">A hold must include the specific deficiency so the student knows what to resolve.</p></div></section>';
  bindClearanceActions(container, { templates: ROLE_TEMPLATES[role], reload: () => load(container, role) });
  if (!container.dataset.unitSearchBound) {
    container.dataset.unitSearchBound = 'true';
    container.addEventListener('input', (event) => {
      if (!event.target.matches('[data-unit-search]')) return;
      const term = event.target.value.trim().toLowerCase();
      container.querySelectorAll('.data-table tbody tr').forEach((row) => { row.hidden = term && !row.textContent.toLowerCase().includes(term); });
    });
  }
}

async function load(container, expectedRole) {
  try {
    const data = await apiRequest('/staff/workspace');
    if (data.role !== expectedRole) throw new Error('This queue is not assigned to the signed-in role.');
    render(container, await filterWorkspaceToActiveStudents(data));
  } catch (error) {
    container.innerHTML = '<div class="panel"><div class="state state-error" role="alert">' + escapeHtml(error.message || 'Clearance queue could not be loaded.') + '</div></div>';
  }
}

export function mount(container, workspace) {
  if (!UNIT_ROLES.includes(workspace.role)) throw new Error('Unit clearance workspace role mismatch.');
  render(container, workspace);
}
