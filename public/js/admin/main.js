import { initAuth } from './auth.js';
import { apiRequest, getSessionUser, logout } from './api.js';
import { bindSignatoryChecklist, filterUnresolvedClearances } from './workspace-ui.js';
import { getActiveStudentDirectory, getSignatoryStudentRecords, filterToActiveStudents, saveSignatoryStudentRecord } from '../guidanceClearanceClient.js';
import { getLocalSignatoryStudentRecords, saveLocalSignatoryStudentRecord } from '../local-demo-store.js';

const WORKSPACES = {
  'Guidance Counselor': () => import('./workspaces/guidance.js'),
  Librarian: () => import('./workspaces/unitClearance.js'),
  OSAS: () => import('./workspaces/unitClearance.js'),
  Research: () => import('./workspaces/unitClearance.js'),
  'Cashier / Finance': () => import('./workspaces/cashier.js'),
  'Program Head': () => import('./workspaces/programHead.js'),
  Registrar: () => import('./workspaces/registrar.js'),
  'I.T.': () => import('./workspaces/it.js'),
  SUPER_ADMIN: () => import('./workspaces/superAdmin.js'),
  IT_ADMIN: () => import('./workspaces/superAdmin.js'),
};
const SIDEBAR_SIGNATORY_ROLES = new Set(['Guidance Counselor', 'Librarian', 'OSAS', 'Research', 'Cashier / Finance', 'Program Head']);
const RECORD_CHECKLIST_DEFAULTS = Object.freeze({
  'Guidance Counselor': [['guidance_hold_cleared', 'No active Guidance hold remains'], ['counseling_complete', 'Required counseling sessions are complete'], ['disciplinary_status_clear', 'Disciplinary status is clear']],
  Librarian: [['no_overdue_books', 'No overdue library books remain'], ['library_fines_cleared', 'Library fines are settled'], ['book_inspection_complete', 'Any required book inspection is complete']],
  OSAS: [['osas_hold_cleared', 'No active OSAS hold remains'], ['school_property_returned', 'School property has been returned'], ['community_service_complete', 'Required community service is complete'], ['exit_survey_complete', 'Exit survey is complete']],
  Research: [['final_manuscript_submitted', 'Final research manuscript is submitted or exempt'], ['plagiarism_check_complete', 'Plagiarism check is complete'], ['adviser_signoff_complete', 'Adviser sign-off is complete']],
  'Program Head': [['academic_hold_cleared', 'No active academic hold remains'], ['grades_complete', 'Required grades are complete'], ['curriculum_audit_complete', 'Curriculum audit is complete']],
  'Cashier / Finance': [['financial_hold_cleared', 'Paid institutional fee'], ['balance_paid', 'Settled finance balance'], ['promissory_note_resolved', 'Promissory note is resolved or not applicable'], ['scholarship_verified', 'Scholarship status is verified or not applicable']],
  Registrar: [['admission_credentials_complete', 'Admission credentials are complete'], ['upstream_clearances_approved', 'Required upstream clearances are approved'], ['student_records_consistent', 'Student records have no unresolved discrepancy']],
});

const workspaceContent = () => document.getElementById('workspace-content');

async function enterWorkspace(user, initialWorkspace) {
  const app = document.getElementById('admin-app');
  app.classList.remove('hidden');
  const rawRole = initialWorkspace?.role || user?.role;
  const role = rawRole === 'IT_ADMIN' ? 'SUPER_ADMIN' : rawRole;
  const userRole = user?.role === 'IT_ADMIN' ? 'SUPER_ADMIN' : user?.role;
  if (!Object.hasOwn(WORKSPACES, role) || (userRole && userRole !== role)) {
    workspaceContent().innerHTML = '<div class="panel"><div class="state state-error" role="alert">The assigned account role could not be verified. Sign in again.</div></div>';
    logout('role-mismatch');
    return;
  }
  document.getElementById('active-role').textContent = role;
  document.getElementById('account-label').textContent = user?.fullName || user?.email || '';
  const host = document.createElement('div');
  host.id = 'role-workspace';
  host.className = 'workspace-grid';
  host.addEventListener('cmdi:refresh-workspace-request', (event) => {
    event.preventDefault();
    event.detail.promise = enterWorkspace(user);
  });
  workspaceContent().replaceChildren(host);

  try {
    const workspace = initialWorkspace || await apiRequest('/staff/workspace');
    const workspaceRole = workspace.role === 'IT_ADMIN' ? 'SUPER_ADMIN' : workspace.role;
    if (workspaceRole !== role) throw new Error('The server workspace role does not match the account role.');
    workspace.role = role;
    workspace.queues ||= {};
    try { workspace.queues.activeStudents = await getActiveStudentDirectory(); }
    catch { workspace.queues.activeStudents = []; }
    const activeStudentsById = new Map();
    for (const student of workspace.queues.activeStudents) {
      const studentId = String(student.student_id || student.school_or_emp_id || '').trim().toUpperCase();
      if (!studentId) continue;
      if (!activeStudentsById.has(studentId)) activeStudentsById.set(studentId, { ...student });
      else {
        const existing = activeStudentsById.get(studentId);
        for (const [key, value] of Object.entries(student)) if ((existing[key] == null || existing[key] === '') && value != null && value !== '') existing[key] = value;
      }
    }
    const activeStudents = [...activeStudentsById.values()];
    workspace.queues.activeStudents = activeStudents;
    for (const key of ['clearance', 'clearanceRecords', 'finalClearanceSignOff', 'academicEndorsement', 'goodMoralProcessing', 'paymentVerification', 'verifiedPayments']) {
      if (Array.isArray(workspace.queues[key])) workspace.queues[key] = filterToActiveStudents(workspace.queues[key], activeStudents);
    }
    if (Array.isArray(workspace.queues.clearance)) workspace.queues.clearance = filterUnresolvedClearances(workspace.queues.clearance);
    if (Array.isArray(workspace.queues.finalClearanceSignOff)) workspace.queues.finalClearanceSignOff = filterUnresolvedClearances(workspace.queues.finalClearanceSignOff);
    const module = await WORKSPACES[role]();
    document.getElementById('workspace-title').textContent = module.title || role;
    document.getElementById('workspace-subtitle').textContent = module.subtitle || 'Assigned work queue.';
    if (role === 'Registrar') {
      host.addEventListener('cmdi:registrar-rendered', (event) => buildRegistrarRecordsView(host, event.detail?.workspace || workspace));
    }
    module.mount(host, workspace);
    if (SIDEBAR_SIGNATORY_ROLES.has(role)) {
      bindSignatoryChecklist(host, workspace.queues?.clearanceRecords || workspace.queues?.clearance || []);
      buildSignatoryViews(host, workspace, role);
    }
  } catch (error) {
    if (error.status === 401) return;
    host.innerHTML = '<section class="panel"><div class="state state-error" role="alert">' +
      escapeHtml(error.message || 'Your assigned workspace could not be loaded.') +
      '<br><button class="button button-secondary button-small" type="button" data-retry-workspace>Try again</button></div></section>';
    host.addEventListener('click', (event) => {
      if (event.target.closest('[data-retry-workspace]')) enterWorkspace(user);
    }, { once: true });
  }
}

function buildSignatoryViews(host, workspace, role, options = {}) {
  const originalContent = [...host.childNodes];
  const roleCode = role.trim().toUpperCase().replace(/[\s/-]+/g, '_').replace(/^GUIDANCE_COUNSELOR$/, 'GUIDANCE').replace(/^CASHIER_FINANCE$/, 'CASHIER');
  const initialDefaults = RECORD_CHECKLIST_DEFAULTS[role] || [];
  let records = (workspace.queues?.activeStudents || []).map((student) => {
    const studentId = String(student.student_id || student.school_or_emp_id || '').trim();
    return {
      role: roleCode, signatory_role: role,
      student_id: studentId, school_or_emp_id: studentId,
      student_name: student.full_name || student.student_name || 'Student',
      full_name: student.full_name || student.student_name || 'Student',
      institutional_email: student.institutional_email || student.email || '',
      email: student.institutional_email || student.email || '',
      checklist_json: initialDefaults.map(([requirement_key, label], sort_order) => ({ requirement_key, label, is_required: true, sort_order, checked: false })),
      status: 'PENDING',
    };
  }).filter((record) => record.student_id);
  const layout = document.createElement('div');
  layout.className = 'registrar-layout signatory-layout';
  layout.innerHTML = '<aside class="registrar-sidebar signatory-sidebar"><button class="registrar-sidebar-toggle" type="button" data-signatory-toggle aria-label="Collapse sidebar" aria-expanded="true" title="Collapse sidebar"><span aria-hidden="true">☰</span><span class="sidebar-label">Collapse menu</span></button><nav aria-label="Signatory workspace"><button class="registrar-nav-item is-active" type="button" data-signatory-view="queue" title="Clearance Queue"><span class="registrar-nav-icon" aria-hidden="true">✓</span><span class="sidebar-label">Clearance Queue</span><span class="registrar-count">' + (workspace.queues?.clearance?.length || 0) + '</span></button><button class="registrar-nav-item" type="button" data-signatory-view="records" title="Records"><span class="registrar-nav-icon" aria-hidden="true">▤</span><span class="sidebar-label">Records</span><span class="registrar-count">' + records.length + '</span></button></nav></aside><div class="registrar-view-host"><section class="registrar-view" data-signatory-panel="queue"></section><section class="registrar-view" data-signatory-panel="records" hidden><section class="panel"><header class="panel-header"><div><h2 class="panel-title">Clearance Records</h2><p class="panel-description">Historical decisions and saved requirement evidence for this signatory role.</p></div></header><div class="table-toolbar"><input class="compact-input" type="search" data-signatory-record-search placeholder="Search student ID, email, or status" aria-label="Search clearance records"></div><div class="table-wrap"><table class="data-table signatory-records-table"><thead><tr><th>Name</th><th>Institutional Email</th><th>Student ID</th><th>Requirements</th><th>Actions</th></tr></thead><tbody data-signatory-record-rows></tbody></table></div></section></section></div></div>';
  host.replaceChildren(layout);
  const queuePanel = layout.querySelector('[data-signatory-panel="queue"]');
  queuePanel.append(...originalContent);
  const recordsBody = layout.querySelector('[data-signatory-record-rows]');
  const checklistCache = new Map();
  const recordKey = (record) => {
    const roleKey = String(record.role || record.signatory_role || role).trim().toUpperCase().replace(/[\s/-]+/g, '_')
      .replace(/^GUIDANCE_COUNSELOR$/, 'GUIDANCE').replace(/^CASHIER_FINANCE$/, 'CASHIER');
    return `${roleKey}:${String(record.student_id || record.school_or_emp_id || '').trim().toUpperCase()}`;
  };
  const loadRecordChecklist = (record) => {
    const key = recordKey(record);
    if (!checklistCache.has(key)) {
      checklistCache.set(key, (async () => {
        const roleName = record.role || record.signatory_role || role;
        const localRecords = await getLocalSignatoryStudentRecords(roleName);
        const localRecord = localRecords.find((item) => String(item.student_id) === String(record.student_id || record.school_or_emp_id));
        const cashierLabels = { financial_hold_cleared: 'Paid institutional fee', balance_paid: 'Settled finance balance' };
        const source = record.checklist_json || localRecord?.checklist_json || [];
        const defaults = RECORD_CHECKLIST_DEFAULTS[roleName] || RECORD_CHECKLIST_DEFAULTS[record.signatory_role] || [];
        const items = source.length ? source : defaults.map(([requirement_key, label]) => ({ requirement_key, label, is_required: true, checked: false }));
        return items.map((item) => ({
          ...item,
          label: /cashier/i.test(roleName) ? cashierLabels[item.requirement_key] || item.label : item.label,
          checked: Boolean(item.checked),
        }));
      })());
    }
    return checklistCache.get(key);
  };
  const renderRecords = (term = '') => {
    const normalized = term.trim().toLowerCase();
    const visible = records.map((record, index) => ({ record, index })).filter(({ record }) => !normalized || [record.school_or_emp_id, record.student_id, record.email, record.institutional_email, record.status, record.full_name, record.student_name, record.remarks, ...(record.reasons || [])].join(' ').toLowerCase().includes(normalized));
    recordsBody.innerHTML = visible.length ? visible.map(({ record, index }) => '<tr data-record-index="' + index + '" data-record-key="' + escapeHtml(recordKey(record)) + '"><td><strong>' + escapeHtml(record.full_name || 'Student') + '</strong><br><span class="status-badge status-neutral" data-record-status>' + escapeHtml(record.status || 'PENDING') + '</span></td><td>' + escapeHtml(record.email || '—') + '</td><td>' + escapeHtml(record.school_or_emp_id || '') + '</td><td class="records-requirements" data-record-requirements></td><td class="records-actions"><div class="records-row-actions"><button class="button button-secondary button-small" type="button" data-record-edit>Edit</button><button class="button button-primary button-small" type="button" data-record-save>Save</button></div><span class="records-row-feedback" data-record-feedback role="status" aria-live="polite"></span></td></tr>').join('') : '<tr><td colspan="5" class="state state-empty">No matching student records.</td></tr>';
    const renderRowRequirements = (row, items, preserveChanges = false) => {
      const priorChecks = new Map([...row.querySelectorAll('[data-record-requirement]')].map((input) => [input.dataset.recordRequirement, input.checked]));
      const editing = row.classList.contains('is-editing');
      const checklistCell = row.querySelector('[data-record-requirements]');
      checklistCell.replaceChildren();
      if (!items.length) {
        checklistCell.textContent = 'No requirements configured.';
        return;
      }
      for (const item of items) {
        const label = document.createElement('label');
        label.className = 'records-requirement';
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.dataset.recordRequirement = item.requirement_key;
        checkbox.checked = preserveChanges && priorChecks.has(item.requirement_key) ? priorChecks.get(item.requirement_key) : Boolean(item.checked);
        checkbox.dataset.savedChecked = String(item.checked);
        checkbox.disabled = !editing;
        const text = document.createElement('span');
        text.textContent = item.label;
        label.append(checkbox, text);
        checklistCell.append(label);
      }
    };
    for (const { record, index } of visible) {
      const row = recordsBody.querySelector(`[data-record-index="${index}"]`);
      const localDefaults = record.checklist_json?.length ? record.checklist_json
        : (RECORD_CHECKLIST_DEFAULTS[record.role || record.signatory_role] || []).map(([requirement_key, label], sort_order) => ({ requirement_key, label, is_required: true, sort_order, checked: false }));
      renderRowRequirements(row, localDefaults);
      void loadRecordChecklist(record).then((items) => {
        if (!row?.isConnected || row.dataset.checklistSaved === 'true') return;
        renderRowRequirements(row, items, row.classList.contains('is-editing'));
      }).catch((error) => {
        if (!row?.isConnected) return;
        row.querySelector('[data-record-feedback]').textContent = typeof error?.message === 'string' ? `Using local checklist defaults. ${error.message}` : 'Using local checklist defaults; saved checklist could not be loaded.';
      });
    }
  };
  renderRecords();
  const roleLabels = { GUIDANCE: 'Guidance Counselor', LIBRARIAN: 'Librarian', OSAS: 'OSAS', RESEARCH: 'Research', PROGRAM_HEAD: 'Program Head', CASHIER: 'Cashier / Finance', REGISTRAR: 'Registrar' };
  const normalizeStudentRecord = (record) => ({
    ...record,
    role: record.role || roleCode,
    signatory_role: roleLabels[record.role || roleCode] || role,
    student_id: record.student_id || record.school_or_emp_id || record.student_user_id,
    school_or_emp_id: record.student_id || record.school_or_emp_id,
    student_name: record.student_name || record.full_name,
    full_name: record.student_name || record.full_name,
    institutional_email: record.institutional_email || record.email,
    email: record.institutional_email || record.email,
    status: record.status || ((record.checklist_json || []).every((item) => !item.is_required || item.checked) ? 'CLEARED' : 'HOLD'),
  });
  const renderRecordList = () => {
    const count = options.countElement || layout.querySelector('[data-signatory-view="records"] .registrar-count');
    if (count) count.textContent = String(records.length);
    renderRecords(layout.querySelector('[data-signatory-record-search]')?.value || '');
  };
  let masterRecordRevision = 0;
  const refreshRecords = async () => {
    const revisionAtStart = masterRecordRevision;
    workspace.queues ||= {};
    try { workspace.queues.activeStudents = await getActiveStudentDirectory(); }
    catch { workspace.queues.activeStudents = []; }
    const activeStudentsById = new Map();
    for (const student of workspace.queues.activeStudents) {
      const studentId = String(student.student_id || student.school_or_emp_id || '').trim().toUpperCase();
      if (!studentId) continue;
      if (!activeStudentsById.has(studentId)) activeStudentsById.set(studentId, { ...student });
      else {
        const existing = activeStudentsById.get(studentId);
        for (const [key, value] of Object.entries(student)) if ((existing[key] == null || existing[key] === '') && value != null && value !== '') existing[key] = value;
      }
    }
    const activeStudents = [...activeStudentsById.values()];
    workspace.queues.activeStudents = activeStudents;
    const localRecords = filterToActiveStudents((await getLocalSignatoryStudentRecords(roleCode)).map(normalizeStudentRecord), activeStudents);
    const merged = new Map();
    const activeById = new Map();
    const roleLabels = { GUIDANCE: 'Guidance Counselor', LIBRARIAN: 'Librarian', OSAS: 'OSAS', RESEARCH: 'Research', PROGRAM_HEAD: 'Program Head', CASHIER: 'Cashier / Finance', REGISTRAR: 'Registrar' };
    const defaults = RECORD_CHECKLIST_DEFAULTS[role] || [];
    for (const student of activeStudents) {
      const studentId = String(student.student_id || student.school_or_emp_id || '').trim();
      if (!studentId) continue;
      const checklist = defaults.map(([requirement_key, label], sort_order) => ({ requirement_key, label, is_required: true, sort_order, checked: false }));
      const masterRecord = normalizeStudentRecord({
        role: roleCode, signatory_role: roleLabels[roleCode] || role,
        student_id: studentId, school_or_emp_id: studentId,
        student_name: student.full_name || student.student_name || 'Student',
        full_name: student.full_name || student.student_name || 'Student',
        institutional_email: student.institutional_email || student.email || '',
        email: student.institutional_email || student.email || '',
        checklist_json: checklist, status: 'PENDING',
      });
      activeById.set(String(studentId).trim().toUpperCase(), masterRecord);
      merged.set(recordKey(masterRecord), masterRecord);
    }
    const mergeSavedRecord = (record) => {
      const normalized = normalizeStudentRecord(record);
      const key = recordKey(normalized);
      const master = activeById.get(String(normalized.student_id || '').trim().toUpperCase());
      const prior = merged.get(key);
      if (master) merged.set(key, { ...master, ...prior, ...normalized,
        student_id: master.student_id, school_or_emp_id: master.student_id,
        student_name: master.student_name, full_name: master.full_name,
        institutional_email: master.institutional_email, email: master.email,
        checklist_json: Array.isArray(normalized.checklist_json) && normalized.checklist_json.length
          ? normalized.checklist_json : (prior?.checklist_json || master.checklist_json),
      });
    };
    for (const record of filterToActiveStudents(records.map(normalizeStudentRecord), activeStudents)) mergeSavedRecord(record);
    for (const record of localRecords) mergeSavedRecord(record);
    try {
      const remoteRecords = filterToActiveStudents((await getSignatoryStudentRecords(roleCode)).records || [], activeStudents);
      // The API master record is canonical; timestamps from different clocks are not comparable.
      if (revisionAtStart === masterRecordRevision) {
        for (const record of remoteRecords.map(normalizeStudentRecord)) mergeSavedRecord(record);
      }
    } catch { /* Keep the shared local store as the offline fallback. */ }
    records = [...merged.values()].sort((a, b) => String(a.full_name || '').localeCompare(String(b.full_name || '')));
    for (const record of records) checklistCache.set(recordKey(record), Promise.resolve(record.checklist_json || []));
    renderRecordList();
  };
  host.addEventListener('cmdi:signatory-master-record-saved', (event) => {
    const saved = event.detail?.record;
    if (!saved?.student_id) return;
    const roleName = event.detail?.role || roleCode;
    masterRecordRevision += 1;
    event.detail.promise = (async () => {
      await saveLocalSignatoryStudentRecord({
        signatory_role: roleName,
        student_id: saved.student_id,
        student_name: saved.student_name,
        institutional_email: saved.institutional_email,
        checklist_json: saved.checklist_json,
        updated_by: saved.updated_by,
      });
      const normalized = normalizeStudentRecord({ ...saved, role: roleName });
      const key = recordKey(normalized);
      const index = records.findIndex((record) => recordKey(record) === key);
      if (index >= 0) records[index] = normalized;
      else records.push(normalized);
      checklistCache.delete(key);
      checklistCache.set(key, Promise.resolve(normalized.checklist_json || []));
      renderRecordList();
      await refreshRecords();
    })();
  });
  void refreshRecords();
  const storageKey = 'cmdi.signatory.sidebar.collapsed.' + role;
  try { layout.classList.toggle('is-collapsed', localStorage.getItem(storageKey) === 'true'); } catch { /* Sidebar remains usable without local storage. */ }
  const toggleButton = layout.querySelector('[data-signatory-toggle]');
  const initiallyCollapsed = layout.classList.contains('is-collapsed');
  toggleButton.setAttribute('aria-label', initiallyCollapsed ? 'Expand sidebar' : 'Collapse sidebar');
  toggleButton.setAttribute('aria-expanded', String(!initiallyCollapsed));
  toggleButton.title = initiallyCollapsed ? 'Expand sidebar' : 'Collapse sidebar';
  host.addEventListener('input', (event) => {
    if (event.target.matches('[data-signatory-record-search]')) renderRecords(event.target.value);
  });
  host.addEventListener('change', (event) => {
    if (!event.target.matches('[data-record-requirement]')) return;
    const row = event.target.closest('[data-record-index]');
    row?.querySelector('[data-record-feedback]')?.replaceChildren(document.createTextNode('Unsaved changes'));
  });
  host.addEventListener('click', (event) => {
    const editButton = event.target.closest('[data-record-edit]');
    if (editButton) {
      const row = editButton.closest('[data-record-index]');
      const editing = row.classList.toggle('is-editing');
      row.querySelectorAll('[data-record-requirement]').forEach((input) => {
        if (!editing) input.checked = input.dataset.savedChecked === 'true';
        input.disabled = !editing;
      });
      editButton.textContent = 'Edit';
      editButton.title = editing ? 'Cancel requirement edits' : 'Edit requirement checks';
      row.querySelector('[data-record-feedback]').textContent = editing ? 'Edit the requirements, then save.' : '';
      return;
    }
    const saveButton = event.target.closest('[data-record-save]');
    if (saveButton) {
      const row = saveButton.closest('[data-record-index]');
      const record = records[Number(row.dataset.recordIndex)];
      if (row.dataset.saving === 'true') return;
      row.dataset.saving = 'true';
      const feedback = row.querySelector('[data-record-feedback]');
      feedback.textContent = 'Saving checklist locally…';
      const checked_keys = [...row.querySelectorAll('[data-record-requirement]:checked')].map((input) => input.dataset.recordRequirement);
      const requirement_items = [...row.querySelectorAll('[data-record-requirement]')].map((input) => ({
        requirement_key: input.dataset.recordRequirement,
        label: input.closest('label')?.querySelector('span')?.textContent || input.dataset.recordRequirement,
        is_required: true,
      }));
      const reviewer = getSessionUser() || {};
      void (async () => {
        const saveInput = {
          signatory_role: record.role || roleCode,
          student_id: record.student_id || record.school_or_emp_id,
          student_name: record.student_name || record.full_name,
          institutional_email: record.institutional_email || record.email,
          checked_keys,
          checklist_json: requirement_items.map((item) => ({ ...item, checked: checked_keys.includes(item.requirement_key) })),
          updated_by: reviewer.fullName || reviewer.email || 'Staff reviewer',
        };
        let result = null;
        let apiSyncMessage = '';
        await saveLocalSignatoryStudentRecord(saveInput);
        try {
          result = await saveSignatoryStudentRecord(saveInput);
        } catch {
          apiSyncMessage = ' API sync pending; the local checklist is saved.';
        }
        const savedRecord = result?.record;
        record.checklist_json = savedRecord?.checklist_json || saveInput.checklist_json;
        record.updated_at = savedRecord?.updated_at || new Date().toISOString();
        record.updated_by = saveInput.updated_by;
        record.status = savedRecord?.status || (record.checklist_json.every((item) => !item.is_required || item.checked) ? 'CLEARED' : 'HOLD');
        const statusBadge = row.querySelector('[data-record-status]');
        statusBadge.textContent = record.status;
        statusBadge.className = 'status-badge ' + (record.status === 'CLEARED' ? 'status-cleared' : 'status-hold');
        for (const input of row.querySelectorAll('[data-record-requirement]')) {
          input.dataset.savedChecked = String(input.checked);
          input.disabled = true;
        }
        row.dataset.checklistSaved = 'true';
        row.classList.remove('is-editing');
        row.querySelector('[data-record-edit]').textContent = 'Edit';
        row.querySelector('[data-record-edit]').title = 'Edit requirement checks';
        row.querySelectorAll('[data-record-requirement]').forEach((input) => { input.dataset.savedChecked = String(input.checked); });
        row.dataset.checklistSaved = 'true';
        checklistCache.set(recordKey(record), Promise.resolve(record.checklist_json));
        feedback.textContent = `Saved${result?.record?.storage?.persisted ? ' to Supabase' : ' locally'}.${apiSyncMessage}`;
        await enterWorkspace(getSessionUser());
      })().catch((error) => {
        feedback.textContent = typeof error?.message === 'string' ? error.message : 'Checklist could not be saved.';
      }).finally(() => {
        delete row.dataset.saving;
      });
      return;
    }
    if (event.target.closest('[data-open-signatory-checklist]')) {
      layout.querySelector('[data-signatory-panel="queue"]').hidden = false;
      layout.querySelector('[data-signatory-panel="records"]').hidden = true;
      layout.querySelectorAll('[data-signatory-view]').forEach((button) => button.classList.toggle('is-active', button.dataset.signatoryView === 'queue'));
      return;
    }
    const toggle = event.target.closest('[data-signatory-toggle]');
    if (toggle) {
      const collapsed = layout.classList.toggle('is-collapsed');
      toggle.setAttribute('aria-label', collapsed ? 'Expand sidebar' : 'Collapse sidebar');
      toggle.setAttribute('aria-expanded', String(!collapsed));
      toggle.title = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
      try { localStorage.setItem(storageKey, String(collapsed)); } catch { /* Persistence is optional. */ }
      return;
    }
    const nav = event.target.closest('[data-signatory-view]');
    if (!nav) return;
    const view = nav.dataset.signatoryView;
    layout.querySelectorAll('[data-signatory-panel]').forEach((panel) => { panel.hidden = panel.dataset.signatoryPanel !== view; });
    layout.querySelectorAll('[data-signatory-view]').forEach((button) => button.classList.toggle('is-active', button === nav));
  });
}

function buildRegistrarRecordsView(host, workspace) {
  const layout = host.querySelector('.registrar-layout:not(.signatory-layout)');
  const nav = layout?.querySelector('[data-registrar-sidebar] nav');
  const viewHost = layout?.querySelector('.registrar-view-host');
  if (!nav || !viewHost) return;

  const button = nav.querySelector('[data-registrar-view="records"]');
  const panel = viewHost.querySelector('[data-view-panel="records"]');
  if (!button || !panel) return;

  buildSignatoryViews(panel, workspace, 'Registrar', { countElement: button.querySelector('[data-registrar-record-count]') });
  const recordsLayout = panel.querySelector('.signatory-layout');
  recordsLayout?.classList.add('signatory-records-only');
  recordsLayout?.querySelector('.signatory-sidebar')?.remove();
  recordsLayout?.querySelector('[data-signatory-panel="queue"]')?.remove();
  const recordsPanel = recordsLayout?.querySelector('[data-signatory-panel="records"]');
  if (recordsPanel) recordsPanel.hidden = false;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[character]));
}

document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('sync-store')?.addEventListener('click', () => window.location.reload());
  window.addEventListener('cmdi:staff-session-error', (event) => {
    const formMessage = document.getElementById('login-message');
    formMessage.textContent = event.detail?.message || 'Your saved session could not be verified. Sign in again.';
    document.getElementById('auth-view').classList.remove('hidden');
  });
  window.addEventListener('cmdi:staff-logout', () => {
    document.getElementById('workspace-title').textContent = 'Workspace';
    document.getElementById('workspace-subtitle').textContent = 'Sign in to load an assigned work queue.';
  });
  initAuth(enterWorkspace);
});
