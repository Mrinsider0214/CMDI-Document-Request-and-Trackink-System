import { apiRequest } from '../api.js';
import { escapeHtml, setNotice } from '../workspace-ui.js';
import { getLocalSignatoryStudentRecords } from '../../local-demo-store.js';
import { getSignatoryStudentRecords } from '../../guidanceClearanceClient.js';

export const title = 'Super Admin — Student Master Records';
export const subtitle = 'Manage student identity records and monitor clearance progress.';

const API = '/admin/student-master-records';
let records = [];
let editingId = null;
const OFFICES = [
  ['Guidance Counselor', 'GUIDANCE'], ['Librarian', 'LIBRARIAN'], ['OSAS', 'OSAS'],
  ['Research', 'RESEARCH'], ['Cashier / Finance', 'CASHIER'], ['Program Head', 'PROGRAM_HEAD'], ['Registrar', 'REGISTRAR'],
];
const governanceRecords = new Map();
let auditEntries = [];
const humanReviewKey = 'cmdi.super-admin.human-review-enabled';

function studentHasActiveRequest(student) {
  return Number(student.active_request_count || 0) > 0;
}

function studentClearanceState(student) {
  const studentId = String(student.student_id || '').trim().toUpperCase();
  const signatories = OFFICES.map(([name, code]) => {
    const record = (governanceRecords.get(code) || []).find((row) => String(row.student_id || row.school_or_emp_id || '').trim().toUpperCase() === studentId);
    const rawStatus = String(record?.status || record?.decision || '').trim().toUpperCase();
    return { name, code, record, status: rawStatus === 'APPROVED' ? 'CLEARED' : rawStatus };
  });
  const clearedCount = Math.max(0, Math.min(7, Number.isFinite(Number(student.signatories_cleared))
    ? Number(student.signatories_cleared)
    : signatories.filter((office) => office.status === 'CLEARED').length));
  const onHold = clearedCount < 7 && studentHasActiveRequest(student)
    && signatories.some((office) => ['HOLD', 'NEEDS_REVIEW', 'REJECTED'].includes(office.status));
  // The master-record aggregate is authoritative for the count shown in both views.
  // For a complete student, ignore stale per-office checklist statuses in the queue summary.
  const resolvedSignatories = signatories.map((office) => ({
    ...office,
    status: clearedCount === 7 ? 'CLEARED' : office.status || 'PENDING',
  }));
  return { clearedCount, onHold, signatories: resolvedSignatories };
}

function renderGovernance(container) {
  const students = records;
  const states = new Map(students.map((student) => [String(student.student_id || '').trim().toUpperCase(), studentClearanceState(student)]));
  const officeRows = OFFICES.map(([name, code]) => {
    const queue = students.flatMap((student) => {
      const state = states.get(String(student.student_id || '').trim().toUpperCase());
      const office = state.signatories.find((item) => item.code === code);
      if (office.status === 'CLEARED') return [];
      if (!studentHasActiveRequest(student)) return [];
      const updatedAt = office.record?.updated_at || office.record?.updatedAt || '';
      const stalled = Boolean(updatedAt && Number.isFinite(Date.parse(updatedAt)) && Date.now() - Date.parse(updatedAt) > 24 * 60 * 60 * 1000);
      return [{ student, record: office.record, status: office.status === 'HOLD' || office.status === 'NEEDS_REVIEW' || office.status === 'REJECTED' ? 'HOLD' : 'PENDING', updatedAt, stalled }];
    });
    return { name, code, queue, pending: queue.filter((item) => item.status === 'PENDING').length,
      onHold: queue.filter((item) => item.status === 'HOLD').length, stalled: queue.filter((item) => item.stalled).length };
  }).sort((a, b) => b.queue.length - a.queue.length);
  const clearedCount = [...states.values()].filter((state) => state.clearedCount === 7).length;
  const onHoldCount = [...states.values()].filter((state) => state.onHold).length;
  const inProgressCount = students.filter((student) => {
    const state = states.get(String(student.student_id || '').trim().toUpperCase());
    return studentHasActiveRequest(student) && state.clearedCount < 7 && !state.onHold;
  }).length;
  const deficiencies = new Map();
  for (const office of officeRows) for (const item of office.queue.filter((entry) => entry.status === 'HOLD')) {
    for (const check of Array.isArray(item.record?.checklist_json) ? item.record.checklist_json : []) {
      if (check.is_required !== false && check.checked !== true) {
        const label = check.label || check.requirement_key || 'Unmet requirement';
        deficiencies.set(label, (deficiencies.get(label) || 0) + 1);
      }
    }
    const remarks = item.record?.remarks || item.record?.deficiencyRemarks || item.record?.reasons || [];
    for (const remark of Array.isArray(remarks) ? remarks : [remarks]) {
      const label = String(remark || '').trim();
      if (label) deficiencies.set(label, (deficiencies.get(label) || 0) + 1);
    }
  }
  const topDeficiencies = [...deficiencies].sort((a, b) => b[1] - a[1]).slice(0, 4);
  const reviewEnabled = localStorage.getItem(humanReviewKey) !== 'false';
  const activeStudentIds = new Set(students.map((student) => String(student.student_id || '').trim().toUpperCase()));
  const decisionActivity = [...governanceRecords.entries()].flatMap(([code, rows]) => rows
    .filter((row) => activeStudentIds.has(String(row.student_id || row.school_or_emp_id || '').trim().toUpperCase())).map((row) => ({
    action: `${OFFICES.find(([, officeCode]) => officeCode === code)?.[0] || code}: ${row.status || row.decision || 'Clearance updated'}`,
    target_type: row.student_name || row.student_id || 'Student',
    created_at: row.updated_at || row.updatedAt,
  })));
  const recentActivity = [...auditEntries, ...decisionActivity].filter((entry) => entry.created_at && Number.isFinite(Date.parse(entry.created_at)))
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)).slice(0, 5);
  const auditHtml = recentActivity.map((entry) => `<li><strong>${escapeHtml(entry.action || 'Clearance evaluation')}</strong><span>${escapeHtml(entry.target_type || 'System')} · ${escapeHtml(new Date(entry.created_at).toLocaleString())}</span></li>`).join('') || '<li class="governance-empty">No recent clearance updates available.</li>';
  const target = container.querySelector('[data-governance]');
  target.innerHTML = `<div class="panel-header"><div><h2 class="panel-title">AI Clearance Agent Governance Console</h2><p class="panel-description">Live clearance oversight for active Student Master Records.</p></div><span class="status-badge status-cleared">Active — 24/7 Automated Evaluation</span></div>
    <div class="panel-body governance-body"><section><h3>Institution-Wide Throughput &amp; Clearance Summary</h3><div class="metric-grid governance-metrics"><div class="metric-card"><strong class="metric-value">${students.length}</strong><span class="metric-label">Active students</span></div><div class="metric-card"><strong class="metric-value">${clearedCount}</strong><span class="metric-label">Fully cleared (7/7)</span></div><div class="metric-card"><strong class="metric-value">${inProgressCount}</strong><span class="metric-label">In progress</span></div><div class="metric-card"><strong class="metric-value">${onHoldCount}</strong><span class="metric-label">On hold</span></div></div></section>
    <div class="governance-columns"><section><h3>Signatory Bottleneck &amp; Stalled Queue Detector</h3><p class="governance-highlight">${escapeHtml(officeRows[0]?.name || 'No signatory data')} · ${officeRows[0]?.queue.length || 0} not cleared</p><ul class="governance-list">${officeRows.map((office) => `<li><span>${escapeHtml(office.name)}</span><strong>${office.pending} pending · ${office.onHold} on hold${office.stalled ? ` · ${office.stalled} stalled` : ''}</strong></li>`).join('')}</ul></section>
    <section><h3>Student Deficiency Pattern Summary</h3><ul class="governance-list">${onHoldCount === 0 ? '<li class="governance-empty">All evaluated records currently free of active holds.</li>' : topDeficiencies.length ? topDeficiencies.map(([label, count]) => `<li><span>${escapeHtml(label)}</span><strong>${count}</strong></li>`).join('') : '<li class="governance-empty">Active holds have no saved checklist deficiencies or remarks.</li>'}</ul></section></div>
    <div class="governance-columns"><section><h3>Human-in-the-Loop Governance Controls</h3><label class="governance-toggle"><input type="checkbox" data-human-review ${reviewEnabled ? 'checked' : ''}><span>Require human signatory approval for final clearance</span></label><p class="panel-description">Authorized signatories retain approval and override authority.</p></section><section><h3>Recent Clearance Evaluation Audit Trail</h3><ul class="governance-list governance-audit">${auditHtml}</ul></section></div></div>`;
  target.querySelector('[data-human-review]').addEventListener('change', (event) => localStorage.setItem(humanReviewKey, String(event.target.checked)));
}

async function loadGovernance() {
  await Promise.all(OFFICES.map(async ([, code]) => {
    try {
      const response = await getSignatoryStudentRecords(code);
      const rows = response?.records || response?.data?.records;
      governanceRecords.set(code, Array.isArray(rows) ? rows : await getLocalSignatoryStudentRecords(code));
    } catch { governanceRecords.set(code, await getLocalSignatoryStudentRecords(code).catch(() => [])); }
  }));
  try { const response = payload(await apiRequest('/admin/audit-log?limit=5')); auditEntries = response.entries || []; }
  catch { auditEntries = []; }
}

function payload(response) { return response?.data || response || {}; }

function deduplicateRecords(source = []) {
  const rank = (record) => (record.user_id ? 4 : 0) + (Number(record.signatories_cleared || 0) / 10)
    + (record.program ? 1 : 0) + (Date.parse(record.updated_at || '') || 0) / 1e15;
  const groups = [];
  for (const record of [...source].sort((a, b) => rank(b) - rank(a))) {
    const id = String(record.student_id || '').trim().toUpperCase();
    if (!id) continue;
    const matches = groups.filter((group) => group.ids.has(id));
    if (!matches.length) {
      groups.push({ record: { ...record }, ids: new Set([id]) });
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
      groups.splice(groups.indexOf(duplicate), 1);
    }
    target.record.full_name ||= record.full_name;
    target.record.student_id ||= record.student_id;
    target.record.institutional_email ||= record.institutional_email;
    target.record.program_level ||= record.program_level;
    target.record.program ||= record.program;
    target.record.signatories_cleared = Math.max(Number(target.record.signatories_cleared || 0), Number(record.signatories_cleared || 0));
    if (id) target.ids.add(id);
  }
  return groups.map((group) => group.record);
}

function renderRows(container) {
  records = deduplicateRecords(records);
  const term = container.querySelector('[data-master-search]').value.trim().toLowerCase();
  const filtered = records.filter((record) => [record.full_name, record.student_id, record.institutional_email, record.program_level, record.program]
    .some((value) => String(value || '').toLowerCase().includes(term)));
  const tbody = container.querySelector('[data-master-rows]');
  tbody.innerHTML = filtered.length ? filtered.map((record) => {
    const clearanceState = studentClearanceState(record);
    const progressLabel = `${clearanceState.onHold ? 'HOLD · ' : ''}${clearanceState.clearedCount}/7 Signatories Cleared`;
    const progressClass = clearanceState.onHold ? 'status-hold' : clearanceState.clearedCount === 7 ? 'status-cleared' : 'status-pending';
    return '<tr>'
    + '<td><strong>' + escapeHtml(record.full_name) + '</strong><br><span class="account-label">' + escapeHtml(record.program || '') + '</span></td>'
    + '<td class="nowrap">' + escapeHtml(record.student_id) + '</td><td>' + escapeHtml(record.institutional_email) + '</td>'
    + '<td>' + escapeHtml(record.program_level) + '</td><td><span class="status-badge ' + progressClass + '">' + escapeHtml(progressLabel) + '</span></td>'
    + '<td class="nowrap"><button class="button button-secondary button-small" type="button" data-edit-master="' + escapeHtml(record.id) + '">Edit</button> '
    + '<button class="button button-danger button-small" type="button" data-delete-master="' + escapeHtml(record.id) + '">Delete</button></td></tr>';
  }).join('')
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
    + '<section class="panel governance-panel" data-governance aria-live="polite"><div class="state">Loading live governance metrics…</div></section>'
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
  await loadGovernance();
  renderGovernance(container);
  renderRows(container);
}

export async function mount(container, workspace) {
  if (!['SUPER_ADMIN', 'IT_ADMIN'].includes(String(workspace.role || '').toUpperCase())) throw new Error('Super Admin workspace role mismatch.');
  render(container);
  try { await load(container); }
  catch (error) { setNotice(container, error.message || 'Student Master Records could not be loaded.'); }
}
