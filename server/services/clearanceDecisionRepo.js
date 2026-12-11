// server/services/clearanceDecisionRepo.js
require("dotenv").config();
const { createClient } = require("@supabase/supabase-js");

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

const supabase =
  supabaseUrl && supabaseKey ? createClient(supabaseUrl, supabaseKey) : null;
const ORPHANED_NIKKOLAIASUNCION = Object.freeze({ student_id: '26157', email: 'nikkolaiasuncion@cmdi.edu.ph' });

const CHECKLIST_DEFAULTS = Object.freeze({
  GUIDANCE: [
    ["guidance_hold_cleared", "No active Guidance hold remains"],
    ["counseling_complete", "Required counseling sessions are complete"],
    ["disciplinary_status_clear", "Disciplinary status is clear"],
  ],
  LIBRARIAN: [
    ["no_overdue_books", "No overdue library books remain"],
    ["library_fines_cleared", "Library fines are settled"],
    ["book_inspection_complete", "Any required book inspection is complete"],
  ],
  OSAS: [
    ["osas_hold_cleared", "No active OSAS hold remains"],
    ["school_property_returned", "School property has been returned"],
    ["community_service_complete", "Required community service is complete"],
    ["exit_survey_complete", "Exit survey is complete"],
  ],
  RESEARCH: [
    ["final_manuscript_submitted", "Final research manuscript is submitted or exempt"],
    ["plagiarism_check_complete", "Plagiarism check is complete"],
    ["adviser_signoff_complete", "Adviser sign-off is complete"],
  ],
  PROGRAM_HEAD: [
    ["academic_hold_cleared", "No active academic hold remains"],
    ["grades_complete", "Required grades are complete"],
    ["curriculum_audit_complete", "Curriculum audit is complete"],
  ],
  CASHIER: [
    ["financial_hold_cleared", "Paid institutional fee"],
    ["balance_paid", "Settled finance balance"],
    ["promissory_note_resolved", "Promissory note is resolved or not applicable"],
    ["scholarship_verified", "Scholarship status is verified or not applicable"],
  ],
  REGISTRAR: [
    ["admission_credentials_complete", "Admission credentials are complete"],
    ["upstream_clearances_approved", "Required upstream clearances are approved"],
    ["student_records_consistent", "Student records have no unresolved discrepancy"],
  ],
});
const memoryRequirementChecks = new Map();
const memoryStudentRecords = new Map();

function studentRecordKey(role, studentId) {
  return `${role}:${String(studentId).trim().toUpperCase()}`;
}

function defaultStudentRecord(role, studentId, studentName, institutionalEmail, checked = false) {
  return {
    student_id: String(studentId), student_name: studentName, institutional_email: institutionalEmail, role,
    checklist_json: fallbackRequirements(role).map((item) => ({
      requirement_key: item.requirement_key,
      label: item.label,
      is_required: item.is_required,
      checked,
    })),
    updated_by: 'System seed', updated_at: new Date(0).toISOString(),
  };
}

function seedTestStudentRecords() {
  const profiles = [
    { student_id: '01-COLL-24-1233', student_name: 'Malabanan', institutional_email: 'malabanan@cmdi.edu.ph' },
    { student_id: '01-COLL-24-1234', student_name: 'Paulene Azel Rico', institutional_email: 'paulene@cmdi.edu.ph' },
  ];
  for (const role of Object.keys(CHECKLIST_DEFAULTS)) {
    for (const profile of profiles) {
      const row = defaultStudentRecord(role, profile.student_id, profile.student_name, profile.institutional_email, true);
      if (profile.student_id === '01-COLL-24-1234' && role === 'CASHIER') {
        const balance = row.checklist_json.find((item) => item.requirement_key === 'balance_paid');
        if (balance) balance.checked = false;
      }
      const key = studentRecordKey(role, profile.student_id);
      if (!memoryStudentRecords.has(key)) memoryStudentRecords.set(key, row);
    }
  }
}

function requirementCheckKey(requestId, role, requirementKey) {
  return `${requestId}:${role}:${requirementKey}`;
}

function fallbackRequirements(role) {
  return (CHECKLIST_DEFAULTS[role] || []).map(([requirement_key, label], index) => ({
    role, requirement_key, label, is_required: true, sort_order: index + 1,
  }));
}

function normalizeChecklistItems(items, role) {
  const source = Array.isArray(items) ? items : items && typeof items === 'object'
    ? Object.entries(items).map(([requirement_key, value]) => ({ requirement_key, ...(typeof value === 'object' ? value : { checked: value }) }))
    : [];
  const byKey = new Map(source.map((item) => [String(item.requirement_key || ''), item]));
  return fallbackRequirements(role).map((required) => {
    const stored = byKey.get(required.requirement_key);
    return {
      requirement_key: required.requirement_key,
      label: String(stored?.label || required.label),
      is_required: stored?.is_required !== false && required.is_required !== false,
      checked: stored?.checked === true,
    };
  });
}

function normalizeStoredRole(value) {
  const role = String(value || '').trim().toUpperCase().replace(/[\s/-]+/g, '_');
  if (role === 'GUIDANCE_COUNSELOR') return 'GUIDANCE';
  if (role === 'CASHIER_FINANCE') return 'CASHIER';
  return role;
}

async function getSignatoryStudentRecord({ role, student_id }) {
  if (!student_id) return null;
  if (isOrphanedNikkolaiRecord({ student_id })) return null;
  seedTestStudentRecords();
  if (supabase) {
    try {
      const { data, error } = await supabase.from('signatory_student_records')
        .select('id, student_id, student_name, institutional_email, role, checklist_json, updated_by, updated_at')
        .eq('role', role).eq('student_id', String(student_id)).maybeSingle();
      if (!error && data) return { ...data, checklist_json: normalizeChecklistItems(data.checklist_json, role) };
    } catch { /* Continue with the shared in-process fallback. */ }
  }
  const row = memoryStudentRecords.get(studentRecordKey(role, student_id));
  return row ? { ...row, checklist_json: normalizeChecklistItems(row.checklist_json, role) } : null;
}

async function listSignatoryStudentRecords(role) {
  seedTestStudentRecords();
  const records = new Map([...memoryStudentRecords.entries()]
    .filter(([key]) => key.startsWith(`${role}:`))
    .map(([, row]) => [String(row.student_id), row]));
  if (supabase) {
    try {
      const { data, error } = await supabase.from('signatory_student_records')
        .select('id, student_id, student_name, institutional_email, role, checklist_json, updated_by, updated_at')
        .eq('role', role).order('student_name', { ascending: true });
      if (!error && Array.isArray(data)) {
        for (const row of data) records.set(String(row.student_id), row);
      }
    } catch { /* Return the shared in-process fallback records. */ }
  }
  const activeStudents = await getActiveCmdiStudents();
  const activeIds = new Set(activeStudents.map((student) => String(student.student_id || '').trim().toUpperCase()).filter(Boolean));
  return [...records.values()].map((row) => ({
    ...row,
    checklist_json: normalizeChecklistItems(row.checklist_json, role),
    status: normalizeChecklistItems(row.checklist_json, role).every((item) => !item.is_required || item.checked) ? 'CLEARED' : 'HOLD',
  })).filter((row) => !isOrphanedNikkolaiRecord(row) && activeIds.has(String(row.student_id || '').trim().toUpperCase()))
    .sort((a, b) => String(a.student_name || '').localeCompare(String(b.student_name || '')));
}

function isOrphanedNikkolaiRecord(row = {}) {
  return String(row.student_id || row.school_or_emp_id || '').trim().toUpperCase() === ORPHANED_NIKKOLAIASUNCION.student_id
    || String(row.institutional_email || row.email || '').trim().toLowerCase() === ORPHANED_NIKKOLAIASUNCION.email
    || String(row.request_id || '').trim() === ORPHANED_NIKKOLAIASUNCION.student_id;
}

async function purgeOrphanedNikkolaiRecords() {
  for (const [key, row] of memoryStudentRecords.entries()) if (isOrphanedNikkolaiRecord(row)) memoryStudentRecords.delete(key);
  for (const [key, row] of memoryRequirementChecks.entries()) if (isOrphanedNikkolaiRecord(row)) memoryRequirementChecks.delete(key);
  if (!supabase) return { purged: true, source: 'memory' };

  const { data, error } = await supabase.from('cmdi_store').select('payload').eq('store_key', 'main_db').maybeSingle();
  if (error) throw error;
  if (data?.payload) {
    const state = data.payload;
    const users = (state.users || []).filter((row) => String(row.school_or_emp_id || row.student_id || '').trim().toUpperCase() === ORPHANED_NIKKOLAIASUNCION.student_id
      || String(row.email || row.institutional_email || '').trim().toLowerCase() === ORPHANED_NIKKOLAIASUNCION.email);
    const userIds = new Set(users.map((row) => String(row.id)));
    const requests = state.requests || [];
    const requestIds = new Set(requests.filter((row) => String(row.id) === ORPHANED_NIKKOLAIASUNCION.student_id
      || isOrphanedNikkolaiRecord(row) || (row.student_user_id != null && userIds.has(String(row.student_user_id)))).map((row) => String(row.id)));
    requestIds.add(ORPHANED_NIKKOLAIASUNCION.student_id);
    const matches = (row) => isOrphanedNikkolaiRecord(row)
      || (row.student_user_id != null && userIds.has(String(row.student_user_id)))
      || (row.user_id != null && userIds.has(String(row.user_id)))
      || (row.request_id != null && requestIds.has(String(row.request_id)));
    let changed = false;
    for (const key of ['requests', 'clearances', 'signatory_student_records', 'student_requirement_checks', 'notifications', 'payments']) {
      if (!Array.isArray(state[key])) continue;
      const filtered = key === 'requests' ? state[key].filter((row) => !requestIds.has(String(row.id)) && !matches(row)) : state[key].filter((row) => !matches(row));
      if (filtered.length !== state[key].length) changed = true;
      state[key] = filtered;
    }
    if (changed) {
      const { error: saveError } = await supabase.from('cmdi_store').upsert({ store_key: 'main_db', payload: state }, { onConflict: 'store_key' });
      if (saveError) throw saveError;
    }
  }

  const tableFilters = [
    ['signatory_student_records', [['student_id', 'eq'], ['institutional_email', 'ilike']]],
    ['signatory_checklists', [['student_id', 'eq'], ['email', 'ilike']]],
    ['student_requirement_checks', [['student_id', 'eq'], ['request_id', 'eq']]],
    ['clearance_decisions', [['student_id', 'eq'], ['request_id', 'eq']]],
  ];
  for (const [table, filters] of tableFilters) for (const [column, operator] of filters) {
    const value = column === 'institutional_email' || column === 'email'
      ? ORPHANED_NIKKOLAIASUNCION.email : ORPHANED_NIKKOLAIASUNCION.student_id;
    const query = supabase.from(table).delete();
    const { error: deleteError } = await query[operator](column, value);
    if (deleteError && !['PGRST204', 'PGRST205', '42P01', '42703'].includes(deleteError.code)) throw deleteError;
  }
  return { purged: true, source: 'supabase' };
}

async function getActiveCmdiStudents() {
  if (!supabase) return [];
  try {
    const { data, error } = await supabase.from('cmdi_store').select('payload').eq('store_key', 'main_db').maybeSingle();
    if (error || !data?.payload) return [];
    const state = data.payload;
    const users = state.users || [];
    return (state.students || []).filter((student) => {
      const user = users.find((item) => String(item.id) === String(student.user_id)
        || String(item.school_or_emp_id || '').trim().toUpperCase() === String(student.student_id || '').trim().toUpperCase());
      const tombstoned = (state.student_master_tombstones || []).some((item) =>
        (item.student_id && String(item.student_id).trim().toUpperCase() === String(student.student_id || '').trim().toUpperCase())
        || (item.email && String(item.email).trim().toLowerCase() === String(student.institutional_email || '').trim().toLowerCase()));
      return !tombstoned && student.is_active !== false && (!user || (user.is_active !== false && user.student_master_deleted !== true));
    });
  } catch { return []; }
}

async function saveSignatoryStudentRecord({ role, student_id, student_name, institutional_email, checked_keys, checklist_json, updated_by }) {
  if (!student_id) {
    const error = new Error('student_id is required.');
    error.status = 400;
    throw error;
  }
  const existing = await getSignatoryStudentRecord({ role, student_id });
  const requirements = fallbackRequirements(role);
  const checked = new Set((checked_keys || []).map(String));
  const validKeys = new Set(requirements.map((item) => item.requirement_key));
  const unknown = [...checked].filter((key) => !validKeys.has(key));
  if (unknown.length) {
    const error = new Error(`Unknown checklist requirement key(s): ${unknown.join(', ')}`);
    error.status = 400;
    throw error;
  }
  const source = checklist_json || existing?.checklist_json;
  const row = {
    student_id: String(student_id).trim(),
    student_name: String(student_name || existing?.student_name || '').trim() || null,
    institutional_email: String(institutional_email || existing?.institutional_email || '').trim().toLowerCase() || null,
    role,
    checklist_json: normalizeChecklistItems(source, role).map((item) => ({
      ...item,
      checked: checked_keys ? checked.has(item.requirement_key) : item.checked,
    })),
    updated_by: updated_by || null,
    updated_at: new Date().toISOString(),
  };
  memoryStudentRecords.set(studentRecordKey(role, row.student_id), row);
  let storage = { persisted: false, source: 'memory_fallback' };
  if (supabase) {
    try {
      const { data, error } = await supabase.from('signatory_student_records')
        .upsert(row, { onConflict: 'role,student_id' })
        .select('id, student_id, student_name, institutional_email, role, checklist_json, updated_by, updated_at')
        .single();
      if (error) throw error;
      storage = { persisted: true, source: 'supabase' };
      return { ...data, checklist_json: normalizeChecklistItems(data.checklist_json, role), storage };
    } catch (error) {
      storage = { persisted: false, source: 'memory_fallback', error: error.message };
    }
  }
  return { ...row, storage };
}

async function provisionStudentSignatoryRecords({ student_id, student_name, institutional_email, updated_by = 'SUPER_ADMIN' }) {
  const records = [];
  for (const role of Object.keys(CHECKLIST_DEFAULTS)) {
    records.push(await saveSignatoryStudentRecord({
      role, student_id, student_name, institutional_email,
      checked_keys: [], updated_by,
    }));
  }
  return records;
}

async function updateStudentSignatoryIdentity({ old_student_id, student_id, student_name, institutional_email, updated_by = 'SUPER_ADMIN' }) {
  const roles = Object.keys(CHECKLIST_DEFAULTS);
  const existingRows = new Map();
  for (const key of [old_student_id, student_id].filter(Boolean)) {
    for (const role of roles) {
      const record = await getSignatoryStudentRecord({ role, student_id: key });
      if (record && !existingRows.has(role)) existingRows.set(role, record);
    }
  }
  const records = [];
  for (const role of roles) {
    const existing = existingRows.get(role);
    const record = await saveSignatoryStudentRecord({
      role, student_id, student_name, institutional_email,
      checklist_json: existing?.checklist_json || fallbackRequirements(role).map((item) => ({ ...item, checked: false })),
      updated_by,
    });
    records.push(record);
  }
  if (old_student_id && String(old_student_id) !== String(student_id)) {
    if (supabase) {
      const { error } = await supabase.from('signatory_student_records').delete().eq('student_id', String(old_student_id));
      if (error) throw error;
    }
    for (const [key] of memoryStudentRecords) {
      if (key.endsWith(`:${String(old_student_id).trim().toUpperCase()}`)) memoryStudentRecords.delete(key);
    }
  }
  return records;
}

async function deleteStudentSignatoryRecords(studentId, email = '') {
  const studentKey = String(studentId || '').trim();
  const emailKey = String(email || '').trim().toLowerCase();
  const ids = [...new Set([studentKey].filter(Boolean))];
  const requestIds = new Set();
  if (supabase) {
    const { data: storeData } = await supabase.from('cmdi_store').select('payload').eq('store_key', 'main_db').maybeSingle();
    const state = storeData?.payload || {};
    const userIds = new Set((state.users || []).filter((user) =>
      (studentKey && String(user.school_or_emp_id || '').trim().toUpperCase() === studentKey.toUpperCase())
      || (emailKey && String(user.email || '').trim().toLowerCase() === emailKey)).map((user) => String(user.id)));
    for (const request of state.requests || []) {
      if (userIds.has(String(request.student_user_id))
        || (studentKey && [request.student_id, request.school_or_emp_id].some((value) => String(value || '').trim().toUpperCase() === studentKey.toUpperCase()))
        || (emailKey && [request.email, request.institutional_email].some((value) => String(value || '').trim().toLowerCase() === emailKey))) requestIds.add(String(request.id));
    }
    for (const [table, columns] of [
      ['signatory_student_records', ['student_id', 'institutional_email']],
      ['signatory_checklists', ['student_id', 'email']],
      ['student_requirement_checks', ['student_id']],
    ]) {
      for (const column of columns) {
        const values = column === 'student_id' ? ids : (emailKey ? [emailKey] : []);
        if (!values.length) continue;
        const { error } = await supabase.from(table).delete().in(column, values);
        if (error && !['PGRST204', 'PGRST205', '42P01', '42703'].includes(error.code)) throw error;
      }
    }
    if (requestIds.size) {
      const { error } = await supabase.from('student_requirement_checks').delete().in('request_id', [...requestIds]);
      if (error && !['PGRST204', 'PGRST205', '42P01', '42703'].includes(error.code)) throw error;
    }
    const { error } = await supabase.from('clearance_decisions').delete().in('student_id', [...ids, ...(emailKey ? [emailKey] : [])]);
    if (error && !['PGRST204', 'PGRST205', '42P01', '42703'].includes(error.code)) throw error;
  }
  for (const [key, row] of memoryStudentRecords) {
    if (ids.some((id) => key.endsWith(`:${id.trim().toUpperCase()}`))
      || (emailKey && String(row.institutional_email || '').trim().toLowerCase() === emailKey)) memoryStudentRecords.delete(key);
  }
  for (const [key, row] of memoryRequirementChecks) {
    if ([...requestIds].some((requestId) => key.startsWith(`${requestId}:`))
      || (studentKey && String(row.student_id || '').trim().toUpperCase() === studentKey.toUpperCase())
      || (emailKey && String(row.institutional_email || row.email || '').trim().toLowerCase() === emailKey)) memoryRequirementChecks.delete(key);
  }
}

async function syncCmdiStudentIdentity({ old_student_id, old_email, student_id, student_name, institutional_email, program_level, program, deleted = false }) {
  if (!supabase) return { persisted: false, source: 'memory_fallback' };
  const { data, error } = await supabase.from('cmdi_store').select('payload').eq('store_key', 'main_db').maybeSingle();
  if (error) throw error;
  if (!data?.payload) return { persisted: false, source: 'supabase_store_missing' };
  const state = data.payload;
  const norm = (value) => String(value || '').trim().toLowerCase();
  const idKey = norm(old_student_id || student_id).toUpperCase();
  const emailKey = norm(old_email || institutional_email);
  state.student_master_tombstones ||= [];
  if (!deleted) state.student_master_tombstones = state.student_master_tombstones.filter((item) =>
    norm(item.student_id).toUpperCase() !== idKey && norm(item.email) !== norm(institutional_email));
  const user = (state.users || []).find((item) =>
    (old_student_id && norm(item.school_or_emp_id).toUpperCase() === norm(old_student_id).toUpperCase())
    || (student_id && norm(item.school_or_emp_id).toUpperCase() === norm(student_id).toUpperCase())
    || (deleted && emailKey && norm(item.email) === emailKey));
  if (user) {
    if (deleted) { user.student_master_deleted = true; user.is_active = false; }
    else {
      Object.assign(user, {
        full_name: student_name,
        school_or_emp_id: student_id,
        email: institutional_email,
        program_level,
        strand_or_course: program || null,
        student_master_deleted: false,
      });
      for (const request of state.requests || []) {
        if (String(request.student_user_id) !== String(user.id)) continue;
        request.student_id = student_id;
        request.school_or_emp_id = student_id;
        request.student_name = student_name;
        request.email = institutional_email;
      }
    }
  }
  if (deleted) {
    const requestIds = new Set((state.requests || []).filter((request) =>
      (user && String(request.student_user_id) === String(user.id))
      || (idKey && norm(request.student_id || request.school_or_emp_id).toUpperCase() === idKey)
      || (emailKey && norm(request.email || request.institutional_email) === emailKey)).map((request) => String(request.id)));
    const userIds = new Set((state.users || []).filter((item) => (idKey && norm(item.school_or_emp_id).toUpperCase() === idKey)
      || (emailKey && norm(item.email) === emailKey)).map((item) => String(item.id)));
    if (user) userIds.add(String(user.id));
    state.student_master_tombstones ||= [];
    if (!state.student_master_tombstones.some((item) => norm(item.student_id).toUpperCase() === idKey && norm(item.email) === emailKey)) {
      state.student_master_tombstones.push({ student_id: old_student_id || student_id || '', email: emailKey, deleted_at: new Date().toISOString() });
    }
    state.users = (state.users || []).filter((item) => !userIds.has(String(item.id)));
    state.requests = (state.requests || []).filter((request) => !requestIds.has(String(request.id)));
    state.students = (state.students || []).filter((student) => (!idKey || norm(student.student_id || student.school_or_emp_id).toUpperCase() !== idKey)
      && (!emailKey || norm(student.institutional_email || student.email) !== emailKey)
      && !(user && String(student.user_id) === String(user.id)));
    state.signatory_student_records = (state.signatory_student_records || []).filter((row) => (!idKey || norm(row.student_id).toUpperCase() !== idKey) && (!emailKey || norm(row.institutional_email) !== emailKey));
    state.student_requirement_checks = (state.student_requirement_checks || []).filter((row) => (!idKey || norm(row.student_id).toUpperCase() !== idKey)
      && (!emailKey || norm(row.institutional_email || row.email) !== emailKey) && !requestIds.has(String(row.request_id)));
    state.clearances = (state.clearances || []).filter((row) => !userIds.has(String(row.student_user_id)) && !requestIds.has(String(row.request_id)));
    for (const key of ['payments', 'notifications']) {
      if (!Array.isArray(state[key])) continue;
      state[key] = state[key].filter((row) => !userIds.has(String(row.user_id || row.student_user_id))
        && !requestIds.has(String(row.request_id))
        && (!idKey || norm(row.student_id || row.school_or_emp_id).toUpperCase() !== idKey)
        && (!emailKey || norm(row.email || row.institutional_email) !== emailKey));
    }
    for (const key of ['guidance', 'guidance_records', 'guidance_clearance_records', 'guidance_store']) {
      const store = state[key];
      if (Array.isArray(store)) state[key] = store.filter((row) => (!idKey || norm(row.student_id || row.school_or_emp_id).toUpperCase() !== idKey)
        && (!emailKey || norm(row.email || row.institutional_email) !== emailKey));
      else if (store && typeof store === 'object') {
        for (const [storeKey, value] of Object.entries(store)) {
          if ((idKey && norm(storeKey).toUpperCase() === idKey) || (emailKey && norm(storeKey) === emailKey) || requestIds.has(String(storeKey))
              || (value && typeof value === 'object' && ((idKey && norm(value.student_id || value.school_or_emp_id).toUpperCase() === idKey)
                || (emailKey && norm(value.email || value.institutional_email) === emailKey)))) delete store[storeKey];
        }
      }
    }
  }
  const { error: saveError } = await supabase.from('cmdi_store').upsert({ store_key: 'main_db', payload: state }, { onConflict: 'store_key' });
  if (saveError) throw saveError;
  if (!deleted && old_student_id && String(old_student_id) !== String(student_id)) {
    const { error: decisionError } = await supabase.from('clearance_decisions')
      .update({ student_id: String(student_id) }).eq('student_id', String(old_student_id));
    if (decisionError) throw decisionError;
  }
  return { persisted: true, source: 'supabase' };
}

async function reconcileMikaellaCmdiStore() {
  await purgeOrphanedNikkolaiRecords();
  const student = { student_id: '01-COLL-24-1232', student_name: 'Mikaella Atienza',
    institutional_email: 'mikaella@cmdi.edu.ph', program_level: 'COLLEGE', program: 'BSIS' };
  const orphanId = '01-COLL-24-9999';
  if (supabase) {
    const { data, error } = await supabase.from('cmdi_store').select('payload').eq('store_key', 'main_db').maybeSingle();
    if (error) throw error;
    if (data?.payload) {
      const state = data.payload;
      const normId = (value) => String(value || '').trim().toUpperCase();
      const normEmail = (value) => String(value || '').trim().toLowerCase();
      const mikaellaDeleted = (state.student_master_tombstones || []).some((item) =>
        (item.student_id && normId(item.student_id) === student.student_id)
        || (item.email && normEmail(item.email) === student.institutional_email));
      const orphanUsers = (state.users || []).filter((user) => normId(user.school_or_emp_id || user.student_id) === orphanId);
      const deletedMikaellaUsers = mikaellaDeleted ? (state.users || []).filter((user) =>
        normId(user.school_or_emp_id || user.student_id) === student.student_id || normEmail(user.email) === student.institutional_email) : [];
      const userIds = new Set([...orphanUsers, ...deletedMikaellaUsers].map((user) => String(user.id)));
      let canonicalUser = (state.users || []).find((user) => normId(user.school_or_emp_id || user.student_id) === student.student_id);
      for (const user of orphanUsers) {
        if (!mikaellaDeleted && !canonicalUser && normEmail(user.email) === student.institutional_email) {
          Object.assign(user, { full_name: student.student_name, school_or_emp_id: student.student_id, student_id: student.student_id,
            email: student.institutional_email, program_level: student.program_level, strand_or_course: student.program,
            is_active: true, student_master_deleted: false });
          canonicalUser = user;
        } else {
          user.is_active = false;
          user.student_master_deleted = true;
        }
      }
      const orphanRequests = new Set((state.requests || []).filter((request) => userIds.has(String(request.student_user_id))
        || normId(request.student_id || request.school_or_emp_id) === orphanId
        || (mikaellaDeleted && (normId(request.student_id || request.school_or_emp_id) === student.student_id
          || normEmail(request.email || request.institutional_email) === student.institutional_email))).map((request) => String(request.id)));
      state.requests = (state.requests || []).filter((request) => !orphanRequests.has(String(request.id)));
      state.users = (state.users || []).filter((user) => normId(user.school_or_emp_id || user.student_id) !== orphanId
        && !(mikaellaDeleted && (normId(user.school_or_emp_id || user.student_id) === student.student_id || normEmail(user.email) === student.institutional_email)));
      state.students ||= [];
      state.students = state.students.filter((row) => normId(row.student_id || row.school_or_emp_id) !== orphanId
        && !(mikaellaDeleted && (normId(row.student_id || row.school_or_emp_id) === student.student_id || normEmail(row.institutional_email || row.email) === student.institutional_email)));
      const matches = state.students.filter((row) => normId(row.student_id || row.school_or_emp_id) === student.student_id);
      const master = matches.find((row) => canonicalUser && String(row.user_id) === String(canonicalUser.id)) || matches[0];
      state.students = state.students.filter((row) => normId(row.student_id || row.school_or_emp_id) !== student.student_id || row === master);
      if (!mikaellaDeleted) {
        if (master) Object.assign(master, { ...student, user_id: canonicalUser?.id || master.user_id || null });
        else state.students.push({ id: Number(state.counters?.studentMaster || 1), ...student, user_id: canonicalUser?.id || null, created_at: new Date().toISOString() });
      }
      state.signatory_student_records = (state.signatory_student_records || []).filter((row) => normId(row.student_id) !== orphanId
        && !(mikaellaDeleted && (normId(row.student_id) === student.student_id || normEmail(row.institutional_email) === student.institutional_email)));
      state.student_requirement_checks = (state.student_requirement_checks || []).filter((row) => normId(row.student_id) !== orphanId
        && !(mikaellaDeleted && (normId(row.student_id) === student.student_id || normEmail(row.email || row.institutional_email) === student.institutional_email))
        && !orphanRequests.has(String(row.request_id)));
      state.clearances = (state.clearances || []).filter((row) => !userIds.has(String(row.student_user_id)) && !orphanRequests.has(String(row.request_id)));
      for (const key of ['guidance', 'guidance_records', 'guidance_clearance_records', 'guidance_store']) {
        const store = state[key];
        if (Array.isArray(store)) state[key] = store.filter((row) => normId(row.student_id || row.school_or_emp_id) !== orphanId
          && !(mikaellaDeleted && (normId(row.student_id || row.school_or_emp_id) === student.student_id
            || normEmail(row.email || row.institutional_email) === student.institutional_email)));
        else if (store && typeof store === 'object') for (const [storeKey, value] of Object.entries(store)) {
          if (normId(storeKey) === orphanId || (mikaellaDeleted && (normId(storeKey) === student.student_id || normEmail(storeKey) === student.institutional_email))
            || orphanRequests.has(String(storeKey)) || (value && typeof value === 'object'
              && (normId(value.student_id || value.school_or_emp_id) === orphanId
                || (mikaellaDeleted && (normId(value.student_id || value.school_or_emp_id) === student.student_id
                  || normEmail(value.email || value.institutional_email) === student.institutional_email))))) delete store[storeKey];
        }
      }
      state.counters ||= {};
      state.counters.studentMaster = Math.max(Number(state.counters.studentMaster || 1), ...state.students.map((row) => Number(row.id || 0) + 1));
      const { error: saveError } = await supabase.from('cmdi_store').upsert({ store_key: 'main_db', payload: state }, { onConflict: 'store_key' });
      if (saveError) throw saveError;
      if (mikaellaDeleted) {
        await deleteStudentSignatoryRecords(orphanId);
        await deleteStudentSignatoryRecords(student.student_id, student.institutional_email);
        return { seeded: false, reason: 'student_identity_tombstoned' };
      }
    }
    for (const table of ['signatory_student_records', 'signatory_checklists', 'clearance_decisions']) {
      const { error: deleteError } = await supabase.from(table).delete().eq('student_id', orphanId);
      if (deleteError && !['PGRST204', 'PGRST205', '42P01', '42703'].includes(deleteError.code)) throw deleteError;
    }
  }
  return provisionStudentSignatoryRecords({ ...student, updated_by: 'SUPER_ADMIN' });
}

async function getCmdiStudentRequests(role) {
  if (!supabase) return [];
  try {
    const { data, error } = await supabase.from("cmdi_store").select("payload").eq("store_key", "main_db").maybeSingle();
    if (error || !data?.payload) return [];
    const state = data.payload;
    const users = new Map((state.users || []).map((user) => [String(user.id), user]));
    const catalog = new Map((state.catalog || []).map((item) => [String(item.id), item]));
    const activeStudents = await getActiveCmdiStudents();
    const activeIds = new Set(activeStudents.map((student) => String(student.student_id || '').trim().toUpperCase()).filter(Boolean));
    return (state.requests || []).filter((request) => {
      if (isOrphanedNikkolaiRecord(request)) return false;
      if (["RELEASED", "CANCELLED", "CANCELED"].includes(String(request.workflow_stage || request.status || "").toUpperCase())) return false;
      const student = users.get(String(request.student_user_id)) || {};
      if (student.is_active === false || student.student_master_deleted === true
          || !activeIds.has(String(student.school_or_emp_id || request.student_id || '').trim().toUpperCase())) return false;
      const document = catalog.get(String(request.document_id)) || {};
      const requiredSignatories = request.required_signatories || document.required_signatories || [];
      const roleIsRequired = requiredSignatories.some((name) => normalizeStoredRole(name) === normalizeStoredRole(role));
      return roleIsRequired && (request.clearance_tier || document.clearance_tier || "NONE") !== "NONE";
    })
      .map((request) => {
        const user = users.get(String(request.student_user_id)) || {};
        const document = catalog.get(String(request.document_id)) || {};
        return {
          request_id: request.id,
          requestId: request.id,
          tracking_code: request.tracking_code,
          trackingCode: request.tracking_code,
          student_id: user.school_or_emp_id || request.student_id || request.student_user_id,
          student_user_id: request.student_user_id,
          studentId: user.school_or_emp_id || request.student_id || request.student_user_id,
          student_name: user.full_name,
          studentName: user.full_name,
          school_or_emp_id: user.school_or_emp_id,
          level: user.program_level,
          document_type: String(document.code || request.document_type || "DIPLOMA").replace("FORM-137", "FORM_137"),
          documentType: String(document.code || request.document_type || "DIPLOMA").replace("FORM-137", "FORM_137"),
          workflow_stage: request.workflow_stage,
          required_roles: request.required_signatories || [],
        };
      });
  } catch {
    return [];
  }
}

async function isRequestCancelled(requestId) {
  if (!supabase) return false;
  const { data, error } = await supabase.from('cmdi_store').select('payload').eq('store_key', 'main_db').maybeSingle();
  if (error) throw error;
  const request = (data?.payload?.requests || []).find((item) => String(item.id) === String(requestId));
  return Boolean(request && [request.status, request.workflow_stage].some((value) =>
    ['CANCELLED', 'CANCELED'].includes(String(value || '').trim().toUpperCase().replaceAll(' ', '_'))));
}

async function getSignatoryChecklist({ role, request_id, student_id, document_type }) {
  let requirements = [];
  if (supabase) {
    try {
      const { data, error } = await supabase.from("signatory_requirements")
        .select("role, document_type, requirement_key, label, is_required, sort_order")
        .eq("role", role).eq("document_type", document_type).order("sort_order", { ascending: true });
      if (!error && Array.isArray(data)) requirements = data;
    } catch { /* Use the built-in checklist if Supabase is unavailable. */ }
  }
  if (!requirements.length) requirements = fallbackRequirements(role);

  const studentRecord = await getSignatoryStudentRecord({ role, student_id });
  let saved = [];
  if (studentRecord) {
    saved = studentRecord.checklist_json.map((item) => ({ ...item, checked_by: studentRecord.updated_by, updated_at: studentRecord.updated_at }));
  }
  if (!studentRecord && supabase) {
    try {
      const { data, error } = await supabase.from("student_requirement_checks")
        .select("requirement_key, checked, checked_by, updated_at")
        // request_id is the stable link across internal user IDs and institutional student IDs.
        .eq("request_id", String(request_id)).eq("role", role);
      if (!error && Array.isArray(data)) saved = data;
    } catch { /* Use the local/in-memory checklist state. */ }
    // Older Records saves can be keyed to a prior request for the same student.
    // Reuse those per-student requirements when this request has no rows yet.
    if (!saved.length) {
      try {
        const { data, error } = await supabase.from("student_requirement_checks")
          .select("requirement_key, checked, checked_by, updated_at")
          .eq("student_id", String(student_id)).eq("role", role);
        if (!error && Array.isArray(data)) saved = data;
      } catch { /* Use the local/in-memory checklist state. */ }
    }
  }
  if (!studentRecord && !saved.length) {
    saved = requirements.map((item) => memoryRequirementChecks.get(requirementCheckKey(request_id, role, item.requirement_key))).filter(Boolean);
    if (!saved.length) {
      saved = [...memoryRequirementChecks.values()].filter((row) =>
        String(row.student_id) === String(student_id) && row.role === role);
    }
  }
  const savedByKey = new Map(saved.map((item) => [item.requirement_key, item]));
  const checklistItems = requirements.map((item) => {
    const check = savedByKey.get(item.requirement_key);
    return { ...item, checked: Boolean(check?.checked), checked_by: check?.checked_by || null, updated_at: check?.updated_at || null };
  });
  const studentRequests = await getCmdiStudentRequests(role);
  return {
    request_id: String(request_id),
    student_id: String(student_id),
    document_type,
    role,
    students: studentRequests,
    items: checklistItems,
    has_saved_checks: Boolean(studentRecord) || saved.length > 0,
    student_record_found: Boolean(studentRecord),
  };
}

async function saveSignatoryChecklist({ role, request_id, student_id, document_type, checked_keys, checklist_json, checked_by, student_name, institutional_email }) {
  const checklist = await getSignatoryChecklist({ role, request_id, student_id, document_type });
  const checked = new Set(checked_keys);
  const validKeys = new Set(checklist.items.map((item) => item.requirement_key));
  const unknownKeys = [...checked].filter((key) => !validKeys.has(key));
  const submittedKeys = Array.isArray(checklist_json) ? checklist_json.map((item) => String(item.requirement_key || '')) : [];
  const unknownSubmittedKeys = submittedKeys.filter((key) => !validKeys.has(key));
  if (unknownKeys.length || unknownSubmittedKeys.length) {
    const error = new Error(`Unknown checklist requirement key(s): ${[...unknownKeys, ...unknownSubmittedKeys].join(", ")}`);
    error.status = 400;
    throw error;
  }
  const now = new Date().toISOString();
  const rows = checklist.items.map((item) => ({
    request_id: String(request_id), student_id: String(student_id), role,
    requirement_key: item.requirement_key, checked: checked.has(item.requirement_key),
    checked_by: checked_by || null, updated_at: now,
  }));
  const studentRecord = await saveSignatoryStudentRecord({
    role, student_id, student_name, institutional_email, checked_keys,
    checklist_json: checklist.items.map((item) => {
      const submitted = Array.isArray(checklist_json) && checklist_json.find((entry) => String(entry.requirement_key) === item.requirement_key);
      return { ...item, ...(submitted || {}), checked: submitted ? submitted.checked === true : checked.has(item.requirement_key) };
    }),
    updated_by: checked_by,
  });
  for (const row of rows) memoryRequirementChecks.set(requirementCheckKey(request_id, role, row.requirement_key), row);
  const fallback = { persisted: false, source: "memory_fallback" };
  let storage = fallback;
  if (supabase) {
    try {
      const { error } = await supabase.from("student_requirement_checks")
        .upsert(rows, { onConflict: "request_id,role,requirement_key" });
      if (error) throw error;
      storage = { persisted: true, source: "supabase" };
    } catch (error) {
      storage = { ...fallback, error: error.message };
    }
  }
  return { ...(await getSignatoryChecklist({ role, request_id, student_id, document_type })), student_record: studentRecord, storage: studentRecord.storage || storage };
}

async function getSavedSignatoryChecklistEvidence({ role, request_id, student_id, document_type }) {
  const checklist = await getSignatoryChecklist({ role, request_id, student_id, document_type });
  return checklist.has_saved_checks ? checklist : null;
}

async function saveClearanceDecision(decisionPayload) {
  const row = {
    request_id: decisionPayload.request_id,
    student_id: decisionPayload.student_id,
    signatory_role: decisionPayload.signatory_role,
    decision: decisionPayload.decision,
    actor_type: decisionPayload.actor_type || "ai_agent",
    agent_id: decisionPayload.agent_id || null,
    reviewed_by: decisionPayload.reviewed_by || null,
    confidence: decisionPayload.confidence ?? null,
    reasons: Array.isArray(decisionPayload.reasons)
      ? decisionPayload.reasons
      : [],
    evaluated_at: decisionPayload.evaluated_at || new Date().toISOString(),
  };

  if (!supabase) {
    return {
      persisted: false,
      source: "offline_fallback",
      data: row,
      error: "Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in .env",
    };
  }

  const { data, error } = await supabase
    .from("clearance_decisions")
    .insert([row])
    .select()
    .single();

  if (error) {
    return {
      persisted: false,
      source: "offline_fallback",
      data: row,
      error: error.message,
    };
  }

  return {
    persisted: true,
    source: "supabase",
    data,
    error: null,
  };
}

async function listGuidanceReviewQueue() {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from("clearance_decisions")
    .select("request_id, student_id, decision, actor_type, reviewed_by, reasons, evaluated_at")
    .eq("signatory_role", "GUIDANCE")
    .order("evaluated_at", { ascending: false });
  if (error) throw error;
  const latest = new Map();
  for (const row of data || []) {
    const key = `${row.request_id}:${row.student_id}`;
    if (!latest.has(key)) latest.set(key, row);
  }
  const active = await getActiveCmdiStudents();
  const ids = new Set(active.map((student) => String(student.student_id || '').trim().toUpperCase()).filter(Boolean));
  return [...latest.values()].filter((row) => !isOrphanedNikkolaiRecord(row) && row.decision === "NEEDS_REVIEW"
    && ids.has(String(row.student_id || '').trim().toUpperCase()));
}

async function listActiveHeldSignatoryRequests(role, studentId) {
  if (!supabase) return [];
  const requests = await getCmdiStudentRequests(role);
  const studentRequests = requests.filter((request) => !studentId || String(request.student_id).toUpperCase() === String(studentId).toUpperCase());
  if (!studentRequests.length) return [];
  const ids = studentRequests.map((request) => String(request.request_id));
  const { data, error } = await supabase.from('clearance_decisions')
    .select('request_id, student_id, signatory_role, decision, reasons, evaluated_at')
    .in('request_id', ids).order('evaluated_at', { ascending: false });
  if (error) throw error;
  const latest = new Map();
  for (const row of data || []) {
    if (normalizeStoredRole(row.signatory_role) !== normalizeStoredRole(role)) continue;
    const key = `${row.request_id}:${String(row.student_id).toUpperCase()}`;
    if (!latest.has(key)) latest.set(key, row);
  }
  const holdDecisions = new Set(['REJECTED', 'NEEDS_REVIEW', 'PENDING', 'HOLD']);
  return studentRequests.flatMap((request) => {
    const evaluation = latest.get(`${request.request_id}:${String(request.student_id).toUpperCase()}`);
    const decision = String(evaluation?.decision || '').trim().toUpperCase();
    return holdDecisions.has(decision) && decision !== 'APPROVED' && decision !== 'CLEARED'
      ? [{ ...request, decision: evaluation.decision, reasons: evaluation.reasons || [], evaluated_at: evaluation.evaluated_at }]
      : [];
  });
}

async function listActiveSignatoryRequests(role, studentId) {
  const requests = await getCmdiStudentRequests(role);
  return requests.filter((request) => !studentId || String(request.student_id).toUpperCase() === String(studentId).toUpperCase());
}

async function getLatestGuidanceDecision(requestId, studentId) {
  if (!supabase) return null;
  const { data, error } = await supabase
    .from("clearance_decisions")
    .select("request_id, student_id, signatory_role, decision, actor_type, reviewed_by, confidence, reasons, evaluated_at")
    .eq("request_id", requestId)
    .eq("student_id", studentId)
    .eq("signatory_role", "GUIDANCE")
    .order("evaluated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function getLatestSignatoryDecision(requestId, studentId, role) {
  if (!supabase) return null;
  const { data, error } = await supabase.from('clearance_decisions')
    .select('request_id, student_id, signatory_role, decision, evaluated_at')
    .eq('request_id', String(requestId)).eq('student_id', String(studentId)).eq('signatory_role', role)
    .order('evaluated_at', { ascending: false }).limit(1).maybeSingle();
  if (error) throw error;
  return data;
}

module.exports = {
  saveClearanceDecision,
  listGuidanceReviewQueue,
  listActiveHeldSignatoryRequests,
  listActiveSignatoryRequests,
  getLatestGuidanceDecision,
  getLatestSignatoryDecision,
  getSignatoryChecklist,
  saveSignatoryChecklist,
  getSignatoryStudentRecord,
  listSignatoryStudentRecords,
  saveSignatoryStudentRecord,
  provisionStudentSignatoryRecords,
  updateStudentSignatoryIdentity,
  deleteStudentSignatoryRecords,
  syncCmdiStudentIdentity,
  reconcileMikaellaCmdiStore,
  purgeOrphanedNikkolaiRecords,
  getSavedSignatoryChecklistEvidence,
  isRequestCancelled,
};
