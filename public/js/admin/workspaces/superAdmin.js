import { apiRequest } from '../api.js';
import { escapeHtml, setNotice, statusBadge } from '../workspace-ui.js';

export const title = 'Super Admin — Student Master Records';
export const subtitle = 'Manage student identity records and monitor clearance progress.';

const API = '/admin/student-master-records';
let records = [];
let editingId = null;

function payload(response) { return response?.data || response || {}; }

function deduplicateRecords(source = []) {
  const rank = (record) => (record.user_id ? 4 : 0) + (Number(record.signatories_cleared || 0) / 10)
    + (record.program ? 1 : 0) + (Date.parse(record.updated_at || '') || 0) / 1e15;
  const groups = [];
  for (const record of [...source].sort((a, b) => rank(b) - rank(a))) {
    const id = String(record.student_id || '').trim().toUpperCase();
    const email = String(record.institutional_email || '').trim().toLowerCase();
    const matches = groups.filter((group) => (id && group.ids.has(id)) || (email && group.emails.has(email)));
    if (!matches.length) {
      groups.push({ record: { ...record }, ids: new Set(id ? [id] : []), emails: new Set(email ? [email] : []) });
      continue;
    }
    const target = matches[0];
    for (const duplicate of matches.slice(1)) {
      Object.assign(target.record, {
        full_name: target.record.full_name || duplicate.record.full_name,
        program_level: target.record.program_level || duplicate.record.program_level,
        program: target.record.program || duplicate.record.program,
        signatories_cleared: Math.max(Number(target.record.signatories_cleared || 0), Number(duplicate.record.signatories_cleared || 0)),
      });
      for (const alias of duplicate.ids) target.ids.add(alias);
      for (const alias of duplicate.emails) target.emails.add(alias);
      groups.splice(groups.indexOf(duplicate), 1);
    }
    target.record.full_name ||= record.full_name;
    target.record.student_id ||= record.student_id;
    target.record.institutional_email ||= record.institutional_email;
    target.record.program_level ||= record.program_level;
    target.record.program ||= record.program;
    target.record.signatories_cleared = Math.max(Number(target.record.signatories_cleared || 0), Number(record.signatories_cleared || 0));
    if (id) target.ids.add(id);
    if (email) target.emails.add(email);
  }
  return groups.map((group) => group.record);
}

function renderRows(container) {
  records = deduplicateRecords(records);
  const term = container.querySelector('[data-master-search]').value.trim().toLowerCase();
  const filtered = records.filter((record) => [record.full_name, record.student_id, record.institutional_email, record.program_level, record.program]
    .some((value) => String(value || '').toLowerCase().includes(term)));
  const tbody = container.querySelector('[data-master-rows]');
  tbody.innerHTML = filtered.length ? filtered.map((record) => '<tr>'
    + '<td><strong>' + escapeHtml(record.full_name) + '</strong><br><span class="account-label">' + escapeHtml(record.program || '') + '</span></td>'
    + '<td class="nowrap">' + escapeHtml(record.student_id) + '</td><td>' + escapeHtml(record.institutional_email) + '</td>'
    + '<td>' + escapeHtml(record.program_level) + '</td><td>' + statusBadge(`${Number(record.signatories_cleared || 0)}/7 Signatories Cleared`) + '</td>'
    + '<td class="nowrap"><button class="button button-secondary button-small" type="button" data-edit-master="' + escapeHtml(record.id) + '">Edit</button> '
    + '<button class="button button-danger button-small" type="button" data-delete-master="' + escapeHtml(record.id) + '">Delete</button></td></tr>').join('')
    : '<tr><td colspan="6"><div class="state state-empty">No student master records match this search.</div></td></tr>';
  container.querySelector('[data-master-count]').textContent = `${filtered.length} records`;
}

function showForm(container, record = null) {
  editingId = record?.id ?? null;
  const form = container.querySelector('[data-master-form]');
  form.hidden = false;
  form.elements.full_name.value = record?.full_name || '';
  form.elements.student_id.value = record?.student_id || '';
  form.elements.institutional_email.value = record?.institutional_email || '';
  form.elements.program_level.value = record?.program_level || 'COLLEGE';
  form.elements.program.value = record?.program || '';
  container.querySelector('[data-form-title]').textContent = editingId ? 'Edit Student Record' : 'Create Student Record';
  form.elements.full_name.focus();
}

function render(container) {
  container.innerHTML = '<p class="workspace-alert callout hidden" role="status" aria-live="polite"></p>'
    + '<section class="panel"><header class="panel-header"><div><h2 class="panel-title">Student Master Records</h2><p class="panel-description">Identity data is managed here; signatory checklists remain controlled by each office.</p></div>'
    + '<button class="button button-primary button-small" type="button" data-create-master>Create Student Record</button></header>'
    + '<form class="panel-body" data-master-form hidden><h3 data-form-title>Create Student Record</h3><div class="form-grid">'
    + '<div class="form-field"><label>Full Name</label><input name="full_name" required maxlength="160"></div>'
    + '<div class="form-field"><label>Student ID</label><input name="student_id" required maxlength="64"></div>'
    + '<div class="form-field"><label>Institutional Email</label><input name="institutional_email" type="email" pattern="[A-Za-z0-9._%+-]+@cmdi\\.edu\\.ph" placeholder="student@cmdi.edu.ph" required maxlength="254"></div>'
    + '<div class="form-field"><label>Academic Level</label><select name="program_level" required><option value="COLLEGE">College</option><option value="SHS">SHS</option></select></div>'
    + '<div class="form-field"><label>Program (optional)</label><input name="program" maxlength="120"></div></div>'
    + '<div class="modal-actions"><button class="button button-primary" type="submit">Save Record</button><button class="button button-secondary" type="button" data-cancel-master>Cancel</button></div></form>'
    + '<div class="table-toolbar"><input class="compact-input" data-master-search type="search" placeholder="Search name, ID, email, or level" aria-label="Search Student Master Records"><span class="role-pill" data-master-count>0 records</span></div>'
    + '<div class="table-wrap"><table class="data-table"><thead><tr><th>Full Name</th><th>Student ID</th><th>Institutional Email</th><th>Level</th><th>Clearance Progress</th><th>Actions</th></tr></thead><tbody data-master-rows></tbody></table></div></section>';
  container.addEventListener('click', async (event) => {
    const create = event.target.closest('[data-create-master]');
    const cancel = event.target.closest('[data-cancel-master]');
    const edit = event.target.closest('[data-edit-master]');
    const remove = event.target.closest('[data-delete-master]');
    if (create) showForm(container);
    if (cancel) container.querySelector('[data-master-form]').hidden = true;
    if (edit) showForm(container, records.find((record) => String(record.id) === edit.dataset.editMaster));
    if (remove) {
      const record = records.find((item) => String(item.id) === remove.dataset.deleteMaster);
      if (!record || !window.confirm(`Delete the Student Master Record for ${record.full_name} (${record.student_id})?`)) return;
      remove.disabled = true;
      try { await apiRequest(`${API}/${encodeURIComponent(record.id)}`, { method: 'DELETE' }); await load(container); setNotice(container, 'Student Master Record deleted.', 'success'); }
      catch (error) { setNotice(container, error.message || 'The record could not be deleted.'); remove.disabled = false; }
    }
  });
  container.querySelector('[data-master-search]').addEventListener('input', () => renderRows(container));
  container.querySelector('[data-master-form]').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (!form.reportValidity()) return;
    const body = Object.fromEntries(new FormData(form));
    const submit = form.querySelector('[type="submit"]');
    submit.disabled = true;
    try {
      await apiRequest(editingId ? `${API}/${encodeURIComponent(editingId)}` : API, { method: editingId ? 'PATCH' : 'POST', body });
      form.hidden = true;
      await load(container);
      setNotice(container, editingId ? 'Student Master Record updated.' : 'Student Master Record created.', 'success');
      editingId = null;
    } catch (error) { setNotice(container, error.message || 'Student Master Record could not be saved.'); }
    finally { submit.disabled = false; }
  });
}

async function load(container) {
  const response = payload(await apiRequest(API));
  records = deduplicateRecords(Array.isArray(response.students) ? response.students : []);
  renderRows(container);
}

export async function mount(container, workspace) {
  if (!['SUPER_ADMIN', 'IT_ADMIN'].includes(String(workspace.role || '').toUpperCase())) throw new Error('Super Admin workspace role mismatch.');
  render(container);
  try { await load(container); }
  catch (error) { setNotice(container, error.message || 'Student Master Records could not be loaded.'); }
}
