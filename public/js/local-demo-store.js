const STORE_KEY = 'cmdi_offline_demo_store_v1';
import { aggregateRegistrarTransactions, flagsForRegistrarDocument, normalizeRegistrarImportRows } from './registrarAnalytics.js';
const SUPABASE_STORE_KEY = 'main_db';
let remoteReady = null;
let writeQueue = Promise.resolve();
let remoteHydrated = false;
let supabaseConfigErrorLogged = false;
const STUDENT_CLEARANCE_READ_KEY = 'cmdi_student_clearance_notifications_v1';
const normalizeStudentId = (value) => String(value || '').trim().toUpperCase();
const normalizeStudentEmail = (value) => String(value || '').trim().toLowerCase();
const MIKAELLA_STUDENT = Object.freeze({
  full_name: 'Mikaella Atienza', student_id: '01-COLL-24-1232',
  institutional_email: 'mikaella@cmdi.edu.ph', program_level: 'COLLEGE', program: 'BSIS',
});
const ORPHANED_MIKAELLA_ID = '01-COLL-24-9999';
const ORPHANED_NIKKOLAIASUNCION = Object.freeze({ student_id: '26157', email: 'nikkolaiasuncion@cmdi.edu.ph' });
const STAFF_ROLES = Object.freeze([
  'Guidance Counselor', 'Librarian', 'OSAS', 'Research',
  'Cashier / Finance', 'Program Head', 'Registrar', 'I.T.', 'SUPER_ADMIN', 'IT_ADMIN',
]);
const REGISTRABLE_STAFF_ROLES = Object.freeze(STAFF_ROLES.filter((role) => !['SUPER_ADMIN', 'IT_ADMIN'].includes(role)));
const SIGNATORIES = Object.freeze(STAFF_ROLES.slice(0, 7));
const FULL_SIGNATORIES = Object.freeze([...SIGNATORIES]);
const DIPLOMA_SIGNATORIES = Object.freeze(['Cashier / Finance', 'Registrar']);
function clearanceTier(document) {
  const label = `${document?.code || ''} ${document?.name || ''}`.toUpperCase();
  if (/\bTOR\b|TRANSCRIPT OF RECORDS|FORM\s*137/.test(label)) return 'FULL';
  if (/DIPLOMA/.test(label)) return 'DIPLOMA';
  return 'NONE';
}
function requiredSignatories(tier) {
  return tier === 'FULL' ? [...FULL_SIGNATORIES] : tier === 'DIPLOMA' ? [...DIPLOMA_SIGNATORIES] : [];
}
const STUDENT_PROGRAMS = Object.freeze({
  SHS: Object.freeze(['TVL-ICT', 'TVL-HE-COOKERY', 'TVL-HE-TOURISM', 'ABM', 'HUMSS', 'STEM']),
  COLLEGE: Object.freeze(['BSIS', 'BSE', 'BSA', 'BST', 'BSCrim', 'BSAIS']),
});
const WORKFLOW_STAGES = Object.freeze([
  'SUBMITTED', 'CLEARANCE_CHECK', 'PAYMENT_VERIFICATION', 'PROCESSING', 'READY_FOR_PICKUP',
]);
const EMAIL_PATTERN = /^[A-Za-z0-9._%+-]+@cmdi\.edu\.ph$/i;
const PASSWORD_PATTERN = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{10,}$/;
const DEFAULT_STAFF_PASSWORD = '1234567890';
const TEST_STUDENT_PASSWORD = 'CmdiTest123!';
const DEFAULT_STAFF_ACCOUNTS = Object.freeze([
  ['Guidance Counselor', 'guidance@cmdi.edu.ph', 'Alicia Santos', 'EMP-001'],
  ['Librarian', 'librarian@cmdi.edu.ph', 'Benjamin Cruz', 'EMP-002'],
  ['OSAS', 'osas@cmdi.edu.ph', 'Carla Reyes', 'EMP-003'],
  ['Research', 'research@cmdi.edu.ph', 'Daniel Flores', 'EMP-004'],
  ['Cashier / Finance', 'cashier@cmdi.edu.ph', 'Elena Garcia', 'EMP-005'],
  ['Program Head', 'programhead@cmdi.edu.ph', 'Francis Mendoza', 'EMP-006'],
  ['Registrar', 'registrar@cmdi.edu.ph', 'Gloria Navarro', 'EMP-007'],
  ['SUPER_ADMIN', 'superadmin@cmdi.edu.ph', 'CMDI Super Admin', 'ADMIN-001'],
]);

export class LocalRuleError extends Error {
  constructor(message, status = 400, code = 'VALIDATION_FAILED', details = null) {
    super(message);
    this.name = 'LocalRuleError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function seedState() {
  const users = [
    ...DEFAULT_STAFF_ACCOUNTS.map(([role, email, full_name, school_or_emp_id], index) => ({
      id: index + 1, role, email, full_name, school_or_emp_id,
      password: DEFAULT_STAFF_PASSWORD,
      portal_type: 'staff', program_level: null,
      strand_or_course: null, is_active: true,
    })),
  ];
  const catalog = [
    ['CERT-COMPLETION', 'Certification (Completion / Enrollment)', 100, 'PER_PAGE', 0, 'BOTH', false],
    ['REQUEST-LETTER', 'Request Letter (Form 137 / TOR from previous school)', 0, 'NONE', 0, 'BOTH', false],
    ['UNITS-EARNED', 'Units Earned (Succeeding Request)', 135, 'PER_PAGE', 0, 'COLLEGE', false],
    ['CAV-CERT', 'CAV: Requesting of Certification', 50, 'PER_PAGE', 0, 'COLLEGE', false],
    ['CAV-CHED', 'CAV: Processing of Documents to CHED', 200, 'FLAT', 0, 'COLLEGE', false],
    ['CAV-CTC', 'CAV: Certified True Copy Authentication', 20, 'PER_PAGE', 0, 'BOTH', false],
    ['COR-SUCCEEDING', 'Certificate of Registration (COR, succeeding copy)', 135, 'PER_SEMESTER', 0, 'BOTH', false],
    ['PHOTOCOPY-SUBMITTED', 'Photocopy of Submitted Documents', 20, 'PER_COPY', 0, 'BOTH', false],
    ['GRADES-GWA', 'Copy of Grades / GWA (succeeding request / current semester)', 65, 'PER_SEMESTER', 0, 'COLLEGE', false],
    ['HONORABLE-DISMISSAL', 'Honorable Dismissal / Transfer Credential', 65, 'PER_PAGE', 0, 'COLLEGE', false],
    ['TOR', 'Transcript of Records (TOR)', 135, 'PER_PAGE', 30, 'COLLEGE', true],
    ['FORM-137', 'Form 137', 0, 'NONE', 0, 'SHS', false],
    ['DIPLOMA-SUCCEEDING', 'Diploma (Succeeding Request)', 500, 'FLAT', 0, 'BOTH', true],
    ['GOOD-MORAL', 'Good Moral Certificate', 65, 'PER_PAGE', 30, 'BOTH', false],
  ].map(([code, name, fee_amount, fee_unit, doc_stamp_fee, eligible_program, requires_clearance], index) => {
    const clearance_tier = clearanceTier({ code, name });
    return {
      id: index + 1, code, name, fee_amount, fee_unit, doc_stamp_fee,
      eligible_program, requires_clearance: clearance_tier !== 'NONE', clearance_tier,
      required_signatories: requiredSignatories(clearance_tier), processor_role: code === 'GOOD-MORAL' ? 'GUIDANCE' : 'REGISTRAR',
    };
  });
  return {
    version: 1,
    settings: { cutoff_start: '08:30:00', cutoff_end: '12:00:00', peak_season_tor: false, non_working_days: [] },
    users, catalog, students: [], clearances: [], requests: [], payments: [], notifications: [], audit_logs: [],
    signatory_student_records: [],
    counters: { user: 9, studentMaster: 1, clearance: 1, request: 1, audit: 1, claim: 1 },
  };
}

function readStore() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.version === 1 && Array.isArray(parsed.users) && Array.isArray(parsed.catalog)) {
        let migrated = purgeTombstonedStudents(parsed);
        migrated = seedMissingDefaultStaff(parsed) || migrated;
        migrated = reconcileStudentMasterRoster(parsed) || migrated;
        migrated = seedTestClearanceProfiles(parsed) || migrated;
        migrated = normalizeProcessingEstimates(parsed) || migrated;
        migrated = normalizeClearanceTiers(parsed) || migrated;
        for (const user of parsed.users) {
          if (user.program_level === 'SHS' && !STUDENT_PROGRAMS.SHS.includes(user.strand_or_course)) {
            user.strand_or_course = user.strand_or_course === 'TVL-HE' ? 'TVL-HE-COOKERY' : 'STEM';
            migrated = true;
          }
          if (user.program_level === 'COLLEGE' && !STUDENT_PROGRAMS.COLLEGE.includes(user.strand_or_course)) {
            user.strand_or_course = 'BSIS';
            migrated = true;
          }
        }
        if (migrated) writeStore(parsed);
        return parsed;
      }
    }
  } catch { /* Replace malformed or inaccessible demo state with a fresh seed. */ }
  const seeded = seedState();
  seedTestClearanceProfiles(seeded);
  seedMissingDefaultStaff(seeded);
  reconcileStudentMasterRoster(seeded);
  writeStore(seeded);
  return seeded;
}

function normalizeProcessingEstimates(state) {
  let changed = false;
  for (const record of [...(state.catalog || []), ...(state.requests || [])]) {
    for (const field of ['processing_days', 'processing_days_label', 'turnaround_days', 'turnaround_days_label', 'estimated_release_date']) {
      if (Object.hasOwn(record, field)) { delete record[field]; changed = true; }
    }
  }
  return changed;
}

function normalizeClearanceTiers(state) {
  let changed = false;
  for (const document of state.catalog || []) {
    const tier = clearanceTier(document);
    const roles = requiredSignatories(tier);
    if (document.clearance_tier !== tier || JSON.stringify(document.required_signatories) !== JSON.stringify(roles) || document.requires_clearance !== (tier !== 'NONE')) changed = true;
    Object.assign(document, { clearance_tier: tier, required_signatories: roles, requires_clearance: tier !== 'NONE' });
  }
  for (const request of state.requests || []) {
    const document = state.catalog.find((item) => Number(item.id) === Number(request.document_id));
    if (!document) continue;
    if (request.clearance_tier !== document.clearance_tier || JSON.stringify(request.required_signatories) !== JSON.stringify(document.required_signatories)) changed = true;
    request.clearance_tier = document.clearance_tier;
    request.required_signatories = [...document.required_signatories];
  }
  return changed;
}

function writeStore(state) {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); }
  catch { throw new LocalRuleError('Browser storage is unavailable or full. Clear this site’s storage and reload.', 507, 'LOCAL_STORAGE_UNAVAILABLE'); }
  if (remoteHydrated) persistSharedStore(state);
  return state;
}

function seedMissingDefaultStaff(state) {
  if (!Array.isArray(state.users)) state.users = [];
  state.counters ||= {};
  state.counters.studentMaster ||= Math.max(1, ...(state.students || []).map((record) => Number(record.id) + 1).filter(Number.isFinite));
  state.students ||= [];
  state.signatory_student_records ||= [];
  const nextAvailableId = Math.max(
    Number(state.counters.user) || 1,
    ...state.users.map((user) => Number(user.id) + 1).filter(Number.isFinite),
  );
  let nextUserId = nextAvailableId;
  let added = false;
  for (const student of state.users.filter((item) => item.portal_type === 'student')) {
    if (isStudentTombstoned(state, student.school_or_emp_id || student.student_id, student.email)) continue;
    if (state.students.some((record) => String(record.user_id) === String(student.id))) continue;
    state.students.push({ id: nextId(state, 'studentMaster'), user_id: student.id, full_name: student.full_name,
      student_id: student.school_or_emp_id, institutional_email: student.email, program_level: student.program_level,
      program: student.strand_or_course || null, created_at: student.created_at || new Date().toISOString(), updated_at: new Date().toISOString() });
    added = true;
  }
  for (const [role, email, full_name, school_or_emp_id] of DEFAULT_STAFF_ACCOUNTS) {
    const existing = state.users.find((user) => String(user.email || '').trim().toLowerCase() === email);
    if (existing) {
      if (role !== 'SUPER_ADMIN') continue;
      const expected = { role, email, full_name, school_or_emp_id, password: DEFAULT_STAFF_PASSWORD,
        portal_type: 'staff', program_level: null, strand_or_course: null, is_active: true };
      if (Object.entries(expected).some(([key, value]) => existing[key] !== value)) {
        Object.assign(existing, expected);
        added = true;
      }
      continue;
    }
    state.users.push({ id: nextUserId++, role, email, full_name, school_or_emp_id, password: DEFAULT_STAFF_PASSWORD,
      portal_type: 'staff', program_level: null, strand_or_course: null, is_active: true });
    added = true;
  }
  if (added) state.counters.user = nextUserId;
  return added;
}

function isStudentTombstoned(state, studentId, email) {
  const id = normalizeStudentId(studentId);
  const normalizedEmail = normalizeStudentEmail(email);
  return (state.student_master_tombstones || []).some((item) =>
    (id && normalizeStudentId(item.student_id) === id)
    || (normalizedEmail && normalizeStudentEmail(item.email) === normalizedEmail));
}

function mergeStudentTombstones(state, tombstones = []) {
  state.student_master_tombstones ||= [];
  let changed = false;
  for (const tombstone of tombstones || []) {
    const id = normalizeStudentId(tombstone.student_id);
    const email = normalizeStudentEmail(tombstone.email);
    if (!id && !email) continue;
    const exists = state.student_master_tombstones.some((item) => normalizeStudentId(item.student_id) === id
      && normalizeStudentEmail(item.email) === email);
    if (!exists) {
      state.student_master_tombstones.push({ student_id: id, email, deleted_at: tombstone.deleted_at || new Date().toISOString() });
      changed = true;
    }
  }
  return changed;
}

function clearStudentTombstone(state, studentId, email) {
  const id = normalizeStudentId(studentId);
  const normalizedEmail = normalizeStudentEmail(email);
  const previous = state.student_master_tombstones || [];
  state.student_master_tombstones = previous.filter((item) =>
    !(id && normalizeStudentId(item.student_id) === id)
    && !(normalizedEmail && normalizeStudentEmail(item.email) === normalizedEmail));
}

function purgeGuidanceLocalCache(studentId, email) {
  const key = 'cmdi_guidance_clearance_cache';
  try {
    const cache = JSON.parse(localStorage.getItem(key) || '{}');
    let changed = false;
    for (const [requestId, item] of Object.entries(cache)) {
      const id = normalizeStudentId(item.student_id || item.studentId || item.evaluation?.student_id);
      const normalizedEmail = normalizeStudentEmail(item.email || item.evaluation?.email);
      if ((studentId && id === normalizeStudentId(studentId))
        || (email && normalizedEmail === normalizeStudentEmail(email))) {
        delete cache[requestId];
        changed = true;
      }
    }
    if (changed) localStorage.setItem(key, JSON.stringify(cache));
    return changed;
  } catch { return false; }
}

function purgeTombstonedStudents(state) {
  if (!Array.isArray(state.student_master_tombstones) || !state.student_master_tombstones.length) return false;
  let changed = false;
  for (const tombstone of state.student_master_tombstones) {
    const id = normalizeStudentId(tombstone.student_id);
    const email = normalizeStudentEmail(tombstone.email);
    if (purgeGuidanceLocalCache(id, email)) changed = true;
    const userIds = new Set((state.users || []).filter((item) => item.portal_type === 'student'
      && ((id && normalizeStudentId(item.school_or_emp_id || item.student_id) === id)
        || (email && normalizeStudentEmail(item.email) === email))).map((item) => String(item.id)));
    const requestIds = new Set((state.requests || []).filter((item) =>
      (item.student_user_id != null && userIds.has(String(item.student_user_id)))
      || (id && normalizeStudentId(item.student_id || item.school_or_emp_id) === id)
      || (email && normalizeStudentEmail(item.email || item.institutional_email) === email)).map((item) => String(item.id)));
    const keepByIdentity = (item) => !((id && normalizeStudentId(item.student_id || item.school_or_emp_id) === id)
      || (email && normalizeStudentEmail(item.email || item.institutional_email) === email)
      || (item.student_user_id != null && userIds.has(String(item.student_user_id)))
      || (item.user_id != null && userIds.has(String(item.user_id)))
      || (item.request_id != null && requestIds.has(String(item.request_id))));
    const keepUsers = (state.users || []).filter((item) => !userIds.has(String(item.id)));
    const keepStudents = (state.students || []).filter((item) => {
      const matchesStudentId = Boolean(id && normalizeStudentId(item.student_id || item.school_or_emp_id) === id);
      const matchesEmail = Boolean(email && normalizeStudentEmail(item.institutional_email || item.email) === email);
      const matchesUser = item.user_id != null && userIds.has(String(item.user_id));
      return !(matchesStudentId || matchesEmail || matchesUser);
    });
    const keepRequests = (state.requests || []).filter((item) => !requestIds.has(String(item.id)));
    if (keepUsers.length !== (state.users || []).length) { state.users = keepUsers; changed = true; }
    if (keepStudents.length !== (state.students || []).length) { state.students = keepStudents; changed = true; }
    if (keepRequests.length !== (state.requests || []).length) { state.requests = keepRequests; changed = true; }
    for (const key of ['signatory_student_records', 'student_requirement_checks', 'clearances', 'payments', 'notifications']) {
      const rows = (state[key] || []).filter(keepByIdentity);
      if (rows.length !== (state[key] || []).length) changed = true;
      state[key] = rows;
    }
    for (const key of ['guidance', 'guidance_records', 'guidance_clearance_records', 'guidance_store']) {
      const store = state[key];
      if (Array.isArray(store)) {
        const rows = store.filter(keepByIdentity);
        if (rows.length !== store.length) changed = true;
        state[key] = rows;
      } else if (store && typeof store === 'object') {
        for (const [storeKey, value] of Object.entries(store)) {
          if ((id && normalizeStudentId(storeKey) === id) || (email && normalizeStudentEmail(storeKey) === email)
            || requestIds.has(String(storeKey)) || (value && typeof value === 'object' && !keepByIdentity(value))) {
            delete store[storeKey];
            changed = true;
          }
        }
      }
    }
  }
  return changed;
}

function purgeOrphanedNikkolaiRecord(state) {
  state.users ||= [];
  state.requests ||= [];
  const id = normalizeStudentId(ORPHANED_NIKKOLAIASUNCION.student_id);
  const email = normalizeStudentEmail(ORPHANED_NIKKOLAIASUNCION.email);
  const userIds = new Set(state.users.filter((user) => normalizeStudentId(user.school_or_emp_id || user.student_id) === id
    || normalizeStudentEmail(user.email || user.institutional_email) === email).map((user) => String(user.id)));
  const requestIds = new Set(state.requests.filter((request) => String(request.id) === id
    || normalizeStudentId(request.student_id || request.school_or_emp_id) === id
    || normalizeStudentEmail(request.email || request.institutional_email) === email
    || (request.student_user_id != null && userIds.has(String(request.student_user_id)))).map((request) => String(request.id)));
  requestIds.add(id);
  const matchesIdentity = (row) => normalizeStudentId(row.student_id || row.school_or_emp_id) === id
    || normalizeStudentEmail(row.email || row.institutional_email) === email
    || (row.student_user_id != null && userIds.has(String(row.student_user_id)))
    || (row.user_id != null && userIds.has(String(row.user_id)))
    || (row.request_id != null && requestIds.has(String(row.request_id)));
  let changed = false;
  for (const key of ['requests', 'clearances', 'signatory_student_records', 'student_requirement_checks', 'notifications', 'payments']) {
    if (!Array.isArray(state[key])) continue;
    const filtered = key === 'requests'
      ? state[key].filter((row) => !requestIds.has(String(row.id)) && !matchesIdentity(row))
      : state[key].filter((row) => !matchesIdentity(row));
    if (filtered.length !== state[key].length) changed = true;
    state[key] = filtered;
  }
  for (const key of ['guidance', 'guidance_records', 'guidance_clearance_records', 'guidance_store']) {
    const store = state[key];
    if (Array.isArray(store)) {
      const filtered = store.filter((row) => !matchesIdentity(row));
      if (filtered.length !== store.length) changed = true;
      state[key] = filtered;
    } else if (store && typeof store === 'object') {
      for (const [storeKey, value] of Object.entries(store)) {
        if (String(storeKey) === id || normalizeStudentEmail(storeKey) === email
          || requestIds.has(String(storeKey)) || (value && typeof value === 'object' && matchesIdentity(value))) {
          delete store[storeKey];
          changed = true;
        }
      }
    }
  }
  const cacheKey = 'cmdi_student_clearance_notifications_v1';
  try {
    const cache = JSON.parse(localStorage.getItem(cacheKey) || '{}');
    for (const [key, value] of Object.entries(cache)) {
      if (String(key) === id || requestIds.has(String(key)) || matchesIdentity(value || {})) {
        delete cache[key];
        changed = true;
      }
    }
    if (changed) localStorage.setItem(cacheKey, JSON.stringify(cache));
  } catch { /* Store cleanup still applies if browser storage is unavailable. */ }
  return changed;
}

function reconcileStudentMasterRoster(state) {
  state.users ||= [];
  state.students ||= [];
  state.requests ||= [];
  state.clearances ||= [];
  state.signatory_student_records ||= [];
  state.student_requirement_checks ||= [];
  let changed = purgeOrphanedNikkolaiRecord(state);
  const orphanId = normalizeStudentId(ORPHANED_MIKAELLA_ID);
  const mikaellaDeleted = isStudentTombstoned(state, MIKAELLA_STUDENT.student_id, MIKAELLA_STUDENT.institutional_email);
  const orphanUsers = state.users.filter((user) => user.portal_type === 'student'
    && normalizeStudentId(user.school_or_emp_id || user.student_id) === orphanId);
  if (orphanUsers.length || state.students.some((student) => normalizeStudentId(student.student_id || student.school_or_emp_id) === orphanId)) {
    changed = mergeStudentTombstones(state, [{ student_id: orphanId, email: '' }]) || changed;
  }
  const orphanUserIds = new Set(orphanUsers.map((user) => String(user.id)));
  const orphanRequestIds = new Set(state.requests.filter((request) => orphanUserIds.has(String(request.student_user_id))
    || normalizeStudentId(request.student_id || request.school_or_emp_id) === orphanId).map((request) => String(request.id)));
  let canonicalUser = state.users.find((user) => user.portal_type === 'student'
    && normalizeStudentId(user.school_or_emp_id || user.student_id) === normalizeStudentId(MIKAELLA_STUDENT.student_id));
  for (const user of orphanUsers) {
    if (!mikaellaDeleted && user !== canonicalUser && String(user.email || '').trim().toLowerCase() === MIKAELLA_STUDENT.institutional_email) {
      if (canonicalUser) {
        user.is_active = false;
        user.student_master_deleted = true;
      } else {
        Object.assign(user, MIKAELLA_STUDENT, { school_or_emp_id: MIKAELLA_STUDENT.student_id, strand_or_course: MIKAELLA_STUDENT.program, is_active: true, student_master_deleted: false });
        canonicalUser = user;
      }
      changed = true;
    } else if (user !== canonicalUser && user.is_active !== false) {
      user.is_active = false;
      user.student_master_deleted = true;
      changed = true;
    }
  }
  const usersWithoutOrphan = state.users.filter((user) => normalizeStudentId(user.school_or_emp_id || user.student_id) !== orphanId);
  if (usersWithoutOrphan.length !== state.users.length) changed = true;
  state.users = usersWithoutOrphan;
  const removeOrphanRelated = (rows) => (rows || []).filter((row) =>
    normalizeStudentId(row.student_id || row.school_or_emp_id) !== orphanId
    && !orphanUserIds.has(String(row.student_user_id || row.user_id || ''))
    && (row.request_id == null || !orphanRequestIds.has(String(row.request_id))));
  const nextStudents = state.students.filter((student) => normalizeStudentId(student.student_id || student.school_or_emp_id) !== orphanId);
  if (nextStudents.length !== state.students.length) changed = true;
  state.students = nextStudents;
  for (const key of ['signatory_student_records', 'student_requirement_checks', 'clearances']) {
    const rows = removeOrphanRelated(state[key]);
    if (rows.length !== state[key].length) changed = true;
    state[key] = rows;
  }
  const nextRequests = state.requests.filter((request) => !orphanRequestIds.has(String(request.id)));
  if (nextRequests.length !== state.requests.length) changed = true;
  state.requests = nextRequests;
  for (const key of ['guidance', 'guidance_records', 'guidance_clearance_records', 'guidance_store']) {
    const store = state[key];
    if (Array.isArray(store)) {
      const next = removeOrphanRelated(store);
      if (next.length !== store.length) changed = true;
      state[key] = next;
    } else if (store && typeof store === 'object') {
      for (const storeKey of Object.keys(store)) {
        if (normalizeStudentId(storeKey) === orphanId || orphanRequestIds.has(String(storeKey))) {
          delete store[storeKey];
          changed = true;
        }
      }
    }
  }

  if (mikaellaDeleted) {
    const idKey = normalizeStudentId(MIKAELLA_STUDENT.student_id);
    const emailKey = normalizeStudentEmail(MIKAELLA_STUDENT.institutional_email);
    const beforeStudents = state.students.length;
    state.students = state.students.filter((student) => normalizeStudentId(student.student_id || student.school_or_emp_id) !== idKey
      && normalizeStudentEmail(student.institutional_email || student.email) !== emailKey);
    if (state.students.length !== beforeStudents) changed = true;
    const beforeRecords = state.signatory_student_records.length;
    state.signatory_student_records = state.signatory_student_records.filter((item) => normalizeStudentId(item.student_id) !== idKey
      && normalizeStudentEmail(item.institutional_email) !== emailKey);
    if (state.signatory_student_records.length !== beforeRecords) changed = true;
    return changed;
  }

  const idKey = normalizeStudentId(MIKAELLA_STUDENT.student_id);
  const duplicates = state.students.filter((student) => normalizeStudentId(student.student_id || student.school_or_emp_id) === idKey);
  let master = duplicates.find((student) => canonicalUser && String(student.user_id) === String(canonicalUser.id)) || duplicates[0];
  if (!master) {
    state.counters ||= {};
    state.counters.studentMaster ||= Math.max(1, ...state.students.map((student) => Number(student.id) + 1).filter(Number.isFinite));
    master = { id: nextId(state, 'studentMaster'), ...MIKAELLA_STUDENT, user_id: canonicalUser?.id || null, created_at: new Date().toISOString() };
    state.students.push(master);
    changed = true;
  }
  if (duplicates.length > 1) {
    state.students = state.students.filter((student) => normalizeStudentId(student.student_id || student.school_or_emp_id) !== idKey || student === master);
    changed = true;
  }
  const nextMaster = { ...MIKAELLA_STUDENT, user_id: canonicalUser?.id || master.user_id || null };
  if (Object.entries(nextMaster).some(([key, value]) => master[key] !== value)) changed = true;
  Object.assign(master, nextMaster, { updated_at: master.updated_at || new Date().toISOString() });
  if (canonicalUser) {
    const identity = { ...MIKAELLA_STUDENT, strand_or_course: MIKAELLA_STUDENT.program, is_active: true, student_master_deleted: false };
    if (Object.entries(identity).some(([key, value]) => canonicalUser[key] !== value)) changed = true;
    Object.assign(canonicalUser, identity);
  }
  for (const [role, requirements] of Object.entries(LOCAL_SIGNATORY_RECORD_REQUIREMENTS)) {
    let record = state.signatory_student_records.find((item) => normalizeChecklistRole(item.role) === role
      && normalizeStudentId(item.student_id) === idKey);
    if (!record) {
      record = { student_id: MIKAELLA_STUDENT.student_id, student_name: MIKAELLA_STUDENT.full_name,
        institutional_email: MIKAELLA_STUDENT.institutional_email, role,
        checklist_json: requirements.map(([requirement_key, label]) => ({ requirement_key, label, is_required: true, checked: false })),
        updated_by: 'SUPER_ADMIN', updated_at: new Date().toISOString() };
      state.signatory_student_records.push(record);
      changed = true;
    } else {
      if (record.student_name !== MIKAELLA_STUDENT.full_name || record.institutional_email !== MIKAELLA_STUDENT.institutional_email) changed = true;
      Object.assign(record, { student_name: MIKAELLA_STUDENT.full_name, institutional_email: MIKAELLA_STUDENT.institutional_email });
    }
  }
  return changed;
}

function seedTestClearanceProfiles(state) {
  state.users ||= [];
  state.requests ||= [];
  state.clearances ||= [];
  state.counters ||= {};
  state.counters.clearance ||= 1;
  state.counters.request ||= 1;
  state.counters.user ||= 1;
  let changed = false;
  const profiles = [
    { id: '01-COLL-24-1233', email: 'malabanan@cmdi.edu.ph', full_name: 'Malabanan Test Student', unpaid_balance: 0 },
    { id: '01-COLL-24-1234', email: 'paulene@cmdi.edu.ph', full_name: 'Paulene Test Student', unpaid_balance: 500 },
  ];
  const roles = ['Guidance Counselor', 'Librarian', 'OSAS', 'Research', 'Program Head', 'Cashier / Finance', 'Registrar'];
  for (const profile of profiles) {
    if (isStudentTombstoned(state, profile.id, profile.email)) continue;
    let student = state.users.find((user) => String(user.email || '').toLowerCase() === profile.email);
    if (student && (student.portal_type !== 'student' || (student.school_or_emp_id && student.school_or_emp_id !== profile.id))) continue;
    if (!student && state.users.some((user) => String(user.school_or_emp_id || '').toLowerCase() === profile.id.toLowerCase())) continue;
    if (!student) {
      const nextUserId = Math.max(Number(state.counters.user) || 1, ...state.users.map((user) => Number(user.id) + 1).filter(Number.isFinite));
      student = { id: nextUserId, full_name: profile.full_name, school_or_emp_id: profile.id, email: profile.email, password: TEST_STUDENT_PASSWORD,
        portal_type: 'student', role: 'STUDENT_ALUMNI', program_level: 'COLLEGE', strand_or_course: 'BSIS', is_active: true, is_test_profile: true };
      state.users.push(student);
      state.counters.user = nextUserId + 1;
      changed = true;
    }
    let request = state.requests.find((entry) => entry.student_user_id === student.id && entry.is_test_profile);
    if (!request) {
      const requestId = Math.max(Number(state.counters.request) || 1, ...state.requests.map((entry) => Number(entry.id) + 1).filter(Number.isFinite));
      const now = new Date().toISOString();
      request = { id: requestId, tracking_code: `CMDI-TEST-${profile.id.slice(-4)}`, student_user_id: student.id, document_id: 11,
        document_type: 'TOR', clearance_tier: 'FULL', required_signatories: [...roles], quantity: 1, purpose: 'Signatory clearance workflow test',
        unpaid_balance: profile.unpaid_balance, has_financial_hold: profile.unpaid_balance > 0, is_test_profile: true,
        workflow_stage: 'CLEARANCE_CHECK', status: 'Clearance on Process', payment_status: null, is_draft: true, created_at: now, updated_at: now };
      state.requests.push(request);
      state.counters.request = requestId + 1;
      changed = true;
    }
    for (const role of roles) {
      let clearance = state.clearances.find((entry) => String(entry.request_id) === String(request.id) && entry.signatory_role === role);
      if (!clearance) {
        const isCashierHold = profile.unpaid_balance > 0 && role === 'Cashier / Finance';
        const now = new Date().toISOString();
        clearance = { id: nextId(state, 'clearance'), student_user_id: student.id, request_id: request.id, signatory_role: role,
          status: isCashierHold ? 'HOLD' : 'CLEARED', decision: isCashierHold ? 'REJECTED' : 'APPROVED', actor_type: 'ai_agent',
          remarks: isCashierHold ? `Remaining balance: PHP ${profile.unpaid_balance.toFixed(2)}.` : 'All required items verified.',
          reasons: isCashierHold ? [`Remaining balance of PHP ${profile.unpaid_balance.toFixed(2)}.`] : ['All signatory requirements are met.'],
          reviewed_by: null, acted_by_user_id: null, updated_at: now, is_test_profile: true };
        state.clearances.push(clearance);
        changed = true;
      }
    }
  }
  return changed;
}

function supabaseConfigured() {
  const valid = typeof window.SUPABASE_URL === 'string'
    && /^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(window.SUPABASE_URL)
    && typeof window.SUPABASE_PUBLISHABLE_KEY === 'string'
    && window.SUPABASE_PUBLISHABLE_KEY.startsWith('sb_publishable_')
    && !window.SUPABASE_PUBLISHABLE_KEY.includes('PASTE_YOUR_COPY');
  if (!valid && !supabaseConfigErrorLogged) {
    supabaseConfigErrorLogged = true;
    console.error('[CMDI] Supabase sync is disabled. Set SUPABASE_PUBLISHABLE_KEY in public/js/supabaseConfig.js to the project’s sb_publishable_ key.');
  }
  return valid;
}

async function supabaseError(response, action) {
  let detail = '';
  try { detail = (await response.text()).trim(); } catch { /* response body unavailable */ }
  const message = `[CMDI] Supabase ${action} failed (${response.status} ${response.statusText})${detail ? `: ${detail}` : ''}`;
  console.error(message);
  return new Error(message);
}

function validSharedState(state) {
  return state?.version === 1 && Array.isArray(state.users) && Array.isArray(state.catalog)
    && Array.isArray(state.clearances) && Array.isArray(state.requests);
}

function persistSharedStore(state) {
  if (!supabaseConfigured()) return;
  const snapshot = JSON.stringify(state);
  writeQueue = writeQueue.catch(() => {}).then(async () => {
    const response = await fetch(`${window.SUPABASE_URL}/rest/v1/cmdi_store?on_conflict=store_key`, {
      method: 'POST',
      headers: { apikey: window.SUPABASE_PUBLISHABLE_KEY, 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify({ store_key: SUPABASE_STORE_KEY, payload: JSON.parse(snapshot) }),
    });
    if (!response.ok) throw await supabaseError(response, 'store upsert to cmdi_store.payload');
  }).catch((error) => {
    console.error('[CMDI] Supabase sync request error:', error);
    throw error;
  });
}

async function writeRemoteNow(state) {
  if (!supabaseConfigured()) {
    throw new Error('[CMDI] Cannot save main_db to Supabase until a valid publishable key is configured.');
  }
  const response = await fetch(`${window.SUPABASE_URL}/rest/v1/cmdi_store?on_conflict=store_key`, {
    method: 'POST',
    headers: { apikey: window.SUPABASE_PUBLISHABLE_KEY, 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates' },
    body: JSON.stringify({ store_key: SUPABASE_STORE_KEY, payload: state }),
  });
  if (!response.ok) throw await supabaseError(response, 'store seed/upsert to cmdi_store.payload');
}

async function fetchRemoteStore() {
  if (!supabaseConfigured()) return undefined;
  const response = await fetch(`${window.SUPABASE_URL}/rest/v1/cmdi_store?store_key=eq.${SUPABASE_STORE_KEY}&select=store_key,payload`, {
    headers: { apikey: window.SUPABASE_PUBLISHABLE_KEY },
  });
  if (!response.ok) throw await supabaseError(response, 'store read from cmdi_store.payload');
  const rows = await response.json();
  if (!Array.isArray(rows) || rows.length === 0) return undefined;
  return rows[0].payload;
}

function cachedStudentTombstones() {
  try {
    const cached = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    return Array.isArray(cached?.student_master_tombstones) ? cached.student_master_tombstones : [];
  } catch { return []; }
}

export async function initializeSharedStore() {
  if (!remoteReady) remoteReady = (async () => {
    try {
      const remote = await fetchRemoteStore();
      if (validSharedState(remote)) {
        const tombstonesChanged = mergeStudentTombstones(remote, cachedStudentTombstones());
        const purgedTombstones = purgeTombstonedStudents(remote);
        const addedDefaults = seedMissingDefaultStaff(remote);
        const reconciledRoster = reconcileStudentMasterRoster(remote);
        const addedTestProfiles = seedTestClearanceProfiles(remote);
        const normalizedEstimates = normalizeProcessingEstimates(remote);
        const normalizedTiers = normalizeClearanceTiers(remote);
        localStorage.setItem(STORE_KEY, JSON.stringify(remote));
        if (tombstonesChanged || purgedTombstones || addedDefaults || reconciledRoster || addedTestProfiles || normalizedEstimates || normalizedTiers) await writeRemoteNow(remote);
        remoteHydrated = true;
        return remote;
      }
      if (remote !== undefined) {
        throw new Error('cmdi_store contains an existing main_db row with an invalid payload; refusing to replace it.');
      }
      const seeded = readStore();
      await writeRemoteNow(seeded);
      remoteHydrated = true;
      return seeded;
    } catch (error) {
      console.error('[CMDI] Shared-state initialization failed; using cached CMDI state:', error);
      return readStore();
    }
  })();
  return remoteReady;
}

export async function refreshSharedStore() {
  await initializeSharedStore();
  const remote = await fetchRemoteStore();
  if (!validSharedState(remote)) return false;
  const tombstonesChanged = mergeStudentTombstones(remote, cachedStudentTombstones());
  const purgedTombstones = purgeTombstonedStudents(remote);
  const addedDefaults = seedMissingDefaultStaff(remote);
  const reconciledRoster = reconcileStudentMasterRoster(remote);
  const addedTestProfiles = seedTestClearanceProfiles(remote);
  const normalizedEstimates = normalizeProcessingEstimates(remote);
  const normalizedTiers = normalizeClearanceTiers(remote);
  localStorage.setItem(STORE_KEY, JSON.stringify(remote));
  if (tombstonesChanged || purgedTombstones || addedDefaults || reconciledRoster || addedTestProfiles || normalizedEstimates || normalizedTiers) await writeRemoteNow(remote);
  window.dispatchEvent(new CustomEvent('cmdi:shared-store-refreshed'));
  return true;
}

function nextId(state, kind) {
  const id = state.counters[kind];
  state.counters[kind] += 1;
  return id;
}

function addAudit(state, actor, action, targetType, targetId, details = {}) {
  state.audit_logs.unshift({
    id: nextId(state, 'audit'), actor_user_id: actor?.id || null,
    actor_role: actor?.role || null, actor_portal: actor?.portal_type || null,
    action, target_type: targetType, target_id: String(targetId ?? ''),
    details, created_at: new Date().toISOString(),
  });
}

function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function validEmail(value) {
  if (!EMAIL_PATTERN.test(normalizeEmail(value))) {
    throw new LocalRuleError('Use a valid institutional email ending in @cmdi.edu.ph.', 400, 'INVALID_EMAIL_DOMAIN');
  }
  return normalizeEmail(value);
}

function validPassword(value) {
  if (typeof value !== 'string' || !PASSWORD_PATTERN.test(value)) {
    throw new LocalRuleError('Password must be at least 10 characters and include uppercase, lowercase, number, and symbol.', 400, 'INVALID_PASSWORD');
  }
}

function getField(body, name) {
  if (body instanceof FormData) return body.get(name);
  return body?.[name];
}

function currentUser(portal, token) {
  if (!token) throw new LocalRuleError('Sign in to continue.', 401, 'AUTHENTICATION_REQUIRED');
  const pieces = String(token).split(':');
  if (pieces.length !== 3 || pieces[0] !== 'cmdi-local' || pieces[1] !== portal) {
    throw new LocalRuleError('This account cannot access this portal.', 403, 'PORTAL_FORBIDDEN');
  }
  const state = readStore();
  const user = state.users.find((entry) => entry.id === Number(pieces[2]));
  if (!user || !user.is_active || user.portal_type !== portal) {
    throw new LocalRuleError('This local session is no longer active.', 401, 'ACCOUNT_INACTIVE');
  }
  return { state, user };
}

function issueToken(portal, user) {
  return `cmdi-local:${portal}:${user.id}`;
}

function safeUser(user) {
  const { password, ...safe } = user;
  return {
    ...safe,
    fullName: user.full_name,
    schoolOrEmpId: user.school_or_emp_id,
    portalType: user.portal_type,
    programLevel: user.program_level,
    strandOrCourse: user.strand_or_course,
  };
}

function register(portal, body) {
  const state = readStore();
  const email = validEmail(getField(body, 'email'));
  const existing = state.users.find((user) => normalizeEmail(user.email) === email);
  if (existing) {
    if (existing.portal_type !== portal) throw new LocalRuleError('This account belongs to a different portal.', 403, 'PORTAL_FORBIDDEN');
    throw new LocalRuleError('An account with this email already exists.', 409, 'EMAIL_ALREADY_REGISTERED');
  }
  const password = getField(body, 'password');
  validPassword(password);
  if (getField(body, 'confirm_password') !== password) throw new LocalRuleError('Passwords must match.', 400, 'PASSWORD_MISMATCH');
  const fullName = String(getField(body, 'full_name') || '').trim();
  const schoolId = String(getField(body, 'school_or_emp_id') || '').trim();
  if (fullName.length < 2 || fullName.length > 160 || !schoolId || schoolId.length > 64) {
    throw new LocalRuleError('Enter a valid name and student or employee ID.', 400, 'INVALID_PROFILE');
  }
  let role;
  let programLevel = null;
  let strandOrCourse = null;
  if (portal === 'student') {
    if (isStudentTombstoned(state, schoolId, email)) {
      throw new LocalRuleError('This student identity was deleted by Super Admin. Contact the school to restore your Student Master Record.', 409, 'STUDENT_IDENTITY_DELETED');
    }
    role = 'STUDENT_ALUMNI';
    programLevel = getField(body, 'program_level');
    strandOrCourse = String(getField(body, 'strand_or_course') || '').trim();
    if (!Object.hasOwn(STUDENT_PROGRAMS, programLevel) || !STUDENT_PROGRAMS[programLevel].includes(strandOrCourse)) {
      throw new LocalRuleError('Choose your program level and strand or course.', 400, 'INVALID_PROGRAM');
    }
  } else {
    role = getField(body, 'role');
    if (!REGISTRABLE_STAFF_ROLES.includes(role)) throw new LocalRuleError('Choose an available staff role.', 400, 'INVALID_ROLE');
  }
  if (state.users.some((user) => user.portal_type === portal
      && String(user.school_or_emp_id || '').trim().toUpperCase() === schoolId.trim().toUpperCase())) {
    throw new LocalRuleError('This ID is already registered in this portal.', 409, 'ID_ALREADY_REGISTERED');
  }
  const user = {
    id: nextId(state, 'user'), full_name: fullName, school_or_emp_id: schoolId,
    email, password, portal_type: portal, role, program_level: programLevel,
    strand_or_course: strandOrCourse, is_active: true,
  };
  state.users.push(user);
  if (portal === 'student') {
    state.students ||= [];
    const normalizedId = schoolId.trim().toUpperCase();
    const matches = state.students.filter((student) =>
      normalizeStudentId(student.student_id || student.school_or_emp_id) === normalizedId);
    const master = [...matches].sort((a, b) => Number(Boolean(b.user_id)) - Number(Boolean(a.user_id))
      || masterRecordSummary(state, b).signatories_cleared - masterRecordSummary(state, a).signatories_cleared)[0];
    if (master) {
      const preserved = [...matches].sort((a, b) => masterRecordSummary(state, b).signatories_cleared - masterRecordSummary(state, a).signatories_cleared)[0];
      Object.assign(master, {
        user_id: user.id,
        full_name: master.full_name || fullName,
        student_id: master.student_id || schoolId,
        institutional_email: master.institutional_email || email,
        program_level: master.program_level || programLevel,
        program: master.program || preserved?.program || strandOrCourse,
        updated_at: new Date().toISOString(),
      });
      Object.assign(user, { school_or_emp_id: master.student_id, email: master.institutional_email,
        full_name: master.full_name, program_level: master.program_level, strand_or_course: master.program || strandOrCourse });
      state.students = state.students.filter((student) => student === master || !matches.includes(student));
    } else {
      state.students.push({ id: nextId(state, 'studentMaster'), user_id: user.id, full_name: fullName,
        student_id: schoolId, institutional_email: email, program_level: programLevel,
        program: strandOrCourse, created_at: new Date().toISOString(), updated_at: new Date().toISOString() });
    }
  }
  addAudit(state, user, portal === 'student' ? 'STUDENT_REGISTERED' : 'STAFF_REGISTERED', 'user', user.id);
  writeStore(state);
  return { token: issueToken(portal, user), user: safeUser(user) };
}

function login(portal, body) {
  const email = validEmail(getField(body, 'email'));
  const password = getField(body, 'password');
  if (typeof password !== 'string' || !password) throw new LocalRuleError('Enter your password.', 400, 'PASSWORD_REQUIRED');
  const state = readStore();
  const user = state.users.find((entry) => String(entry.email || '').trim().toLowerCase() === email);
  if (user && user.portal_type !== portal) throw new LocalRuleError('This account cannot sign in to this portal.', 403, 'PORTAL_FORBIDDEN');
  if (!user || user.password !== password || !user.is_active) throw new LocalRuleError('Email or password is incorrect.', 401, 'INVALID_CREDENTIALS');
  if (portal === 'student' && user.role !== 'STUDENT_ALUMNI') throw new LocalRuleError('Student role is invalid.', 403, 'ROLE_FORBIDDEN');
  if (portal === 'staff' && !STAFF_ROLES.includes(user.role)) throw new LocalRuleError('Staff role is invalid.', 403, 'ROLE_FORBIDDEN');
  addAudit(state, user, portal === 'student' ? 'STUDENT_LOGIN' : 'STAFF_LOGIN', 'user', user.id);
  writeStore(state);
  return { token: issueToken(portal, user), user: safeUser(user) };
}

function workingDateParts(date) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit',
    weekday: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(date).map(({ type, value }) => [type, value]));
  return {
    year: Number(parts.year), month: Number(parts.month), day: Number(parts.day),
    weekday: parts.weekday, hour: Number(parts.hour), minute: Number(parts.minute), second: Number(parts.second),
  };
}

function dateKey({ year, month, day }) {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function nextWorkingDay(parts, nonWorkingDays) {
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  for (let i = 0; i < 370; i += 1) {
    date.setUTCDate(date.getUTCDate() + 1);
    const key = dateKey({ year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() });
    if (![0, 6].includes(date.getUTCDay()) && !nonWorkingDays.includes(key)) return key;
  }
  return null;
}

function evaluateCutoff(settings, now = new Date()) {
  const parts = workingDateParts(now);
  const key = dateKey(parts);
  const nonWorkingDays = settings.non_working_days || [];
  const weekend = ['Sat', 'Sun'].includes(parts.weekday);
  let reason = 'OPEN';
  if (weekend) reason = 'WEEKEND';
  else if (nonWorkingDays.includes(key)) reason = 'NON_WORKING_DAY';
  else if (parts.hour < 8) reason = 'BEFORE_OPEN';
  else if (parts.hour >= 17) reason = 'AFTER_HOURS';
  else {
    const end = String(settings.cutoff_end || '12:00:00').split(':').map(Number);
    const current = parts.hour * 3600 + parts.minute * 60 + parts.second;
    const closeAt = end[0] * 3600 + end[1] * 60 + (end[2] || 0) + 59;
    if (current > closeAt) reason = 'AFTER_CUTOFF';
  }
  const queued = reason !== 'OPEN';
  const officeClosed = weekend || nonWorkingDays.includes(key) || parts.hour < 8 || parts.hour >= 17;
  const officeNextWorkingDay = officeClosed ? (weekend || nonWorkingDays.includes(key) || parts.hour >= 17 ? nextWorkingDay(parts, nonWorkingDays) : key) : null;
  const nextDay = queued ? (parts.hour < 8 && !weekend && !nonWorkingDays.includes(key) ? key : nextWorkingDay(parts, nonWorkingDays)) : null;
  return { status: queued ? 'QUEUED_NEXT_DAY' : 'OPEN', reason, nextWorkingDay: nextDay, officeClosed, officeNextWorkingDay, officeHours: 'Monday–Friday, 8:00 AM–5:00 PM', timeZone: 'Asia/Manila', cutoffStart: settings.cutoff_start, cutoffEnd: settings.cutoff_end };
}

function userClearances(state, userId, requestId = null) {
  return state.clearances.filter((record) => record.student_user_id === userId && (requestId === null || record.request_id === requestId || record.request_id == null))
    .sort((a, b) => SIGNATORIES.indexOf(a.signatory_role) - SIGNATORIES.indexOf(b.signatory_role));
}

const AGENT_CLEARANCE_ROLES = Object.freeze({
  GUIDANCE: 'Guidance Counselor', LIBRARIAN: 'Librarian', OSAS: 'OSAS', RESEARCH: 'Research',
  CASHIER: 'Cashier / Finance', PROGRAM_HEAD: 'Program Head', REGISTRAR: 'Registrar',
});

const LOCAL_SIGNATORY_RECORD_REQUIREMENTS = Object.freeze({
  GUIDANCE: [['guidance_hold_cleared', 'No active Guidance hold remains'], ['counseling_complete', 'Required counseling sessions are complete'], ['disciplinary_status_clear', 'Disciplinary status is clear']],
  LIBRARIAN: [['no_overdue_books', 'No overdue library books remain'], ['library_fines_cleared', 'Library fines are settled'], ['book_inspection_complete', 'Any required book inspection is complete']],
  OSAS: [['osas_hold_cleared', 'No active OSAS hold remains'], ['school_property_returned', 'School property has been returned'], ['community_service_complete', 'Required community service is complete'], ['exit_survey_complete', 'Exit survey is complete']],
  RESEARCH: [['final_manuscript_submitted', 'Final research manuscript is submitted or exempt'], ['plagiarism_check_complete', 'Plagiarism check is complete'], ['adviser_signoff_complete', 'Adviser sign-off is complete']],
  PROGRAM_HEAD: [['academic_hold_cleared', 'No active academic hold remains'], ['grades_complete', 'Required grades are complete'], ['curriculum_audit_complete', 'Curriculum audit is complete']],
  CASHIER: [['financial_hold_cleared', 'Paid institutional fee'], ['balance_paid', 'Settled finance balance'], ['promissory_note_resolved', 'Promissory note is resolved or not applicable'], ['scholarship_verified', 'Scholarship status is verified or not applicable']],
  REGISTRAR: [['admission_credentials_complete', 'Admission credentials are complete'], ['upstream_clearances_approved', 'Required upstream clearances are approved'], ['student_records_consistent', 'Student records have no unresolved discrepancy']],
});

function normalizeChecklistRole(role) {
  const normalized = String(role || '').trim().toUpperCase().replace(/[\s/-]+/g, '_');
  if (normalized === 'GUIDANCE_COUNSELOR') return 'GUIDANCE';
  if (normalized === 'CASHIER_FINANCE') return 'CASHIER';
  return normalized;
}

function seedLocalSignatoryStudentRecords(state) {
  state.signatory_student_records ||= [];
  let changed = false;
  const profiles = [
    { student_id: '01-COLL-24-1233', student_name: 'Malabanan', institutional_email: 'malabanan@cmdi.edu.ph' },
    { student_id: '01-COLL-24-1234', student_name: 'Paulene Azel Rico', institutional_email: 'paulene@cmdi.edu.ph' },
  ];
  for (const profile of profiles) for (const role of Object.keys(LOCAL_SIGNATORY_RECORD_REQUIREMENTS)) {
    const existing = state.signatory_student_records.find((row) => row.student_id === profile.student_id && row.role === role);
    if (existing) {
      if (profile.student_id === '01-COLL-24-1234' && existing.updated_by === 'System seed') {
        for (const item of existing.checklist_json || []) {
          if (role === 'OSAS' && item.requirement_key === 'school_property_returned' && item.checked) { item.checked = false; changed = true; }
          if (role === 'CASHIER' && item.requirement_key === 'balance_paid' && !item.checked) { item.checked = true; changed = true; }
        }
        if (changed) existing.updated_at = new Date().toISOString();
      }
      continue;
    }
    state.signatory_student_records.push({
      ...profile,
      role,
      checklist_json: LOCAL_SIGNATORY_RECORD_REQUIREMENTS[role].map(([requirement_key, label]) => ({
        requirement_key, label, is_required: true,
        checked: !(profile.student_id === '01-COLL-24-1234' && role === 'OSAS' && requirement_key === 'school_property_returned'),
      })),
      updated_by: 'System seed',
      updated_at: new Date().toISOString(),
    });
    changed = true;
  }
  return changed;
}

export async function getLocalSignatoryStudentRecords(signatoryRole) {
  await initializeSharedStore();
  const state = readStore();
  const changed = seedLocalSignatoryStudentRecords(state);
  if (changed) writeStore(state);
  const role = normalizeChecklistRole(signatoryRole);
  return (state.signatory_student_records || []).filter((row) => normalizeChecklistRole(row.role) === role);
}

export async function saveLocalSignatoryStudentRecord({
  signatory_role, student_id, student_name, institutional_email, checklist_json, checked_keys, updated_by,
}) {
  await initializeSharedStore();
  const state = readStore();
  seedLocalSignatoryStudentRecords(state);
  state.signatory_student_records ||= [];
  const role = normalizeChecklistRole(signatory_role);
  const record = state.signatory_student_records.find((row) => String(row.student_id) === String(student_id) && normalizeChecklistRole(row.role) === role);
  const defaults = LOCAL_SIGNATORY_RECORD_REQUIREMENTS[role] || [];
  const source = Array.isArray(checklist_json) ? checklist_json : record?.checklist_json || [];
  const byKey = new Map(source.map((item) => [item.requirement_key, item]));
  const checked = new Set((checked_keys || []).map(String));
  const next = {
    student_id: String(student_id),
    student_name: student_name || record?.student_name || '',
    institutional_email: institutional_email || record?.institutional_email || '',
    role,
    checklist_json: defaults.map(([requirement_key, label]) => {
      const item = byKey.get(requirement_key);
      return { requirement_key, label: item?.label || label, is_required: item?.is_required !== false, checked: checked_keys ? checked.has(requirement_key) : item?.checked === true };
    }),
    updated_by: updated_by || null,
    updated_at: new Date().toISOString(),
  };
  if (record) Object.assign(record, next);
  else state.signatory_student_records.push(next);
  const unchecked = next.checklist_json.filter((item) => item.is_required !== false && item.checked !== true);
  const student = (state.users || []).find((item) => String(item.school_or_emp_id || item.student_id || '').trim().toUpperCase() === String(student_id).trim().toUpperCase());
  const clearanceRole = AGENT_CLEARANCE_ROLES[role] || role;
  for (const clearance of state.clearances || []) {
    if (!student || clearance.signatory_role !== clearanceRole || clearance.student_user_id !== student.id
      || !clearanceQueueIsActive(state, clearance.student_user_id, clearance.request_id, clearanceRole)) continue;
    if (!['HOLD', 'PENDING', 'NEEDS_REVIEW', 'REJECTED'].includes(String(clearance.status || clearance.decision || '').toUpperCase())) continue;
    const reasons = unchecked.length
      ? unchecked.map((item) => `Missing requirement: ${item.label || item.requirement_key}`)
      : ['All required signatory requirements are met.'];
    clearance.status = unchecked.length ? 'HOLD' : 'CLEARED';
    clearance.decision = unchecked.length ? 'NEEDS_REVIEW' : 'APPROVED';
    clearance.actor_type = 'ai_agent';
    clearance.agent_id = `${role.toLowerCase().replaceAll(' ', '-')}-clearance-agent-v1`;
    clearance.reviewed_by = null;
    clearance.confidence = unchecked.length ? 0.85 : 0.98;
    clearance.reasons = reasons;
    clearance.remarks = reasons.join(' ');
    clearance.updated_at = new Date().toISOString();
  }
  writeStore(state);
  await writeQueue.catch(() => {});
  return next;
}

export async function getLocalSignatoryChecklist({ signatory_role, request_id, student_id }) {
  await initializeSharedStore();
  const role = normalizeChecklistRole(signatory_role);
  const state = readStore();
  const studentKey = String(student_id || '').trim().toUpperCase();
  const studentRecord = (state.signatory_student_records || []).find((item) =>
    normalizeChecklistRole(item.role) === role && String(item.student_id || '').trim().toUpperCase() === studentKey);
  const checks = (state.student_requirement_checks || []).filter((item) =>
    String(item.request_id) === String(request_id)
    && String(item.student_id || '').trim().toUpperCase() === studentKey
    && normalizeChecklistRole(item.role) === role);
  const source = studentRecord?.checklist_json?.length ? studentRecord.checklist_json : checks;
  const sourceByKey = new Map(source.map((item) => [String(item.requirement_key), item]));
  const items = (LOCAL_SIGNATORY_RECORD_REQUIREMENTS[role] || []).map(([requirement_key, label]) => {
    const saved = sourceByKey.get(requirement_key);
    return {
      requirement_key,
      label: saved?.label || label,
      is_required: saved?.is_required !== false,
      checked: saved?.checked === true,
      checked_by: saved?.checked_by || studentRecord?.updated_by || null,
      updated_at: saved?.updated_at || studentRecord?.updated_at || null,
      notes: saved?.notes || saved?.note || '',
    };
  });
  return { items, has_saved_checks: Boolean(studentRecord) || checks.length > 0, student_record: studentRecord || null };
}

export async function saveLocalSignatoryChecklist({
  signatory_role, request_id, student_id, student_name, institutional_email, checked_keys, requirement_items, checked_by, evaluate_ai = true,
}) {
  await initializeSharedStore();
  const role = normalizeChecklistRole(signatory_role);
  const state = readStore();
  state.student_requirement_checks ||= [];
  const checked = new Set((checked_keys || []).map(String));
  const requirements = Array.isArray(requirement_items) && requirement_items.length
    ? requirement_items
    : [...checked].map((requirement_key) => ({ requirement_key, label: requirement_key, is_required: true }));
  const now = new Date().toISOString();
  for (const requirement of requirements) {
    const requirementKey = String(requirement.requirement_key || '');
    if (!requirementKey) continue;
    const row = {
      request_id: String(request_id), student_id: String(student_id), role,
      requirement_key: requirementKey, label: String(requirement.label || requirementKey),
      is_required: requirement.is_required !== false, checked: checked.has(requirementKey),
      checked_by: checked_by || null, updated_at: now,
    };
    const existing = state.student_requirement_checks.find((item) => String(item.request_id) === row.request_id
      && String(item.student_id) === row.student_id && item.role === role && item.requirement_key === requirementKey);
    if (existing) Object.assign(existing, row);
    else state.student_requirement_checks.push(row);
  }
  const recordItems = requirements.map((item) => ({
    requirement_key: String(item.requirement_key),
    label: String(item.label || item.requirement_key),
    is_required: item.is_required !== false,
    checked: checked.has(String(item.requirement_key)),
    notes: String(item.notes || item.note || ''),
  }));
  writeStore(state);
  await writeQueue.catch(() => {});
  const profile = (state.users || []).find((item) => String(item.school_or_emp_id || item.student_id || '').trim().toUpperCase() === String(student_id).trim().toUpperCase());
  let studentRecord;
  if (evaluate_ai) {
    studentRecord = await saveLocalSignatoryStudentRecord({
      signatory_role: role,
      student_id,
      student_name: student_name || profile?.full_name,
      institutional_email: institutional_email || profile?.email,
      checklist_json: recordItems,
      checked_keys: [...checked],
      updated_by: checked_by,
    });
  } else {
    const latestState = readStore();
    latestState.signatory_student_records ||= [];
    studentRecord = latestState.signatory_student_records.find((item) => String(item.student_id).trim().toUpperCase() === String(student_id).trim().toUpperCase()
      && normalizeChecklistRole(item.role) === role);
    const nextRecord = {
      student_id: String(student_id), student_name: student_name || profile?.full_name || studentRecord?.student_name || '',
      institutional_email: institutional_email || profile?.email || studentRecord?.institutional_email || '', role,
      checklist_json: recordItems, updated_by: checked_by || null, updated_at: now,
    };
    if (studentRecord) Object.assign(studentRecord, nextRecord);
    else { studentRecord = nextRecord; latestState.signatory_student_records.push(studentRecord); }
    writeStore(latestState);
    await writeQueue.catch(() => {});
  }
  const checklist = await getLocalSignatoryChecklist({ signatory_role: role, request_id, student_id });
  const unchecked = checklist.items.filter((item) => item.is_required && !item.checked);
  const clearance = evaluate_ai ? { evaluation: {
    decision: unchecked.length ? 'NEEDS_REVIEW' : 'APPROVED',
    reasons: unchecked.length ? unchecked.map((item) => `Missing requirement: ${item.label}`) : ['All required signatory requirements are met.'],
  } } : null;
  return { ...checklist, student_record: studentRecord, clearance, reevaluations: [] };
}

export async function syncClearanceAgentResults(requestId, pipeline) {
  await initializeSharedStore();
  const state = readStore();
  const request = state.requests.find((item) => String(item.id) === String(requestId));
  if (!request) throw new LocalRuleError('The request for these clearance results was not found.', 404, 'REQUEST_NOT_FOUND');
  if (isCancelled(request)) return userClearances(state, request.student_user_id, request.id);
  const statusMap = { APPROVED: 'CLEARED', NEEDS_REVIEW: 'HOLD', REJECTED: 'HOLD', HOLD: 'HOLD', PENDING: 'PENDING' };
  for (const step of pipeline?.steps || []) {
    const evaluation = step.evaluation || step;
    const role = AGENT_CLEARANCE_ROLES[String(evaluation.signatory_role || step.signatory_role || '').toUpperCase()];
    const record = state.clearances.find((item) => String(item.request_id) === String(request.id) && item.student_user_id === request.student_user_id && item.signatory_role === role);
    const status = statusMap[evaluation.decision];
    if (!status || !role) continue;
    const liveRecord = (state.signatory_student_records || []).find((item) =>
      normalizeChecklistRole(item.role) === normalizeChecklistRole(evaluation.signatory_role || step.signatory_role)
      && String(item.student_id || '').trim().toUpperCase() === String(request.student_id || request.school_or_emp_id || '').trim().toUpperCase());
    let target = record;
    if (!target) {
      target = { id: nextId(state, 'clearance'), student_user_id: request.student_user_id, request_id: request.id, signatory_role: role };
      state.clearances.push(target);
    }
    // Preserve a human decision when the agent still approves, but allow new
    // unchecked checklist evidence to downgrade a previously cleared record.
    if (target.actor_type === 'human' && status === 'CLEARED') continue;
    target.status = status;
    target.decision = evaluation.decision;
    target.actor_type = evaluation.actor_type || 'ai_agent';
    target.agent_id = evaluation.agent_id || null;
    target.reviewed_by = evaluation.reviewed_by || null;
    target.confidence = evaluation.confidence ?? null;
    target.reasons = Array.isArray(evaluation.reasons) ? evaluation.reasons : [];
    target.remarks = target.reasons.join(' ');
    target.updated_at = evaluation.evaluated_at || liveRecord?.updated_at || new Date().toISOString();
  }
  const required = request.required_signatories || requiredSignatories(request.clearance_tier);
  const records = userClearances(state, request.student_user_id, request.id);
  const complete = required.length > 0 && required.every((role) => records.some((item) => item.signatory_role === role && item.status === 'CLEARED'));
  if (complete && request.workflow_stage === 'CLEARANCE_CHECK') request.status = 'Clearance Cleared';
  request.clearance_evaluation_note = pipeline?.evaluation_note || pipeline?.office_hours_notice || null;
  writeStore(state);
  await writeQueue.catch(() => {});
  return userClearances(state, request.student_user_id, request.id);
}

export async function isLocalRequestCancelled(requestId) {
  await initializeSharedStore();
  const request = readStore().requests.find((item) => String(item.id) === String(requestId));
  return Boolean(request && isCancelled(request));
}

export async function getStudentClearanceFlags(requestId, identity = {}) {
  await initializeSharedStore();
  const state = readStore();
  if (seedLocalSignatoryStudentRecords(state)) writeStore(state);
  const request = requestId == null ? null : state.requests.find((item) => String(item.id) === String(requestId));
  const user = request ? state.users.find((item) => item.id === request.student_user_id) || {}
    : state.users.find((item) => normalizeStudentId(item.school_or_emp_id || item.student_id) === normalizeStudentId(identity.studentId)) || {};
  const student = (state.students || []).find((item) => String(item.user_id ?? item.student_user_id ?? item.id) === String(request?.student_user_id || user.id)) || {};
  if (!request && !user.id && !identity.studentId && !identity.email) return {};
  const identityId = identity.studentId || user.school_or_emp_id || student.school_or_emp_id || student.student_id || '';
  const identityEmail = String(user.email || student.institutional_email || '').trim().toLowerCase();
  const checklists = {};
  const studentIdentifiers = new Set([
    identityId,
    student.school_or_emp_id, student.student_id,
  ].filter((value) => value != null).map(normalizeStudentId));
  for (const row of (state.student_requirement_checks || []).filter((item) =>
    (request && String(item.request_id) === String(request.id)) || studentIdentifiers.has(normalizeStudentId(item.student_id))
      )) {
    const role = normalizeChecklistRole(row.role);
    checklists[role] ||= { items: [], has_saved_checks: true };
    const existingItem = checklists[role].items.find((item) => item.requirement_key === row.requirement_key);
    const item = {
      requirement_key: row.requirement_key, label: row.label, is_required: row.is_required !== false,
      checked: Boolean(row.checked), checked_by: row.checked_by || null, updated_at: row.updated_at || null,
    };
    if (!existingItem || String(item.updated_at || '') > String(existingItem.updated_at || '')) {
      if (existingItem) Object.assign(existingItem, item);
      else checklists[role].items.push(item);
    }
  }
  const prior_signatory_records = request ? userClearances(state, request.student_user_id, request.id).map((record) => ({
    signatory_role: record.signatory_role,
    status: record.status,
    decision: record.decision || null,
    remarks: record.remarks || null,
    reasons: Array.isArray(record.reasons) ? record.reasons : [],
    actor_type: record.actor_type || null,
  })) : [];
  const studentRecordIds = new Set([identityId, user.school_or_emp_id, student.school_or_emp_id, student.student_id].filter(Boolean).map((value) => String(value).trim().toUpperCase()));
  const signatory_student_records = Object.fromEntries((state.signatory_student_records || [])
    .filter((record) => studentRecordIds.has(String(record.student_id).trim().toUpperCase()))
    .map((record) => [normalizeChecklistRole(record.role), record]));
  for (const [role, record] of Object.entries(signatory_student_records)) {
    checklists[role] = { items: record.checklist_json || [], has_saved_checks: true };
  }
  return { ...user, ...student, ...(request || {}), student_id: identityId || user.student_id, email: identityEmail || user.email, checklists, signatory_student_records, prior_signatory_records };
}

export async function getStudentClearanceRecords(studentId, email) {
  await initializeSharedStore();
  const state = readStore();
  const seeded = seedLocalSignatoryStudentRecords(state);
  const idKey = String(studentId || '').trim().toUpperCase();
  const emailKey = String(email || '').trim().toLowerCase();
  const student = (state.students || []).find((item) => idKey && String(item.student_id || item.school_or_emp_id || '').trim().toUpperCase() === idKey);
  const user = (state.users || []).find((item) => idKey && String(item.school_or_emp_id || item.student_id || '').trim().toUpperCase() === idKey) || {};
  const resolvedId = idKey || String(user.school_or_emp_id || student?.student_id || student?.school_or_emp_id || '').trim().toUpperCase();
  const resolvedEmail = emailKey || String(user.email || student?.institutional_email || '').trim().toLowerCase();
  const profiles = (state.signatory_student_records || []).filter((item) =>
    resolvedId && String(item.student_id || '').trim().toUpperCase() === resolvedId);
  const studentRequests = (state.requests || []).filter((item) =>
    (user.id && String(item.student_user_id) === String(user.id))
    || (resolvedId && String(item.student_id || item.school_or_emp_id || '').trim().toUpperCase() === resolvedId))
    .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
  const requestIds = new Set(studentRequests.map((item) => String(item.id)));
  const decisions = (state.clearances || []).filter((item) =>
    (user.id && String(item.student_user_id) === String(user.id)) || requestIds.has(String(item.request_id)));
  const roles = ['GUIDANCE', 'LIBRARIAN', 'OSAS', 'RESEARCH', 'CASHIER', 'PROGRAM_HEAD', 'REGISTRAR'];
  const displayRole = { GUIDANCE: 'Guidance Counselor', LIBRARIAN: 'Librarian', OSAS: 'OSAS', RESEARCH: 'Research', CASHIER: 'Cashier / Finance', PROGRAM_HEAD: 'Program Head', REGISTRAR: 'Registrar' };
  const records = roles.map((role) => {
    const profile = profiles.find((item) => normalizeChecklistRole(item.role) === role);
    const decision = decisions.filter((item) => normalizeChecklistRole(item.signatory_role) === role)
      .sort((a, b) => new Date(b.updated_at || 0) - new Date(a.updated_at || 0))[0];
    const items = Array.isArray(profile?.checklist_json) ? profile.checklist_json : [];
    const missing = items.filter((item) => item.is_required !== false && item.checked !== true);
    const updatedAt = [profile?.updated_at, decision?.updated_at, decision?.evaluated_at].filter(Boolean)
      .sort((a, b) => new Date(b).getTime() - new Date(a).getTime())[0] || null;
    const configured = Boolean(profile || decision);
    const decisionStatus = String(decision?.status || decision?.decision || profile?.status || 'PENDING').toUpperCase().replaceAll(/ON[_ ]HOLD/g, 'HOLD');
    const status = items.length ? (missing.length ? 'HOLD' : 'CLEARED')
      : ['APPROVED', 'CLEARED'].includes(decisionStatus) ? 'CLEARED'
        : ['NEEDS_REVIEW', 'REJECTED', 'HOLD'].includes(decisionStatus) ? 'HOLD' : decisionStatus;
    const reasons = items.length
      ? missing.map((item) => `Missing requirement: ${item.label || item.requirement_key}`)
      : (Array.isArray(decision?.reasons) ? decision.reasons : decision?.remarks ? [decision.remarks] : []);
    return {
      request_id: decision?.request_id || studentRequests[0]?.id || null,
      student_id: resolvedId, email: resolvedEmail, signatory_role: displayRole[role], status: configured ? status : 'PENDING',
      decision: status === 'CLEARED' ? 'APPROVED' : status === 'HOLD' ? 'NEEDS_REVIEW' : 'PENDING',
      reasons, remarks: reasons.join(' '), updated_at: updatedAt,
      actor_type: profile ? 'signatory_record' : decision?.actor_type || null, configured,
    };
  });
  let changed = seeded;
  for (const request of studentRequests.filter((item) => !isCancelled(item) && item.workflow_stage !== 'RELEASED')) {
    const required = request.required_signatories || requiredSignatories(request.clearance_tier || 'FULL');
    for (const record of records) {
      if (!record.configured || !required.includes(record.signatory_role)) continue;
      let target = state.clearances.find((item) => String(item.request_id) === String(request.id)
        && String(item.student_user_id) === String(request.student_user_id) && item.signatory_role === record.signatory_role);
      if (!target) {
        target = { id: nextId(state, 'clearance'), student_user_id: request.student_user_id, request_id: request.id, signatory_role: record.signatory_role };
        state.clearances.push(target);
        changed = true;
      }
      if (target.actor_type === 'human' && new Date(target.updated_at || 0) > new Date(record.updated_at || 0)) continue;
      const decision = record.status === 'CLEARED' ? 'APPROVED' : record.status === 'HOLD' ? 'NEEDS_REVIEW' : record.status;
      if (target.status !== record.status || target.decision !== decision || target.remarks !== record.remarks || target.updated_at !== record.updated_at) changed = true;
      Object.assign(target, { status: record.status, decision, actor_type: record.actor_type === 'signatory_record' ? 'ai_agent' : record.actor_type,
        reasons: record.reasons, remarks: record.remarks, updated_at: record.updated_at || new Date().toISOString() });
    }
    const requiredRecords = state.clearances.filter((item) => String(item.request_id) === String(request.id));
    const complete = required.length > 0 && required.every((role) => requiredRecords.some((item) => item.signatory_role === role && item.status === 'CLEARED'));
    if (complete && request.workflow_stage === 'CLEARANCE_CHECK' && request.status !== 'Clearance Cleared') {
      request.status = 'Clearance Cleared';
      changed = true;
    }
  }
  if (changed) { writeStore(state); await writeQueue.catch(() => {}); }
  return { student_id: resolvedId, email: resolvedEmail, records, request_ids: [...requestIds] };
}

export async function syncHumanClearanceDecision({ requestId, studentId, signatoryRole, decision, reviewedBy, reviewerId, notes }) {
  await initializeSharedStore();
  const state = readStore();
  const status = decision === 'APPROVED' ? 'CLEARED' : decision === 'REJECTED' ? 'REJECTED' : null;
  if (!status) throw new LocalRuleError('The human clearance decision is invalid.', 400, 'INVALID_CLEARANCE_ACTION');
  const record = state.clearances.find((item) => String(item.request_id) === String(requestId)
    && String(item.student_user_id) === String(studentId) && item.signatory_role === signatoryRole);
  if (!record) return false;
  record.status = status;
  record.decision = decision;
  record.actor_type = 'human';
  record.agent_id = null;
  record.reviewed_by = reviewedBy || null;
  record.confidence = 1;
  record.reasons = [String(notes || `Manual ${decision} by staff.`)];
  record.remarks = status === 'REJECTED' ? record.reasons.join(' ') : null;
  record.acted_by_user_id = reviewerId || null;
  record.updated_at = new Date().toISOString();
  writeStore(state);
  await writeQueue.catch(() => {});
  return true;
}

function requestClearanceComplete(state, request) {
  const document = state.catalog.find((item) => Number(item.id) === Number(request.document_id));
  const required = request.required_signatories || document?.required_signatories || requiredSignatories(request.clearance_tier || document?.clearance_tier);
  const records = userClearances(state, request.student_user_id, request.id);
  return required.every((role) => records.some((record) => record.signatory_role === role && record.status === 'CLEARED'));
}

function normalizedIdentity(value) { return String(value ?? '').trim().toLowerCase(); }

function requestBelongsToUser(request, user) {
  const ids = [user.id, user.user_id, user.student_id, user.school_or_emp_id, user.email]
    .map(normalizedIdentity).filter(Boolean);
  const fields = [request.student_user_id, request.user_id, request.student_id,
    request.school_or_emp_id, request.email].map(normalizedIdentity).filter(Boolean);
  return fields.some((field) => ids.includes(field));
}

function isCancelled(request) {
  return ['CANCELLED', 'CANCELED'].includes(String(request.status || request.workflow_stage || '').trim().toUpperCase().replaceAll(' ', '_'))
    || ['CANCELLED', 'CANCELED'].includes(String(request.workflow_stage || '').trim().toUpperCase().replaceAll(' ', '_'));
}

function isActiveDocumentRequest(request) {
  return !isCancelled(request) && request.is_draft !== true
    && !['RELEASED', 'COMPLETED'].includes(String(request.workflow_stage || '').trim().toUpperCase());
}

function clearanceQueueIsActive(state, studentUserId, requestId = null, signatoryRole = null) {
  const studentUser = state.users.find((user) => String(user.id) === String(studentUserId));
  if (!studentUser || studentUser.is_active === false || studentUser.student_master_deleted === true) return false;
  const activeMaster = (state.students || []).some((student) =>
    String(student.user_id || '') === String(studentUser.id)
    || normalizeStudentId(student.student_id || student.school_or_emp_id) === normalizeStudentId(studentUser.school_or_emp_id || studentUser.student_id));
  if (!activeMaster) return false;
  const requests = state.requests.filter((request) => String(request.student_user_id) === String(studentUserId)
    && (requestId === null || String(request.id) === String(requestId) || requestId == null)
    && request.document_id && state.catalog.some((document) => document.id === Number(request.document_id)));
  return requests.some((request) => {
    if (isCancelled(request) || String(request.workflow_stage || '').trim().toUpperCase() === 'RELEASED') return false;
    const document = state.catalog.find((item) => Number(item.id) === Number(request.document_id));
    const required = request.required_signatories || document?.required_signatories || [];
    return (request.clearance_tier || document?.clearance_tier || clearanceTier(document)) !== 'NONE'
      && (!signatoryRole || required.some((requiredRole) => normalizeChecklistRole(requiredRole) === normalizeChecklistRole(signatoryRole)));
  });
}

function joinedRequests(state, user = null) {
  return state.requests.filter((request) => user === null || requestBelongsToUser(request, user))
    .map((request) => {
      const studentUser = state.users.find((entry) => entry.id === request.student_user_id || requestBelongsToUser(request, entry));
      const document = state.catalog.find((entry) => entry.id === request.document_id);
      const tier = request.clearance_tier || document?.clearance_tier || clearanceTier(document);
      const required = request.required_signatories || document?.required_signatories || requiredSignatories(tier);
      const clearances = userClearances(state, studentUser?.id ?? request.student_user_id, request.id);
      const clearanceComplete = required.length === 0 || (required.every((role) => clearances.some((record) => record.signatory_role === role && record.status === 'CLEARED')));
      const clearanceHold = clearances.some((record) => ['ON HOLD', 'HOLD', 'PENDING'].includes(String(record.status || '').toUpperCase()));
      if (clearanceComplete) request.queued_for_next_day = false;
      if (['VERIFIED', 'PAID', 'PAYMENT VERIFIED'].includes(String(request.payment_status || '').toUpperCase())) request.payment_verified = true;
      if (request.payment_verified && ['PAYMENT_VERIFIED', 'PAYMENT VERIFICATION', 'PAYMENT_VERIFICATION'].includes(String(request.workflow_stage || '').toUpperCase())) request.workflow_stage = 'PROCESSING';
      return { ...request, full_name: studentUser?.full_name, school_or_emp_id: request.school_or_emp_id || studentUser?.school_or_emp_id,
        email: request.email || studentUser?.email, student_id: request.student_id || studentUser?.school_or_emp_id,
        user_id: request.user_id || studentUser?.id, cleared_signatories: clearances.filter((record) => record.status === 'CLEARED').length,
        program_level: studentUser?.program_level, document_name: document?.name, document_code: document?.code,
        doc_stamp_fee: document?.doc_stamp_fee,
        requires_clearance: required.length > 0, clearance_tier: tier, required_signatories: required, clearance_total: required.length, clearance_complete: clearanceComplete,
        clearance_hold: clearanceHold };
    }).sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
}

function sortRequestsFifo(records) {
  return records.sort((a, b) => {
    const timestamp = (request) => {
      const value = request.created_at || request.submitted_at;
      const parsed = value ? new Date(value).getTime() : NaN;
      return Number.isFinite(parsed) ? parsed : Number.MAX_SAFE_INTEGER;
    };
    const numericKey = (request) => {
      const tracking = String(request.tracking_code || request.tracking_number || '');
      const suffix = tracking.match(/(\d+)$/)?.[1];
      const parsed = Number(suffix ?? request.id ?? request.request_id);
      return Number.isFinite(parsed) ? parsed : Number.MAX_SAFE_INTEGER;
    };
    return timestamp(a) - timestamp(b) || numericKey(a) - numericKey(b);
  });
}

function studentDashboard(state, user) {
  const realRequests = joinedRequests(state, user).filter((request) => request.document_id && state.catalog.some((document) => document.id === Number(request.document_id)));
  const requests = realRequests;
  const activeRequest = requests.find((request) => !isCancelled(request) && request.workflow_stage !== 'RELEASED');
  const clearances = activeRequest ? userClearances(state, user.id, activeRequest.id) : [];
  const cleared = clearances.filter((record) => record.status === 'CLEARED').length;
  return {
    cutoff: evaluateCutoff(state.settings), clearances, requests,
    clearanceProgress: { cleared, total: activeRequest?.clearance_total || 0 },
    kpis: {
      activeRequests: requests.filter((request) => !isCancelled(request) && !['READY_FOR_PICKUP', 'READY_FOR_CLAIM', 'READY FOR CLAIM', 'RELEASED'].includes(String(request.workflow_stage || '').toUpperCase())).length,
      readyForPickup: requests.filter((request) => ['READY_FOR_PICKUP', 'READY_FOR_CLAIM', 'READY FOR CLAIM'].includes(request.workflow_stage)).length,
      queuedRequests: requests.filter((request) => request.queued_for_next_day).length,
      clearedSignatories: cleared,
    },
  };
}

function calculateFee(document, rawQuantity) {
  const parsed = Number(rawQuantity);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 20) throw new LocalRuleError('Quantity must be a whole number from 1 to 20.', 400, 'INVALID_QUANTITY');
  const quantity = document.fee_unit === 'FLAT' ? 1 : parsed;
  const baseFee = document.fee_unit === 'NONE' ? 0 : Number(document.fee_amount) * quantity;
  const docStampFee = ['TOR', 'GOOD-MORAL'].includes(document.code) ? 30 : 0;
  const breakdown = [{ type: 'BASE_FEE', description: document.fee_unit === 'NONE' ? 'No fee specified' : 'Document fee', unitAmount: Number(document.fee_amount), quantity, amount: baseFee, feeUnit: document.fee_unit }];
  if (docStampFee) breakdown.push({ type: 'DOCUMENTARY_STAMP', description: 'Documentary stamp (once per request)', unitAmount: 30, quantity: 1, amount: 30, feeUnit: 'FLAT' });
  return { baseFee, docStampFee, total: Number((baseFee + docStampFee).toFixed(2)), quantity, breakdown };
}

function readUpload(body, field, required = false) {
  const file = getField(body, field);
  if (!file || !file.name) {
    if (required) throw new LocalRuleError(`Upload ${field.replaceAll('_', ' ')}.`, 400, 'UPLOAD_REQUIRED');
    return null;
  }
  const type = file.type || '';
  const extension = file.name.split('.').pop().toLowerCase();
  const allowed = ['application/pdf', 'image/jpeg', 'image/png'];
  if (!allowed.includes(type) && !(['pdf', 'jpg', 'jpeg', 'png'].includes(extension) && !type)) {
    throw new LocalRuleError('Only PDF, JPG, and PNG files are accepted.', 400, 'INVALID_UPLOAD_TYPE');
  }
  if (Number(file.size) > 5 * 1024 * 1024) throw new LocalRuleError('Each upload must be no larger than 5 MB.', 413, 'UPLOAD_TOO_LARGE');
  return { name: String(file.name).slice(0, 180), type: allowed.includes(type) ? type : (extension === 'pdf' ? 'application/pdf' : extension === 'png' ? 'image/png' : 'image/jpeg'), size: Number(file.size) || 0 };
}

function createStudentRequest(state, user, body) {
  if (joinedRequests(state, user).some((request) => !request.is_draft && !isCancelled(request) && !['RELEASED'].includes(String(request.workflow_stage || '').toUpperCase())))
    throw new LocalRuleError('You already have an active request. Cancel or complete it before starting another.', 409, 'ACTIVE_REQUEST_EXISTS');
  const documentId = Number(getField(body, 'document_id'));
  const document = state.catalog.find((item) => item.id === documentId);
  if (!document) throw new LocalRuleError('Choose a valid document.', 404, 'DOCUMENT_NOT_FOUND');
  if (document.eligible_program !== 'BOTH' && document.eligible_program !== user.program_level) throw new LocalRuleError('This document is not available for your program.', 403, 'DOCUMENT_NOT_ELIGIBLE');
  const tier = document.clearance_tier || clearanceTier(document);
  const required = document.required_signatories || requiredSignatories(tier);
  const clearanceDraft = state.requests.find((entry) => entry.student_user_id === user.id && entry.is_draft && !isCancelled(entry));
  if (required.length) {
    const currentClearances = userClearances(state, user.id, clearanceDraft?.id ?? null);
    const blockers = currentClearances.filter((record) => required.includes(record.signatory_role) && record.status !== 'CLEARED')
      .map((record) => ({ signatoryRole: record.signatory_role, status: record.status, remarks: record.remarks }));
    if (blockers.length !== 0 || required.some((role) => !currentClearances.some((record) => record.signatory_role === role))) throw new LocalRuleError('All required signatories must be cleared before requesting this document.', 422, 'CLEARANCE_INCOMPLETE', blockers);
  }
  if (!['true', '1', true].includes(getField(body, 'non_refundable_acknowledged'))) throw new LocalRuleError('Confirm the non-refundable fee policy before submitting.', 400, 'NON_REFUNDABLE_ACKNOWLEDGMENT_REQUIRED');
  const claimingMode = getField(body, 'claiming_mode');
  if (!['SELF', 'REPRESENTATIVE'].includes(claimingMode)) throw new LocalRuleError('Choose a valid claiming method.', 400, 'INVALID_CLAIMING_MODE');
  const paymentProof = readUpload(body, 'payment_proof', true);
  const paymentMethod = String(getField(body, 'payment_method') || '').trim().toUpperCase();
  const paymentReference = String(getField(body, 'payment_reference') || '').trim();
  const amountPaid = Number(getField(body, 'amount_paid'));
  if (!['CASHIER', 'BANK_TRANSFER', 'GCASH', 'OTHER'].includes(paymentMethod)) throw new LocalRuleError('Choose a valid payment method.', 400, 'INVALID_PAYMENT_METHOD');
  if (!paymentReference || paymentReference.length > 120) throw new LocalRuleError('Enter a valid payment reference number.', 400, 'INVALID_PAYMENT_REFERENCE');
  const representativeFiles = {
    auth_letter: readUpload(body, 'auth_letter', claimingMode === 'REPRESENTATIVE'),
    representative_id: readUpload(body, 'representative_id', claimingMode === 'REPRESENTATIVE'),
    student_id: readUpload(body, 'student_id', claimingMode === 'REPRESENTATIVE'),
  };
  if (claimingMode === 'SELF' && Object.values(representativeFiles).some(Boolean)) throw new LocalRuleError('Representative documents should only be supplied for a representative claim.', 400, 'UNEXPECTED_REPRESENTATIVE_DOCUMENTS');
  const fee = calculateFee(document, getField(body, 'quantity'));
  if (!Number.isFinite(amountPaid) || amountPaid < 0 || Math.round(amountPaid * 100) !== Math.round(fee.total * 100)) throw new LocalRuleError('Amount paid must match the computed request total.', 422, 'PAYMENT_AMOUNT_MISMATCH');
  const cutoff = evaluateCutoff(state.settings);
  const draft = state.requests.find((entry) => entry.student_user_id === user.id && entry.is_draft && !isCancelled(entry));
  const number = draft ? draft.id : state.counters.request++;
  const request = {
    ...(draft || {}),
    id: number, tracking_code: `CMDI-${new Date().getFullYear()}-${String(number + 100).padStart(6, '0')}`,
    clearance_tier: tier, required_signatories: [...required],
    purpose: String(getField(body, 'purpose') || '').trim().slice(0, 300),
    student_user_id: user.id, document_id: document.id, quantity: fee.quantity,
    computed_total_fee: fee.total, claiming_mode: claimingMode,
    auth_letter_ref: representativeFiles.auth_letter, rep_id_ref: representativeFiles.representative_id,
    student_id_ref: representativeFiles.student_id, payment_proof_ref: paymentProof,
    payment_method: paymentMethod, payment_reference: paymentReference,
    amount_paid: Number(amountPaid.toFixed(2)), payment_submitted: true, payment_submitted_at: new Date().toISOString(),
    payment_status: 'PENDING_VERIFICATION', payment_verified: false, wizard_step: 4, status: 'Payment Submitted', workflow_stage: 'PAYMENT_VERIFICATION',
    queued_for_next_day: cutoff.status === 'QUEUED_NEXT_DAY', urgent_flag: false,
    release_window: null, is_draft: false, created_at: draft?.created_at || new Date().toISOString(),
  };
  if (draft) Object.assign(draft, request);
  else state.requests.push(request);
  addAudit(state, user, 'DOCUMENT_REQUEST_CREATED', 'document_request', request.id, { trackingCode: request.tracking_code, documentCode: document.code, total: fee.total, queuedForNextDay: request.queued_for_next_day });
  writeStore(state);
  return {
    request: { id: request.id, trackingCode: request.tracking_code, workflowStage: request.workflow_stage, queuedForNextDay: request.queued_for_next_day, nextWorkingDay: cutoff.nextWorkingDay },
    paymentSlip: { trackingCode: request.tracking_code, documentName: document.name, quantity: fee.quantity, baseFee: fee.baseFee, docStampFee: fee.docStampFee, total: fee.total, breakdown: fee.breakdown, paymentStatus: 'PENDING_VERIFICATION' },
  };
}

function startStudentDraft(state, user, body) {
  const documentId = Number(body?.document_id);
  const document = state.catalog.find((item) => item.id === documentId);
  if (!document) throw new LocalRuleError('Choose a valid document.', 404, 'DOCUMENT_NOT_FOUND');
  if (document.eligible_program !== 'BOTH' && document.eligible_program !== user.program_level) throw new LocalRuleError('This document is not available for your program.', 403, 'DOCUMENT_NOT_ELIGIBLE');
  const existing = state.requests.find((entry) => entry.student_user_id === user.id && entry.is_draft && !isCancelled(entry));
  const number = existing?.id || state.counters.request++;
  const now = new Date().toISOString();
  const tier = document.clearance_tier || clearanceTier(document);
  const roles = document.required_signatories || requiredSignatories(tier);
  const draft = { ...(existing || {}), id: number, tracking_code: `CMDI-${new Date().getFullYear()}-${String(number + 100).padStart(6, '0')}`, student_user_id: user.id,
    document_id: document.id, clearance_tier: tier, required_signatories: [...roles], quantity: 1, purpose: '', workflow_stage: tier === 'NONE' ? 'PAYMENT_VERIFICATION' : 'CLEARANCE_CHECK', status: tier === 'NONE' ? 'Not Required' : 'Clearance on Process', payment_status: null,
    is_draft: true, created_at: existing?.created_at || now, updated_at: now };
  if (existing) Object.assign(existing, draft); else state.requests.push(draft);
  const priorClearances = state.clearances.filter((record) => record.student_user_id === user.id
    && (record.request_id === draft.id || record.request_id == null));
  state.clearances = state.clearances.filter((record) => record.student_user_id !== user.id
    || (record.request_id != null && record.request_id !== draft.id));
  for (const signatory_role of roles) {
    const existingClearance = priorClearances.find((record) => record.signatory_role === signatory_role);
    if (existingClearance) {
      Object.assign(existingClearance, { request_id: draft.id });
      state.clearances.push(existingClearance);
    } else state.clearances.push({
        id: nextId(state, 'clearance'), student_user_id: user.id, request_id: draft.id, signatory_role,
        status: 'PENDING', remarks: null, acted_by_user_id: null, updated_at: now,
      });
  }
  writeStore(state);
  return { request: { id: draft.id, workflow_stage: draft.workflow_stage, tracking_code: draft.tracking_code } };
}

function submitStudentPayment(state, user, body) {
  let request = state.requests.find((entry) => entry.student_user_id === user.id && entry.is_draft && !isCancelled(entry));
  const documentId = Number(getField(body, 'document_id'));
  const document = state.catalog.find((entry) => entry.id === documentId);
  if (!document) throw new LocalRuleError('Choose a valid document before submitting payment.', 404, 'DOCUMENT_NOT_FOUND');
  if (document.eligible_program !== 'BOTH' && document.eligible_program !== user.program_level) throw new LocalRuleError('This document is not available for your program.', 403, 'DOCUMENT_NOT_ELIGIBLE');
  const tier = document.clearance_tier || clearanceTier(document);
  const required = document.required_signatories || requiredSignatories(tier);
  const clearanceRecords = userClearances(state, user.id, request?.id ?? null);
  const blockers = required.filter((role) => !clearanceRecords.some((record) => record.signatory_role === role && record.status === 'CLEARED'));
  if (blockers.length) throw new LocalRuleError('All required signatories must be cleared before submitting payment.', 422, 'CLEARANCE_INCOMPLETE', blockers.map((signatoryRole) => ({ signatoryRole, status: clearanceRecords.find((record) => record.signatory_role === signatoryRole)?.status || 'PENDING' })));
  const paymentMethod = String(getField(body, 'payment_method') || '').trim().toUpperCase();
  const paymentReference = String(getField(body, 'payment_reference') || '').trim();
  const paymentProof = readUpload(body, 'payment_proof', true);
  const amountPaid = Number(getField(body, 'amount_paid'));
  const expected = calculateFee(document, getField(body, 'quantity') || request?.quantity || 1).total;
  if (!['CASHIER', 'BANK_TRANSFER', 'GCASH', 'OTHER'].includes(paymentMethod)) throw new LocalRuleError('Choose a valid payment method.', 400, 'INVALID_PAYMENT_METHOD');
  if (!paymentReference || paymentReference.length > 120) throw new LocalRuleError('Enter a valid payment reference number.', 400, 'INVALID_PAYMENT_REFERENCE');
  if (!Number.isFinite(amountPaid) || amountPaid < 0 || Math.round(amountPaid * 100) !== Math.round(expected * 100)) throw new LocalRuleError('Amount paid must match the computed request total.', 422, 'PAYMENT_AMOUNT_MISMATCH');
  if (!['true', '1', true].includes(getField(body, 'non_refundable_acknowledged'))) throw new LocalRuleError('Confirm the non-refundable fee policy before submitting.', 400, 'NON_REFUNDABLE_ACKNOWLEDGMENT_REQUIRED');
  if (!request) {
    startStudentDraft(state, user, { document_id: documentId });
    request = state.requests.find((entry) => entry.student_user_id === user.id && entry.is_draft && !isCancelled(entry));
  }
  if (request.document_id !== document.id) throw new LocalRuleError('The selected document does not match the active request.', 409, 'REQUEST_DOCUMENT_MISMATCH');
  Object.assign(request, {
    clearance_tier: tier, required_signatories: [...required], document_id: document.id,
    quantity: calculateFee(document, getField(body, 'quantity') || request.quantity || 1).quantity,
    computed_total_fee: expected, purpose: String(getField(body, 'purpose') || '').trim().slice(0, 300),
    payment_method: paymentMethod, payment_reference: paymentReference, payment_proof_ref: paymentProof,
    amount_paid: Number(amountPaid.toFixed(2)), payment_submitted: true, payment_submitted_at: new Date().toISOString(),
    payment_status: 'PENDING_VERIFICATION', status: 'Payment Submitted', workflow_stage: 'PAYMENT_VERIFICATION', wizard_step: 4,
  });
  writeStore(state);
  return { request: { id: request.id, wizard_step: 4, payment_submitted: true, payment_status: request.payment_status } };
}

function cancelStudentRequest(state, user, id) {
  const request = state.requests.find((entry) => String(entry.id) === String(id) && requestBelongsToUser(entry, user));
  if (!request) throw new LocalRuleError('Request was not found.', 404, 'REQUEST_NOT_FOUND');
  if (isCancelled(request)) return { request: { id: request.id, status: 'CANCELLED', workflow_stage: 'CANCELLED' } };
  const states = [request.status, request.workflow_stage].map((value) => String(value || '').trim().toUpperCase().replaceAll(/[\s/-]+/g, '_'));
  if (states.some((status) => ['COMPLETED', 'RELEASED'].includes(status)) || request.released_at || request.completed_at)
    throw new LocalRuleError('A completed or released request can no longer be cancelled.', 409, 'REQUEST_NOT_CANCELLABLE');
  const now = new Date().toISOString();
  request.status = 'Cancelled';
  request.workflow_stage = 'CANCELLED';
  request.cancelledAt = now;
  request.cancelled_at = now;
  request.updated_at = now;
  if (request.is_draft) {
    for (const record of userClearances(state, user.id)) if (record.status !== 'CLEARED') Object.assign(record, { status: 'PENDING', remarks: null, acted_by_user_id: null, updated_at: now });
  }
  addAudit(state, user, 'DOCUMENT_REQUEST_CANCELLED', 'document_request', request.id, { trackingCode: request.tracking_code });
  writeStore(state);
  return { request: { id: request.id, status: request.status, workflow_stage: request.workflow_stage, cancelledAt: now, cancelled_at: now } };
}

function getStaffWorkspace(state, user) {
  const role = user.role;
  const queues = {};
  if (SIGNATORIES.includes(role)) {
    const enrichClearance = (record) => {
        const student = state.users.find((entry) => entry.id === record.student_user_id) || {};
        const request = state.requests.find((entry) => String(entry.id) === String(record.request_id)) || {};
        const document = state.catalog.find((entry) => Number(entry.id) === Number(request.document_id)) || {};
        const agentFields = ['has_open_guidance_hold', 'pending_counseling_sessions', 'disciplinary_status', 'has_financial_hold', 'unpaid_balance',
          'has_pending_promissory_note', 'unverified_scholarship', 'has_academic_hold', 'academic_status', 'incomplete_grades_count', 'curriculum_audit_needed',
          'overdue_books_count', 'library_fines', 'pending_book_inspection', 'has_osas_hold', 'unreturned_school_property',
          'pending_community_service_hours', 'exit_survey_incomplete', 'research_exempt', 'missing_final_manuscript', 'pending_plagiarism_check',
          'pending_adviser_signoff', 'missing_admission_credentials', 'upstream_clearances_approved', 'record_discrepancy_flag'];
        return {
          ...record, clearance_id: record.id, document_type: document.code || request.document_type || 'DIPLOMA',
          requestId: request.id, trackingCode: request.tracking_code,
          studentName: student.full_name, studentId: student.school_or_emp_id,
          level: student.program_level, documentType: document.code || request.document_type || 'DIPLOMA',
          tracking_code: request.tracking_code,
          created_at: request.created_at, email: student.email,
          full_name: student.full_name, school_or_emp_id: student.school_or_emp_id, program_level: student.program_level,
          request_status: request.workflow_stage, unpaid_balance: request.unpaid_balance,
          agent_context: Object.fromEntries(agentFields.filter((field) => Object.hasOwn(request, field) || Object.hasOwn(student, field))
            .map((field) => [field, request[field] ?? student[field]])),
        };
    };
    queues.clearance = state.clearances.filter((record) => {
      const statuses = [record.status, record.decision].filter(Boolean).map((value) => String(value).trim().toUpperCase());
      return normalizeChecklistRole(record.signatory_role) === normalizeChecklistRole(role)
      && statuses.some((status) => ['HOLD', 'PENDING', 'NEEDS_REVIEW', 'REJECTED'].includes(status))
      && !statuses.some((status) => status === 'CLEARED' || status === 'APPROVED')
      && clearanceQueueIsActive(state, record.student_user_id, record.request_id, role);
    })
      .map((record) => {
        const enriched = enrichClearance(record);
        const remarks = enriched.remarks || (Array.isArray(enriched.reasons) ? enriched.reasons.join(' ') : '');
        return { ...enriched, status: 'HOLD', remarks, deficiencyRemarks: remarks, updatedAt: enriched.updated_at };
      });
    queues.clearanceRecords = state.clearances.filter((record) => record.signatory_role === role).map(enrichClearance);
    sortRequestsFifo(queues.clearance);
  }
  const allRequests = joinedRequests(state).filter((request) => !isCancelled(request));
  if (role === 'Cashier / Finance') {
    const verifiedPayments = allRequests
      .filter((request) => request.payment_verified || request.payment_status === 'VERIFIED')
      .map((request) => ({ ...request, has_payment_proof: Boolean(request.payment_proof_ref) }))
      .sort((a, b) => new Date(b.verified_at || 0) - new Date(a.verified_at || 0));
    queues.paymentVerification = sortRequestsFifo(allRequests
      .filter((request) => Boolean(request.payment_proof_ref) && !request.payment_verified && !['VERIFIED', 'PAID'].includes(String(request.payment_status || '').toUpperCase()))
      .map((request) => ({ ...request, has_payment_proof: Boolean(request.payment_proof_ref) })));
    queues.verifiedPayments = verifiedPayments;
  }
  if (role === 'Guidance Counselor') queues.goodMoralProcessing = sortRequestsFifo(allRequests.filter((request) => request.document_code === 'GOOD-MORAL' && ['SUBMITTED', 'CLEARANCE_CHECK', 'PAYMENT_VERIFICATION', 'PROCESSING'].includes(request.workflow_stage)));
  if (role === 'Program Head') {
    queues.academicEndorsement = state.clearances.filter((record) => record.signatory_role === 'Program Head' && clearanceQueueIsActive(state, record.student_user_id, record.request_id, 'Program Head') && state.requests.some((request) => request.id === record.request_id && request.clearance_tier === 'FULL')).map((record) => {
      const student = state.users.find((entry) => entry.id === record.student_user_id);
      const levelTwo = SIGNATORIES.slice(0, 4).map((signatory) => state.clearances.find((item) => item.student_user_id === record.student_user_id && item.signatory_role === signatory));
      const finance = state.clearances.find((item) => item.student_user_id === record.student_user_id && item.signatory_role === 'Cashier / Finance');
      const studentRequests = state.requests.filter((request) => request.student_user_id === record.student_user_id && !isCancelled(request));
      const request = state.requests.find((item) => String(item.id) === String(record.request_id)) || {};
      const document = state.catalog.find((item) => Number(item.id) === Number(request.document_id)) || {};
      return { id: record.id, clearance_id: record.id, request_id: record.request_id, student_user_id: record.student_user_id, document_type: document.code || request.document_type || 'TOR', created_at: studentRequests.sort((a, b) => new Date(a.created_at) - new Date(b.created_at))[0]?.created_at, full_name: student?.full_name, school_or_emp_id: student?.school_or_emp_id, program_level: student?.program_level, endorsement_status: record.status, finance_status: finance?.status || 'PENDING', guidance_status: levelTwo[0]?.status, librarian_status: levelTwo[1]?.status, osas_status: levelTwo[2]?.status, research_status: levelTwo[3]?.status, levelTwoComplete: levelTwo.length === 4 && levelTwo.every((item) => item?.status === 'CLEARED') };
    });
    sortRequestsFifo(queues.academicEndorsement);
  }
  const data = { role, queues };
  if (role === 'Registrar') {
    let normalized = false;
    for (const request of state.requests) {
      const clearances = userClearances(state, request.student_user_id);
      const required = request.required_signatories || [];
      const complete = required.length === 0 || required.every((role) => clearances.some((record) => (record.request_id === request.id || record.request_id == null) && record.signatory_role === role && record.status === 'CLEARED'));
      if (complete && request.queued_for_next_day) {
        request.queued_for_next_day = false;
        normalized = true;
      }
      if (['VERIFIED', 'PAID', 'PAYMENT VERIFIED'].includes(String(request.payment_status || '').toUpperCase()) && !request.payment_verified) {
        request.payment_verified = true;
        normalized = true;
      }
      if (request.payment_verified && ['PAYMENT_VERIFIED', 'PAYMENT VERIFICATION', 'PAYMENT_VERIFICATION'].includes(String(request.workflow_stage || '').toUpperCase())) {
        request.workflow_stage = 'PROCESSING';
        normalized = true;
      }
    }
    if (normalized) writeStore(state);
    const registrarRequests = joinedRequests(state).filter((request) => !isCancelled(request) && request.payment_verified && request.clearance_complete && (request.clearance_tier !== 'FULL' || state.clearances.find((record) => record.request_id === request.id && record.signatory_role === 'Program Head')?.status === 'CLEARED'));
    queues.processing = sortRequestsFifo(registrarRequests);
    queues.readyForClaim = sortRequestsFifo(registrarRequests.filter((request) => ['READY_FOR_PICKUP', 'READY_FOR_CLAIM', 'READY FOR CLAIM'].includes(request.workflow_stage)));
    queues.recentlyReleased = registrarRequests.filter((request) => request.workflow_stage === 'RELEASED')
      .sort((a, b) => new Date(b.released_at || 0) - new Date(a.released_at || 0)).slice(0, 20);
    queues.finalClearanceSignOff = state.clearances.filter((record) => {
      const statuses = [record.status, record.decision].filter(Boolean).map((value) => String(value).trim().toUpperCase());
      return normalizeChecklistRole(record.signatory_role) === 'REGISTRAR'
        && statuses.some((status) => ['HOLD', 'PENDING', 'NEEDS_REVIEW', 'REJECTED'].includes(status))
        && !statuses.some((status) => status === 'CLEARED' || status === 'APPROVED')
        && clearanceQueueIsActive(state, record.student_user_id, record.request_id, 'Registrar')
        && ['FULL', 'DIPLOMA'].includes(state.requests.find((request) => String(request.id) === String(record.request_id))?.clearance_tier);
    }).map((record) => {
      const student = state.users.find((entry) => entry.id === record.student_user_id);
      const request = state.requests.find((item) => String(item.id) === String(record.request_id)) || {};
      const document = state.catalog.find((item) => Number(item.id) === Number(request.document_id)) || {};
      return { ...record, document_type: document.code || request.document_type || 'DIPLOMA', document_name: document.name, tracking_code: request.tracking_code, created_at: request.created_at, full_name: student?.full_name, school_or_emp_id: student?.school_or_emp_id, program_level: student?.program_level };
    });
    sortRequestsFifo(queues.finalClearanceSignOff);
    data.queueSettings = { ...state.settings };
  }
  if (role === 'I.T.') {
    const bottlenecks = [];
    for (const signatory_role of SIGNATORIES) for (const status of ['PENDING', 'HOLD', 'CLEARED']) {
      const total = state.clearances.filter((record) => record.signatory_role === signatory_role && record.status === status).length;
      if (total) bottlenecks.push({ signatory_role, status, total });
    }
    data.systemGovernance = { bottlenecks, settings: { ...state.settings } };
  }
  return data;
}

function clearanceAction(state, actor, id, status, remarks) {
  const record = state.clearances.find((item) => item.id === Number(id));
  if (!record) throw new LocalRuleError('Clearance record was not found.', 404, 'CLEARANCE_NOT_FOUND');
  if (record.signatory_role !== actor.role || !SIGNATORIES.includes(actor.role)) throw new LocalRuleError('Staff may act only on the clearance signatory matching their own role.', 403, 'SIGNATORY_ROLE_FORBIDDEN');
  if (!['CLEARED', 'HOLD'].includes(status)) throw new LocalRuleError('Action must be CLEARED or HOLD.', 400, 'INVALID_CLEARANCE_ACTION');
  if (status === 'HOLD' && (!String(remarks || '').trim() || String(remarks).trim().length > 1000)) throw new LocalRuleError('A hold requires specific deficiency remarks.', 400, 'HOLD_REMARKS_REQUIRED');
  if (actor.role === 'Registrar' && status === 'CLEARED') {
    const request = state.requests.find((item) => item.id === record.request_id);
    const required = request?.required_signatories || FULL_SIGNATORIES;
    const blockers = required.filter((role) => role !== 'Registrar' && state.clearances.find((item) => item.request_id === record.request_id && item.signatory_role === role)?.status !== 'CLEARED');
    if (blockers.length) throw new LocalRuleError('The other six signatories must clear before Registrar sign-off.', 422, 'REGISTRAR_CLEARANCE_PREREQUISITE', blockers.map((signatoryRole) => ({ signatoryRole })));
  }
  if (actor.role === 'Program Head' && status === 'CLEARED') {
    const levelTwo = SIGNATORIES.slice(0, 4).map((role) => state.clearances.find((item) => item.request_id === record.request_id && item.signatory_role === role));
    const finance = state.clearances.find((item) => item.request_id === record.request_id && item.signatory_role === 'Cashier / Finance');
    if (levelTwo.length !== 4 || levelTwo.some((item) => item?.status !== 'CLEARED') || finance?.status !== 'CLEARED') {
      throw new LocalRuleError('Cashier / Finance, Guidance, Librarian, OSAS, and Research must be cleared before endorsement.', 422, 'PROGRAM_HEAD_ENDORSEMENT_PREREQUISITE');
    }
  }
  record.status = status;
  record.remarks = status === 'HOLD' ? String(remarks).trim() : null;
  record.acted_by_user_id = actor.id;
  record.decision = status === 'CLEARED' ? 'APPROVED' : 'REJECTED';
  record.actor_type = 'human';
  record.agent_id = null;
  record.reviewed_by = actor.full_name || actor.fullName || null;
  record.confidence = 1;
  record.reasons = status === 'HOLD' ? [record.remarks] : ['Approved by ' + (record.reviewed_by || actor.role) + '.'];
  record.updated_at = new Date().toISOString();
  addAudit(state, actor, status === 'HOLD' ? 'CLEARANCE_PLACED_ON_HOLD' : 'CLEARANCE_APPROVED', 'clearance_record', record.id, { studentUserId: record.student_user_id, signatoryRole: record.signatory_role, remarks: record.remarks });
  return record;
}

function updateStaffRequest(state, actor, id, body) {
  const lookup = String(id ?? '').trim();
  const request = state.requests.find((item) => String(item.id) === lookup
    || String(item.request_id ?? item.requestId ?? '') === lookup
    || String(item.tracking_code ?? item.tracking_number ?? item.trackingNumber ?? '').toUpperCase() === lookup.toUpperCase());
  if (!request) throw new LocalRuleError('Request was not found.', 404, 'REQUEST_NOT_FOUND');
  const doc = state.catalog.find((item) => item.id === request.document_id);
  const changes = [];
  if (actor.role === 'Cashier / Finance') {
    if (!['PAYMENT_VERIFICATION', 'SUBMITTED', 'AWAITING_PAYMENT'].includes(request.workflow_stage)) throw new LocalRuleError('This request is not awaiting payment verification.', 409, 'INVALID_WORKFLOW_STAGE');
    if (body.payment_verified === true) {
      const received = Math.round(Number(body.amount_received) * 100);
      const expected = Math.round(Number(request.computed_total_fee) * 100);
      if (!Number.isFinite(received) || received !== expected) throw new LocalRuleError('Received payment must match the computed request total.', 422, 'PAYMENT_AMOUNT_MISMATCH');
      request.payment_verified = true;
      request.payment_status = 'VERIFIED';
      request.workflow_stage = 'PROCESSING';
      request.claim_code = null;
      request.claim_number = null;
      request.qr_code = null;
      request.qr_payload = null;
      request.verified_amount = received / 100;
      request.verified_by = actor.id;
      request.verified_at = new Date().toISOString();
      changes.push('payment_verified', 'payment_status', 'workflow_stage', 'verified_amount', 'verified_by', 'verified_at');
    } else if (body.payment_verified === false) {
      request.payment_verified = false;
      request.payment_status = 'REJECTED';
      request.payment_rejection_remarks = String(body.remarks || '').trim().slice(0, 1000);
      request.payment_rejected_at = new Date().toISOString();
      changes.push('payment_rejected', 'payment_status', 'payment_rejection_remarks', 'payment_rejected_at');
    } else throw new LocalRuleError('Select verify or reject.', 400, 'INVALID_PAYMENT_ACTION');
  } else if (actor.role === 'Guidance Counselor') {
    if (doc?.processor_role !== 'GUIDANCE' || body.workflow_stage !== 'PROCESSING' || request.workflow_stage !== 'PAYMENT_VERIFICATION' || !request.payment_verified) {
      throw new LocalRuleError('Good Moral processing starts after verified payment.', 422, 'GOOD_MORAL_PAYMENT_PENDING');
    }
    request.workflow_stage = 'PROCESSING';
    changes.push('workflow_stage');
  } else if (actor.role === 'Registrar') {
    if (body.release_window !== undefined) {
      if (body.release_window !== null && !['09:00-11:00', '14:00-16:00'].includes(body.release_window)) throw new LocalRuleError('Choose a valid release window.', 400, 'INVALID_RELEASE_WINDOW');
      request.release_window = body.release_window;
      changes.push('release_window');
    }
    if (body.urgent_flag !== undefined) {
      request.urgent_flag = Boolean(body.urgent_flag);
      changes.push('urgent_flag');
    }
    if (body.workflow_stage !== undefined) {
      const markingReady = ['READY_FOR_PICKUP', 'READY_FOR_CLAIM', 'READY FOR CLAIM'].includes(body.workflow_stage);
      const currentIndex = WORKFLOW_STAGES.indexOf(request.workflow_stage);
      if (!markingReady && WORKFLOW_STAGES[currentIndex + 1] !== body.workflow_stage) throw new LocalRuleError('Requests advance one workflow stage at a time.', 409, 'INVALID_WORKFLOW_TRANSITION');
      if (request.workflow_stage === 'CLEARANCE_CHECK' && !requestClearanceComplete(state, request)) {
        throw new LocalRuleError('All required signatories must clear this student before processing can continue.', 422, 'CLEARANCE_INCOMPLETE');
      }
      if (body.workflow_stage === 'PAYMENT_VERIFICATION' && !request.payment_proof_ref) throw new LocalRuleError('A payment proof is required before payment verification.', 422, 'PAYMENT_PROOF_REQUIRED');
      if (body.workflow_stage === 'PROCESSING') {
        if (!request.payment_verified) throw new LocalRuleError('Payment must be verified before processing.', 422, 'PAYMENT_NOT_VERIFIED');
        if (!requestClearanceComplete(state, request)) throw new LocalRuleError('All required clearance signatories must approve before processing.', 422, 'CLEARANCE_INCOMPLETE');
        if (request.clearance_tier === 'FULL' && state.clearances.find((record) => record.request_id === request.id && record.signatory_role === 'Program Head')?.status !== 'CLEARED') throw new LocalRuleError('Program Head academic endorsement is required before processing.', 422, 'ENDORSEMENT_REQUIRED');
      }
      if (markingReady) {
        if (!request.payment_verified || !request.release_window) throw new LocalRuleError('Verify payment and assign a release window before pickup.', 422, 'RELEASE_PREREQUISITE');
        if (!requestClearanceComplete(state, request)) throw new LocalRuleError('All required clearances must be complete before issuing a claim pass.', 422, 'CLEARANCE_INCOMPLETE');
        if (request.clearance_tier === 'FULL' && state.clearances.find((record) => record.request_id === request.id && record.signatory_role === 'Program Head')?.status !== 'CLEARED') throw new LocalRuleError('Program Head academic endorsement is required before issuing a claim pass.', 422, 'ENDORSEMENT_REQUIRED');
        request.claim_code ||= request.claim_number || nextClaimCode(state);
        request.claim_number ||= request.claim_code;
        request.claim_used = false;
        request.claim_issued_at ||= new Date().toISOString();
        request.ready_for_claim_at ||= request.claim_issued_at;
        // The local QR encoder is intentionally compact (one QR byte-mode block).
        // Encode the unique claim number directly; the counter resolves it to the request.
        if (!request.qr_payload || new TextEncoder().encode(request.qr_payload).length > 17) request.qr_payload = request.claim_number;
        request.qr_code ||= qrDataUrl(request.qr_payload);
      }
      request.workflow_stage = markingReady ? 'READY_FOR_CLAIM' : body.workflow_stage;
      changes.push('workflow_stage');
    }
  } else throw new LocalRuleError('Your role cannot update document requests.', 403, 'ROLE_FORBIDDEN');
  request.updated_at = new Date().toISOString();
  addAudit(state, actor, 'REQUEST_UPDATED', 'document_request', request.id, { changes, workflowStage: request.workflow_stage });
  writeStore(state);
  return request;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
}

function nextClaimCode(state) {
  state.counters.claim = Number(state.counters.claim) || 1;
  let code;
  do {
    code = `CLM-${new Date().getFullYear()}-${String(state.counters.claim++).padStart(4, '0')}`;
  } while (state.requests.some((request) => request.claim_code === code));
  return code;
}

function resolveClaimRequest(state, rawCode) {
  let value = String(rawCode || '').trim();
  try {
    const payload = JSON.parse(value);
    value = payload.claim_code || payload.tracking_code || '';
  } catch { /* Human-entered code or scanner text. */ }
  const normalized = value.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const request = state.requests.find((item) => item.claim_code?.toUpperCase().replace(/[^A-Z0-9]/g, '') === normalized
    || item.tracking_code?.toUpperCase().replace(/[^A-Z0-9]/g, '') === normalized);
  if (!request) throw new LocalRuleError('No document request matches that claim or tracking code.', 404, 'CLAIM_NOT_FOUND');
  return request;
}

function claimSummary(state, request) {
  const student = state.users.find((entry) => entry.id === request.student_user_id);
  const document = state.catalog.find((entry) => entry.id === request.document_id);
  const required = request.required_signatories || document?.required_signatories || [];
  const requestClearances = userClearances(state, request.student_user_id, request.id);
  return { id: request.id, full_name: student?.full_name, school_or_emp_id: student?.school_or_emp_id,
    program_level: student?.program_level, strand_or_course: student?.strand_or_course,
    document_name: document?.name, tracking_code: request.tracking_code, claim_code: request.claim_code,
    workflow_stage: request.workflow_stage, status: request.status || request.workflow_stage, payment_verified: request.payment_verified,
    payment_status: request.payment_status, release_window: request.release_window,
    auth_letter_ref: request.auth_letter_ref || null, rep_id_ref: request.rep_id_ref || null,
    student_id_ref: request.student_id_ref || null,
    purpose: request.purpose || '', claim_mode: request.claim_mode || null,
    released_by: request.released_by || null, released_by_name: state.users.find((entry) => entry.id === request.released_by)?.full_name || null,
    claim_used: Boolean(request.claim_used), released_at: request.released_at || null,
    clearance_complete: required.length === 0 || required.every((role) => requestClearances.some((record) => record.signatory_role === role && record.status === 'CLEARED')) };
}

function verifyClaim(state, actor, rawCode) {
  if (actor.role !== 'Registrar' || actor.email?.toLowerCase() !== 'registrar@cmdi.edu.ph') throw new LocalRuleError('Only the CMDI Registrar can verify claim passes.', 403, 'ROLE_FORBIDDEN');
  const request = resolveClaimRequest(state, rawCode);
  const summary = claimSummary(state, request);
  const blockers = [];
  if (!summary.payment_verified || summary.payment_status === 'REJECTED') blockers.push('Payment has not been verified.');
  if (!summary.clearance_complete) blockers.push('Student clearances are incomplete.');
  if (!['READY_FOR_PICKUP', 'READY_FOR_CLAIM', 'READY FOR CLAIM'].includes(request.workflow_stage)) blockers.push('Request is not ready for claim.');
  if (request.claim_used || request.released_at) blockers.push('This claim code has already been used or released.');
  return { request: summary, eligible: blockers.length === 0, blockers };
}

async function releaseClaim(state, actor, rawCode, claimMode = 'personal') {
  const result = verifyClaim(state, actor, rawCode);
  if (!result.eligible) throw new LocalRuleError(result.blockers.join(' '), 422, 'CLAIM_RELEASE_BLOCKED', result.blockers);
  const request = state.requests.find((item) => item.id === result.request.id);
  const issuedAt = new Date().toISOString();
  request.workflow_stage = 'RELEASED';
  request.status = 'RELEASED';
  request.released_at = issuedAt;
  request.claim_used = true;
  request.claim_mode = claimMode === 'representative' ? 'representative' : 'personal';
  request.released_by = actor.id;
  request.updated_at = issuedAt;
  addAudit(state, actor, 'DOCUMENT_RELEASED', 'document_request', request.id, { claimCode: request.claim_code, trackingCode: request.tracking_code, claimMode: request.claim_mode, releasedAt: issuedAt });
  writeStore(state);
  await writeQueue;
  return { request: claimSummary(state, request), issuedAt };
}

function gfMultiply(left, right) {
  let result = 0;
  for (let bit = 7; bit >= 0; bit -= 1) {
    result = (result << 1) ^ ((result >>> 7) * 0x11d);
    result ^= ((right >>> bit) & 1) * left;
  }
  return result;
}

function qrCodewords(text) {
  const bytes = [...new TextEncoder().encode(text)];
  if (bytes.length > 17) throw new LocalRuleError('Pickup tracking code is too long for the local QR pass.', 500, 'QR_DATA_TOO_LONG');
  const bits = [];
  const appendBits = (value, length) => { for (let i = length - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1); };
  appendBits(0b0100, 4);
  appendBits(bytes.length, 8);
  bytes.forEach((byte) => appendBits(byte, 8));
  appendBits(0, Math.min(4, 152 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((value, bit) => (value << 1) | bit, 0));
  for (let pad = 0; data.length < 19; pad += 1) data.push(pad % 2 === 0 ? 0xec : 0x11);

  let generator = [1];
  let root = 1;
  for (let degree = 0; degree < 7; degree += 1) {
    const next = Array(generator.length + 1).fill(0);
    generator.forEach((coefficient, index) => {
      next[index] ^= coefficient;
      next[index + 1] ^= gfMultiply(coefficient, root);
    });
    generator = next;
    root = gfMultiply(root, 2);
  }
  const remainder = [...data, ...Array(7).fill(0)];
  for (let i = 0; i < data.length; i += 1) {
    const factor = remainder[i];
    if (factor) generator.forEach((coefficient, index) => { remainder[i + index] ^= gfMultiply(coefficient, factor); });
  }
  return [...data, ...remainder.slice(data.length)];
}

function qrMatrix(text) {
  const size = 21;
  const matrix = Array.from({ length: size }, () => Array(size).fill(false));
  const functionCell = Array.from({ length: size }, () => Array(size).fill(false));
  const setFunction = (x, y, value) => {
    if (x >= 0 && x < size && y >= 0 && y < size) {
      matrix[y][x] = Boolean(value);
      functionCell[y][x] = true;
    }
  };
  const finder = (left, top) => {
    for (let dy = -1; dy <= 7; dy += 1) for (let dx = -1; dx <= 7; dx += 1) {
      const x = left + dx;
      const y = top + dy;
      const on = dx >= 0 && dx <= 6 && dy >= 0 && dy <= 6
        && (dx === 0 || dx === 6 || dy === 0 || dy === 6 || (dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4));
      setFunction(x, y, on);
    }
  };
  finder(0, 0); finder(14, 0); finder(0, 14);
  for (let i = 8; i < 13; i += 1) {
    setFunction(i, 6, i % 2 === 0);
    setFunction(6, i, i % 2 === 0);
  }
  for (let i = 0; i < 15; i += 1) {
    if (i < 6) setFunction(8, i, false);
    else if (i < 8) setFunction(8, i + 1, false);
    else setFunction(14 - i, 8, false);
    if (i < 8) setFunction(size - 1 - i, 8, false);
    else setFunction(8, size - 15 + i, false);
  }
  setFunction(8, size - 8, true);

  const codewords = qrCodewords(text);
  const allBits = codewords.flatMap((byte) => Array.from({ length: 8 }, (_, i) => (byte >>> (7 - i)) & 1));
  let bitIndex = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vertical = 0; vertical < size; vertical += 1) {
      const upward = ((right + 1) & 2) === 0;
      const y = upward ? size - 1 - vertical : vertical;
      for (let offset = 0; offset < 2; offset += 1) {
        const x = right - offset;
        if (functionCell[y][x]) continue;
        const raw = bitIndex < allBits.length ? allBits[bitIndex++] : 0;
        matrix[y][x] = Boolean(raw ^ (((x + y) % 2) === 0 ? 1 : 0));
      }
    }
  }

  // Version 1-L, mask 0 format bits with the QR BCH remainder and format mask.
  const formatData = 0b01000;
  let remainder = formatData;
  for (let i = 0; i < 10; i += 1) remainder = (remainder << 1) ^ (((remainder >>> 9) & 1) * 0x537);
  const format = ((formatData << 10) | remainder) ^ 0x5412;
  const bit = (i) => ((format >>> i) & 1) !== 0;
  for (let i = 0; i <= 5; i += 1) matrix[i][8] = bit(i);
  matrix[7][8] = bit(6); matrix[8][8] = bit(7); matrix[8][7] = bit(8);
  for (let i = 9; i < 15; i += 1) matrix[8][14 - i] = bit(i);
  for (let i = 0; i < 8; i += 1) matrix[8][size - 1 - i] = bit(i);
  for (let i = 8; i < 15; i += 1) matrix[size - 15 + i][8] = bit(i);
  matrix[size - 8][8] = true;
  return matrix;
}

function qrDataUrl(trackingCode) {
  const matrix = qrMatrix(trackingCode);
  const cells = [];
  matrix.forEach((row, y) => row.forEach((on, x) => { if (on) cells.push(`<rect x="${x}" y="${y}" width="1" height="1"/>`); }));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-4 -4 29 29" shape-rendering="crispEdges"><rect x="-4" y="-4" width="29" height="29" fill="#fff"/><g fill="#0b2038">${cells.join('')}</g></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function buildPickupPass(state, user, id) {
  const request = state.requests.find((entry) => entry.id === Number(id) && entry.student_user_id === user.id);
  if (!request) throw new LocalRuleError('Request was not found.', 404, 'REQUEST_NOT_FOUND');
  if (!['READY_FOR_PICKUP', 'READY_FOR_CLAIM', 'READY FOR CLAIM'].includes(request.workflow_stage)) throw new LocalRuleError('The pickup pass is available when a request is ready.', 409, 'REQUEST_NOT_READY');
  const document = state.catalog.find((entry) => entry.id === request.document_id);
  const payload = request.qr_payload || request.claim_number || request.claim_code;
  return { trackingCode: request.tracking_code, claimCode: request.claim_number || request.claim_code, studentName: user.full_name, studentId: String(user.school_or_emp_id || user.id), documentName: document?.name, releaseWindow: request.release_window, verificationData: payload, qrPayload: payload, qrCode: request.qr_code || qrDataUrl(payload), counterInstructions: 'Present this pass and a valid ID at the Registrar’s Claims & Release Counter.' };
}

function clearanceCopy(state, user) {
  const request = state.requests.find((item) => item.student_user_id === user.id && !isCancelled(item) && item.workflow_stage !== 'RELEASED');
  let records = request ? userClearances(state, user.id, request.id) : userClearances(state, user.id)
    .reduce((latest, record) => {
      const index = latest.findIndex((item) => item.signatory_role === record.signatory_role);
      if (index < 0) latest.push(record);
      else if (new Date(record.updated_at || 0) > new Date(latest[index].updated_at || 0)) latest[index] = record;
      return latest;
    }, []);
  const required = request?.required_signatories || SIGNATORIES;
  if (!request && records.length < required.length) {
    const profiles = (state.signatory_student_records || []).filter((item) =>
      String(item.student_id || '').trim().toUpperCase() === String(user.school_or_emp_id || '').trim().toUpperCase()
      || String(item.institutional_email || '').trim().toLowerCase() === String(user.email || '').trim().toLowerCase());
    const byRole = new Map(records.map((item) => [item.signatory_role, item]));
    for (const profile of profiles) {
      const role = AGENT_CLEARANCE_ROLES[normalizeChecklistRole(profile.role)];
      if (!role || (byRole.has(role) && byRole.get(role).status !== 'PENDING')) continue;
      const missing = (profile.checklist_json || []).filter((item) => item.is_required !== false && item.checked !== true);
      const reasons = missing.length ? missing.map((item) => `Missing requirement: ${item.label || item.requirement_key}`) : ['All required signatory requirements are met.'];
      const record = { signatory_role: role, status: missing.length ? 'HOLD' : 'CLEARED', reasons, updated_at: profile.updated_at };
      const prior = byRole.get(role);
      if (prior) records.splice(records.indexOf(prior), 1, record);
      else records.push(record);
      byRole.set(role, record);
    }
  }
  if (!records.length) throw new LocalRuleError('Clearance records are not available yet.', 409, 'CLEARANCE_NOT_REQUIRED');
  const blockers = records.filter((record) => record.status !== 'CLEARED');
  if (!requestClearanceComplete(state, request) || blockers.length) throw new LocalRuleError('The Student Copy of Clearance is available after all required signatories clear the record.', 422, 'CLEARANCE_INCOMPLETE', blockers);
  const rows = records.map((record) => `<tr><th>${escapeHtml(record.signatory_role)}</th><td>${escapeHtml(record.status)}</td><td>${escapeHtml(new Date(record.updated_at).toLocaleString())}</td></tr>`).join('');
  return new Blob([`<!doctype html><html lang="en"><meta charset="utf-8"><title>Student Copy of Clearance</title><style>body{font:16px Arial;margin:2rem;color:#172033}table{border-collapse:collapse;width:100%}th,td{border:1px solid #9aa4b2;padding:.7rem;text-align:left}</style><h1>CMDI Student Copy of Clearance</h1><p>${escapeHtml(user.full_name)} · ${escapeHtml(user.school_or_emp_id)}</p><table><thead><tr><th>Signatory</th><th>Status</th><th>Last updated</th></tr></thead><tbody>${rows}</tbody></table></html>`], { type: 'text/html' });
}

function staffDirectory(state) {
  return state.users.filter((user) => user.portal_type === 'staff').map((user) => ({
    id: user.id, full_name: user.full_name, school_or_emp_id: user.school_or_emp_id,
    email: user.email, role: user.role, is_active: user.is_active,
  }));
}

function adminAudit(state, search, limit) {
  const term = String(search || '').toLowerCase();
  return state.audit_logs.filter((entry) => !term || JSON.stringify(entry).toLowerCase().includes(term)).slice(0, Math.min(200, Math.max(1, Number(limit) || 100)));
}
const MIGRATED_TRANSACTIONS_CACHE_TTL_MS = 60_000;
let migratedTransactionsCache = null;
let migratedTransactionsCacheExpiresAt = 0;
let migratedTransactionsFetchPromise = null;
let migratedTransactionsCacheGeneration = 0;

async function fetchSupabaseMigratedTransactions() {
  if (migratedTransactionsCache && Date.now() < migratedTransactionsCacheExpiresAt) return migratedTransactionsCache;
  if (migratedTransactionsFetchPromise) return migratedTransactionsFetchPromise;

  const url = window.SUPABASE_URL;
  const key = window.SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return [];

  const selectCols = [
    'transaction_id', 'request_date', 'primary_document', 'document_count_in_bundle',
    'doc_flags', 'student_level', 'program_or_strand', 'total_fee_php',
    'actual_turnaround_days', 'is_delayed_binary', 'requires_9_office_clearance', 'source_batch',
  ].join(',');

  const pageSize = 1000;
  const cacheGeneration = migratedTransactionsCacheGeneration;
  const fetchPromise = (async () => {
    const allRows = [];

    for (let offset = 0; ; offset += pageSize) {
      const endpoint = `${url}/rest/v1/registrar_analytics_transactions?select=${encodeURIComponent(selectCols)}&is_migrated=eq.true&order=request_date.asc,transaction_id.asc`;
      const res = await fetch(endpoint, {
        headers: {
          apikey: key,
          Range: `${offset}-${offset + pageSize - 1}`,
        },
      });
      if (!res.ok) throw new Error(`Supabase analytics fetch failed (${res.status}).`);
      const chunk = await res.json();
      if (!Array.isArray(chunk) || chunk.length === 0) break;

      for (const row of chunk) {
        allRows.push({
          ...row,
          doc_flags: typeof row.doc_flags === 'string' ? JSON.parse(row.doc_flags || '{}') : (row.doc_flags || {}),
          is_delayed_binary: Boolean(row.is_delayed_binary),
          is_migrated: true,
        });
      }
      if (chunk.length < pageSize) break;
    }

    if (cacheGeneration === migratedTransactionsCacheGeneration) {
      migratedTransactionsCache = allRows;
      migratedTransactionsCacheExpiresAt = Date.now() + MIGRATED_TRANSACTIONS_CACHE_TTL_MS;
    }
    return allRows;
  })();
  migratedTransactionsFetchPromise = fetchPromise;
  try {
    return await fetchPromise;
  } finally {
    if (migratedTransactionsFetchPromise === fetchPromise) migratedTransactionsFetchPromise = null;
  }
}
async function registrarAnalyticsLocal(state, query) {
  const granularity = String(query.get('granularity') || 'monthly').toLowerCase();
  const source = String(query.get('source') || 'all').toLowerCase();
  const documentType = query.get('documentType') || 'ALL';
  if (!['daily', 'weekly', 'monthly', 'yearly'].includes(granularity)) throw new LocalRuleError('Choose daily, weekly, monthly, or yearly granularity.', 400, 'INVALID_GRANULARITY');
  if (!['all', 'live', 'migrated'].includes(source)) throw new LocalRuleError('Choose all, live, or migrated data.', 400, 'INVALID_ANALYTICS_SOURCE');
  const localMigrated = source === 'live' ? [] : (state.migrated_transactions || []).map((item) => ({ ...item, is_migrated: true }));
  const remoteMigrated = source === 'live' ? [] : await fetchSupabaseMigratedTransactions();
  const byId = new Map();
  for (const item of [...remoteMigrated, ...localMigrated]) {
    byId.set(String(item.transaction_id), item);
  }
  const migrated = [...byId.values()];
  const catalog = new Map(state.catalog.map((item) => [String(item.id), item]));
  const users = new Map(state.users.map((item) => [String(item.id), item]));
  const live = source === 'migrated' ? [] : (state.requests || []).filter((item) => !isCancelled(item)).map((request) => {
    const document = catalog.get(String(request.document_id)) || {};
    const student = users.get(String(request.student_user_id)) || {};
    return {
      transaction_id: request.tracking_code || String(request.id), request_date: request.created_at,
      primary_document: document.name || request.document_name || request.document_type || 'Unspecified',
      document_count_in_bundle: request.quantity || 1, doc_flags: flagsForRegistrarDocument(document.name || request.document_type), student_level: student.program_level,
      program_or_strand: student.strand_or_course, total_fee_php: request.computed_total_fee || request.total_fee || 0,
      actual_turnaround_days: request.actual_turnaround_days || 0, is_delayed_binary: Boolean(request.is_delayed_binary),
      requires_9_office_clearance: Boolean(document.requires_clearance), is_migrated: false,
    };
  });
  return { ...aggregateRegistrarTransactions([...live, ...migrated], { granularity, documentType }), granularity, source, documentType };
}

function localRegistrarImport(state, user, body) {
  if (user.role !== 'Registrar') throw new LocalRuleError('Only the Registrar can import historical transactions.', 403, 'ROLE_FORBIDDEN');
  const sourceRows = Array.isArray(body?.records) ? body.records : Array.isArray(body?.rows) ? body.rows : [];
  const normalized = normalizeRegistrarImportRows(sourceRows);
  if (!normalized.length) throw new LocalRuleError('No valid Transaction_ID and Request_Date rows were found.', 400, 'NO_VALID_TRANSACTIONS');
  state.migrated_transactions ||= [];
  const sourceBatch = String(body.source_batch || `${String(body.source_file || body.filename || 'registrar-import.csv').slice(0, 180)}:${new Date().toISOString()}`);
  let inserted = 0; let updated = 0;
  for (const row of normalized) {
    const existing = state.migrated_transactions.find((item) => item.transaction_id === row.transaction_id);
    const saved = { ...row, source_batch: sourceBatch, is_migrated: true };
    if (existing) { Object.assign(existing, saved); updated += 1; }
    else { state.migrated_transactions.push(saved); inserted += 1; }
  }
  addAudit(state, user, 'REGISTRAR_HISTORICAL_IMPORT', 'registrar_analytics', sourceBatch, { inserted, updated, skipped: sourceRows.length - normalized.length });
  writeStore(state);
  migratedTransactionsCacheGeneration += 1;
  migratedTransactionsCache = null;
  migratedTransactionsCacheExpiresAt = 0;
  migratedTransactionsFetchPromise = null;
  return { sourceBatch, totalRows: sourceRows.length, inserted, updated, skipped: Math.max(0, sourceRows.length - normalized.length), upserted: inserted + updated };
}

function superAdminOnly(user) {
  if (!['SUPER_ADMIN', 'IT_ADMIN'].includes(String(user.role || '').toUpperCase())) {
    throw new LocalRuleError('Only SUPER_ADMIN can manage Student Master Records.', 403, 'ROLE_FORBIDDEN');
  }
}

function masterRecordSummary(state, record) {
  const user = state.users.find((entry) => entry.id === record.user_id
    || (entry.portal_type === 'student' && String(entry.school_or_emp_id || '').toUpperCase() === String(record.student_id).toUpperCase()));
  const identity = { id: user?.id ?? record.user_id, user_id: record.user_id, student_id: record.student_id,
    school_or_emp_id: record.student_id, email: record.institutional_email, institutional_email: record.institutional_email };
  const activeRequests = (state.requests || []).filter((request) => isActiveDocumentRequest(request) && requestBelongsToUser(request, identity));
  const latest = (state.requests || []).filter((request) => requestBelongsToUser(request, identity) && !isCancelled(request))
    .sort((a, b) => Number(b.id) - Number(a.id))[0];
  const cleared = latest ? new Set((state.clearances || []).filter((item) => String(item.request_id) === String(latest.id)
    && String(item.status).toUpperCase() === 'CLEARED').map((item) => normalizeChecklistRole(item.signatory_role))).size : 0;
  return { ...record, signatories_cleared: cleared, signatories_total: 7, active_request_count: activeRequests.length };
}

function validateMasterBody(body) {
  const full_name = String(body?.full_name || '').trim();
  const student_id = String(body?.student_id || '').trim();
  const institutional_email = String(body?.institutional_email || '').trim().toLowerCase();
  const program_level = String(body?.program_level || '').trim().toUpperCase();
  const program = String(body?.program || '').trim();
  if (full_name.length < 2 || full_name.length > 160 || !student_id || student_id.length > 64
      || !EMAIL_PATTERN.test(institutional_email) || !['COLLEGE', 'SHS'].includes(program_level) || program.length > 120) {
    throw new LocalRuleError('Provide a valid full name, student ID, @cmdi.edu.ph email, and academic level.', 400, 'INVALID_STUDENT_MASTER_RECORD');
  }
  return { full_name, student_id, institutional_email, program_level, program: program || null };
}

function provisionLocalSignatoryRecords(state, student) {
  state.signatory_student_records ||= [];
  for (const role of Object.keys(LOCAL_SIGNATORY_RECORD_REQUIREMENTS)) {
    const record = state.signatory_student_records.find((item) => normalizeChecklistRole(item.role) === role
      && String(item.student_id).toUpperCase() === student.student_id.toUpperCase());
    const checklist_json = LOCAL_SIGNATORY_RECORD_REQUIREMENTS[role].map(([requirement_key, label]) => ({ requirement_key, label, is_required: true, checked: false }));
    if (record) Object.assign(record, { student_name: student.full_name, institutional_email: student.institutional_email });
    else state.signatory_student_records.push({ student_id: student.student_id, student_name: student.full_name, institutional_email: student.institutional_email, role, checklist_json, updated_by: 'SUPER_ADMIN', updated_at: new Date().toISOString() });
  }
}

function reevaluateLocalStudent(state, studentId, deleted = false) {
  const matchingUsers = state.users.filter((user) => user.portal_type === 'student'
    && String(user.school_or_emp_id || '').toUpperCase() === String(studentId).toUpperCase());
  const userIds = new Set(matchingUsers.map((user) => user.id));
  const now = new Date().toISOString();
  for (const clearance of state.clearances || []) {
    if (!userIds.has(clearance.student_user_id) || !clearanceQueueIsActive(state, clearance.student_user_id, clearance.request_id, clearance.signatory_role)) continue;
    const role = normalizeChecklistRole(clearance.signatory_role);
    const record = deleted ? null : state.signatory_student_records.find((item) => normalizeChecklistRole(item.role) === role
      && String(item.student_id).toUpperCase() === String(studentId).toUpperCase());
    const unchecked = (record?.checklist_json || []).filter((item) => item.is_required !== false && item.checked !== true);
    const reasons = deleted ? ['Student ID not Found'] : unchecked.map((item) => `Missing requirement: ${item.label || item.requirement_key}`);
    if (!deleted && !unchecked.length) reasons.push('All required signatory requirements are met.');
    clearance.status = deleted ? 'HOLD' : unchecked.length ? 'HOLD' : 'CLEARED';
    clearance.decision = deleted ? 'NEEDS_REVIEW' : unchecked.length ? 'NEEDS_REVIEW' : 'APPROVED';
    clearance.reasons = reasons;
    clearance.remarks = reasons.join(' ');
    clearance.actor_type = 'ai_agent';
    clearance.agent_id = `${role.toLowerCase()}-clearance-agent-v1`;
    clearance.updated_at = now;
  }
}

function studentMasterRoute(state, user, path, method, body) {
  superAdminOnly(user);
  const base = '/admin/student-master-records';
  if (path === base && method === 'GET') return { students: state.students.map((record) => masterRecordSummary(state, record)).sort((a, b) => a.full_name.localeCompare(b.full_name)) };
  if (path === base && method === 'POST') {
    const student = validateMasterBody(body);
    const matches = state.students.filter((item) => normalizeStudentId(item.student_id) === normalizeStudentId(student.student_id));
    if (state.students.some((item) => !matches.includes(item)
      && String(item.institutional_email || '').trim().toLowerCase() === student.institutional_email.trim().toLowerCase())) {
      throw new LocalRuleError('This institutional email belongs to a different student ID.', 409, 'STUDENT_EMAIL_CONFLICT');
    }
    clearStudentTombstone(state, student.student_id, student.institutional_email);
    const existing = [...matches].sort((a, b) => Number(Boolean(b.user_id)) - Number(Boolean(a.user_id))
      || masterRecordSummary(state, b).signatories_cleared - masterRecordSummary(state, a).signatories_cleared)[0];
    const account = state.users.find((item) => item.portal_type === 'student'
      && normalizeStudentId(item.school_or_emp_id || item.student_id) === normalizeStudentId(student.student_id));
    if (account) Object.assign(account, { full_name: student.full_name, school_or_emp_id: student.student_id, email: student.institutional_email,
      program_level: account.program_level || student.program_level, strand_or_course: account.strand_or_course || student.program });
    const record = existing || { id: nextId(state, 'studentMaster'), created_at: new Date().toISOString() };
    Object.assign(record, { ...student, user_id: account?.id || existing?.user_id || null,
      program: student.program || existing?.program || null, updated_at: new Date().toISOString() });
    if (!existing) state.students.push(record);
    else state.students = state.students.filter((item) => item === record || !matches.includes(item));
    const effectiveStudent = { ...student, program: record.program };
    provisionLocalSignatoryRecords(state, effectiveStudent);
    reevaluateLocalStudent(state, student.student_id);
    addAudit(state, user, existing ? 'STUDENT_MASTER_UPDATED' : 'STUDENT_MASTER_CREATED', 'student_master_record', record.id, { studentId: student.student_id });
    writeStore(state);
    return { student: masterRecordSummary(state, record) };
  }
  const match = new RegExp(`^${base}/([^/]+)$`).exec(path);
  if (!match) return null;
  let record;
  try {
    const selector = decodeURIComponent(match[1]);
    record = state.students.find((item) => String(item.id) === selector)
      || state.students.find((item) => normalizeStudentId(item.student_id) === normalizeStudentId(selector))
      || state.students.find((item) => normalizeStudentEmail(item.institutional_email || item.email) === normalizeStudentEmail(selector));
  } catch { record = null; }
  if (!record) throw new LocalRuleError('Student master record was not found.', 404, 'STUDENT_MASTER_NOT_FOUND');
  if (method === 'PATCH' || method === 'PUT') {
    const next = validateMasterBody(body);
    if (state.students.some((item) => item.id !== record.id && (String(item.student_id).toUpperCase() === next.student_id.toUpperCase()
      || String(item.institutional_email).toLowerCase() === next.institutional_email))) throw new LocalRuleError('Student ID or institutional email already exists.', 409, 'STUDENT_MASTER_DUPLICATE');
    const oldId = record.student_id;
    const account = state.users.find((item) => item.id === record.user_id || (item.portal_type === 'student' && String(item.school_or_emp_id).toUpperCase() === oldId.toUpperCase()));
    if (account) Object.assign(account, { full_name: next.full_name, school_or_emp_id: next.student_id, email: next.institutional_email, program_level: next.program_level, strand_or_course: next.program });
    Object.assign(record, next, { user_id: account?.id || null, updated_at: new Date().toISOString() });
    for (const row of state.signatory_student_records.filter((item) => String(item.student_id).toUpperCase() === oldId.toUpperCase())) {
      row.student_id = next.student_id; row.student_name = next.full_name; row.institutional_email = next.institutional_email;
    }
    for (const request of state.requests.filter((item) => account && item.student_user_id === account.id)) Object.assign(request, { student_id: next.student_id, student_name: next.full_name, institutional_email: next.institutional_email, program_level: next.program_level });
    reevaluateLocalStudent(state, next.student_id);
    addAudit(state, user, 'STUDENT_MASTER_UPDATED', 'student_master_record', record.id, { oldStudentId: oldId, studentId: next.student_id });
    writeStore(state);
    return { student: masterRecordSummary(state, record) };
  }
  if (method === 'DELETE') {
    const oldId = record.student_id;
    const oldEmail = normalizeStudentEmail(record.institutional_email || record.email);
    const oldIdKey = normalizeStudentId(oldId);
    const matchesIdentity = (item) => (oldIdKey && normalizeStudentId(item.student_id || item.school_or_emp_id) === oldIdKey)
      || (oldEmail && normalizeStudentEmail(item.email || item.institutional_email) === oldEmail);
    const accounts = state.users.filter((item) => item.portal_type === 'student'
      && (String(item.id) === String(record.user_id) || matchesIdentity(item)));
    const userIds = new Set(accounts.map((item) => String(item.id)));
    const requestIds = new Set((state.requests || []).filter((item) =>
      (item.student_user_id != null && userIds.has(String(item.student_user_id))) || matchesIdentity(item)).map((item) => String(item.id)));
    mergeStudentTombstones(state, [{ student_id: oldId, email: oldEmail, deleted_at: new Date().toISOString() }]);
    purgeGuidanceLocalCache(oldId, oldEmail);
    state.users = state.users.filter((item) => !userIds.has(String(item.id)));
    state.students = state.students.filter((item) => item.id !== record.id && !matchesIdentity(item)
      && !(item.user_id != null && userIds.has(String(item.user_id))));
    state.requests = (state.requests || []).filter((item) => !requestIds.has(String(item.id)));
    const matchesStudent = (item) => matchesIdentity(item)
      || (item.student_user_id != null && userIds.has(String(item.student_user_id)))
      || (item.user_id != null && userIds.has(String(item.user_id)))
      || (item.request_id != null && requestIds.has(String(item.request_id)));
    for (const key of ['signatory_student_records', 'student_requirement_checks', 'clearances', 'payments', 'notifications']) {
      state[key] = (state[key] || []).filter((item) => !matchesStudent(item));
    }
    for (const key of ['guidance', 'guidance_records', 'guidance_clearance_records', 'guidance_store']) {
      const store = state[key];
      if (Array.isArray(store)) state[key] = store.filter((item) => !matchesStudent(item));
      else if (store && typeof store === 'object') {
        for (const [storeKey, value] of Object.entries(store)) {
          if (normalizeStudentId(storeKey) === normalizeStudentId(oldId)
              || (oldEmail && normalizeStudentEmail(storeKey) === oldEmail)
              || requestIds.has(String(storeKey))
              || (value && typeof value === 'object' && matchesStudent(value))) delete store[storeKey];
        }
      }
    }
    addAudit(state, user, 'STUDENT_MASTER_DELETED', 'student_master_record', record.id, { studentId: oldId });
    writeStore(state);
    return { deleted: true };
  }
  return null;
}

async function dispatch(portal, path, method, body, token) {
  const normalizedPath = path.split('?')[0];
  const query = new URLSearchParams(path.includes('?') ? path.slice(path.indexOf('?') + 1) : '');
  if (normalizedPath === '/auth/student/register' && method === 'POST' && portal === 'student') return register('student', body);
  if (normalizedPath === '/auth/student/login' && method === 'POST' && portal === 'student') return login('student', body);
  if (normalizedPath === '/auth/admin/register' && method === 'POST' && portal === 'admin') return register('staff', body);
  if (normalizedPath === '/auth/admin/login' && method === 'POST' && portal === 'admin') return login('staff', body);

  if (portal === 'student') {
    const { state, user } = currentUser('student', token);
    if (normalizedPath === '/student/dashboard' && method === 'GET') {
      const live = await getStudentClearanceRecords(user.school_or_emp_id || user.student_id, user.email);
      const dashboard = studentDashboard(state, user);
      dashboard.clearances = live.records;
      dashboard.clearanceProgress = { cleared: live.records.filter((item) => item.status === 'CLEARED').length, total: 7 };
      dashboard.kpis.clearedSignatories = dashboard.clearanceProgress.cleared;
      return dashboard;
    }
    if (normalizedPath === '/student/clearances/sync' && method === 'GET') return await getStudentClearanceRecords(user.school_or_emp_id || user.student_id, user.email);
    if (normalizedPath === '/documents' && method === 'GET') {
      const documents = state.catalog.filter((item) => item.eligible_program === 'BOTH' || item.eligible_program === user.program_level)
        .map(({ processing_days_label, processing_days, turnaround_days, ...item }) => item);
      return { documents };
    }
    if (normalizedPath === '/student/requests' && method === 'POST') return createStudentRequest(state, user, body);
    if (normalizedPath === '/student/requests/draft' && method === 'POST') return startStudentDraft(state, user, body);
    if (normalizedPath === '/student/requests/payment' && method === 'POST') return submitStudentPayment(state, user, body);
    const cancelRequest = /^\/student\/requests\/([^/]+)\/cancel$/.exec(normalizedPath);
    if (cancelRequest && method === 'POST') return cancelStudentRequest(state, user, cancelRequest[1]);
    if (normalizedPath === '/student/clearance/copy' && method === 'GET') return clearanceCopy(state, user);
    const pickupMatch = /^\/student\/requests\/(\d+)\/pickup-pass$/.exec(normalizedPath);
    if (pickupMatch && method === 'GET') return buildPickupPass(state, user, pickupMatch[1]);
  }

  if (portal === 'admin') {
    const { state, user } = currentUser('staff', token);
    const checklistRoute = /^\/clearance\/([^/]+)\/checklist$/.exec(normalizedPath);
    if (checklistRoute && ['GET', 'POST'].includes(method)) {
      const role = normalizeChecklistRole(decodeURIComponent(checklistRoute[1]));
      if (!Object.hasOwn(LOCAL_SIGNATORY_RECORD_REQUIREMENTS, role)) throw new LocalRuleError('Unsupported signatory role.', 400, 'UNSUPPORTED_SIGNATORY_ROLE');
      if (normalizeChecklistRole(user.role) !== role) throw new LocalRuleError('Only the assigned signatory can manage this checklist.', 403, 'ROLE_FORBIDDEN');
      if (method === 'GET') {
        const requestId = query.get('request_id') || `student:${query.get('student_id') || ''}`;
        const studentId = query.get('student_id');
        if (!studentId) throw new LocalRuleError('student_id is required.', 400, 'STUDENT_ID_REQUIRED');
        const checklist = await getLocalSignatoryChecklist({ signatory_role: role, request_id: requestId, student_id: studentId });
        return { ok: true, role, request_id: query.get('request_id'), student_id: studentId, document_type: query.get('document_type') || 'DIPLOMA', student_record: checklist.student_record, checklist };
      }
      if (!body?.student_id || !Array.isArray(body.checked_keys)) throw new LocalRuleError('student_id and checked_keys are required.', 400, 'CHECKLIST_INPUT_REQUIRED');
      const result = await saveLocalSignatoryChecklist({
        ...body,
        signatory_role: role,
        requirement_items: body.checklist_json,
        evaluate_ai: body.evaluate_ai !== false,
      });
      return {
        ok: true, role, student_id: String(body.student_id), checked_keys: result.items.filter((item) => item.checked).map((item) => item.requirement_key),
        student_record: result.student_record, checklist: result, clearance: result.clearance, reevaluations: result.reevaluations,
      };
    }
    if (normalizedPath === '/registrar/analytics' && method === 'GET') {
      if (user.role !== 'Registrar') throw new LocalRuleError('Only the Registrar can view Registrar analytics.', 403, 'ROLE_FORBIDDEN');
      return await registrarAnalyticsLocal(state, query);
    }
    if (normalizedPath === '/registrar/migration/import' && method === 'POST') return localRegistrarImport(state, user, body);
    if (normalizedPath === '/admin/student-master-records' || normalizedPath.startsWith('/admin/student-master-records/')) {
      const result = studentMasterRoute(state, user, normalizedPath, method, body);
      if (result) return result;
    }
    if (normalizedPath === '/staff/workspace' && method === 'GET') return getStaffWorkspace(state, user);
    if (normalizedPath === '/staff/student-directory' && method === 'GET') {
      return { students: (state.students || []).map((student) => ({ ...student, id: student.user_id || student.id })) };
    }
    if (normalizedPath === '/staff/claims/verify' && method === 'POST') return verifyClaim(state, user, body?.code);
    if (normalizedPath === '/staff/claims/release' && method === 'POST') return releaseClaim(state, user, body?.code, body?.claim_mode);
    if (normalizedPath === '/staff/claims/reprint' && method === 'POST') {
      if (user.role !== 'Registrar' || user.email?.toLowerCase() !== 'registrar@cmdi.edu.ph') throw new LocalRuleError('Only the CMDI Registrar can reprint released documents.', 403, 'ROLE_FORBIDDEN');
      const request = resolveClaimRequest(state, body?.code);
      if (request.workflow_stage !== 'RELEASED' || !request.released_at) throw new LocalRuleError('Only released transactions can be reprinted.', 409, 'NOT_RELEASED');
      return { request: claimSummary(state, request), issuedAt: request.released_at, reprint: true };
    }
    const clearanceMatch = /^\/staff\/clearance\/(\d+)$/.exec(normalizedPath);
    if (clearanceMatch && method === 'PATCH') {
      const clearance = clearanceAction(state, user, clearanceMatch[1], body?.status, body?.remarks);
      writeStore(state);
      return { clearance };
    }
    if (normalizedPath === '/staff/clearance/bulk' && method === 'POST') {
      if (!Array.isArray(body?.clearanceIds) || !body.clearanceIds.length) throw new LocalRuleError('Choose clearance records to approve.', 400, 'INVALID_CLEARANCE_IDS');
      const status = body.status || 'CLEARED';
      if (!['CLEARED', 'HOLD'].includes(status)) throw new LocalRuleError('Bulk action must be CLEARED or HOLD.', 400, 'INVALID_CLEARANCE_ACTION');
      if (status === 'HOLD' && (!String(body.remarks || '').trim() || String(body.remarks).trim().length > 1000)) throw new LocalRuleError('A bulk hold requires itemized deficiency remarks.', 400, 'HOLD_REMARKS_REQUIRED');
      const copy = structuredClone(state);
      const ids = [...new Set(body.clearanceIds.map(Number))];
      const own = ids.map((id) => copy.clearances.find((record) => record.id === id)).filter((record) => record && record.signatory_role === user.role);
      const skippedIds = ids.filter((id) => !own.some((record) => record.id === id));
      for (const record of own) clearanceAction(copy, user, record.id, status, body.remarks);
      writeStore(copy);
      return { updatedIds: own.map((record) => record.id), approvedIds: status === 'CLEARED' ? own.map((record) => record.id) : [], heldIds: status === 'HOLD' ? own.map((record) => record.id) : [], skippedIds };
    }
    const staffRequest = /^\/staff\/requests\/([^/]+)$/.exec(normalizedPath);
    if (staffRequest && method === 'PATCH') return updateStaffRequest(state, user, staffRequest[1], body || {});
    const proof = /^\/staff\/requests\/(\d+)\/files\/payment_proof$/.exec(normalizedPath);
    if (proof && method === 'GET') {
      const request = state.requests.find((entry) => entry.id === Number(proof[1]));
      if (!request?.payment_proof_ref) throw new LocalRuleError('This request has no payment proof.', 404, 'PROOF_NOT_FOUND');
      throw new LocalRuleError('Payment proof file storage is unavailable for this record.', 501, 'PAYMENT_PROOF_STORAGE_UNAVAILABLE');
    }
    if (normalizedPath === '/admin/staff-directory' && method === 'GET') {
      if (user.role !== 'I.T.') throw new LocalRuleError('Only I.T. can view staff account controls.', 403, 'ROLE_FORBIDDEN');
      return { accounts: staffDirectory(state) };
    }
    const accountStatus = /^\/admin\/staff-directory\/(\d+)\/status$/.exec(normalizedPath);
    if (accountStatus && method === 'PATCH') {
      if (user.role !== 'I.T.') throw new LocalRuleError('Only I.T. can change staff access.', 403, 'ROLE_FORBIDDEN');
      const account = state.users.find((entry) => entry.id === Number(accountStatus[1]) && entry.portal_type === 'staff');
      if (!account) throw new LocalRuleError('Staff account was not found.', 404, 'ACCOUNT_NOT_FOUND');
      if (account.id === user.id && body?.is_active === false) throw new LocalRuleError('You cannot deactivate your own account.', 422, 'SELF_DEACTIVATION_FORBIDDEN');
      account.is_active = Boolean(body?.is_active);
      addAudit(state, user, account.is_active ? 'STAFF_ACCOUNT_ACTIVATED' : 'STAFF_ACCOUNT_DEACTIVATED', 'user', account.id);
      writeStore(state);
      return { account: { id: account.id, is_active: account.is_active } };
    }
    if (normalizedPath === '/admin/settings' && method === 'PATCH') {
      if (user.role !== 'I.T.') throw new LocalRuleError('Only I.T. can change system settings.', 403, 'ROLE_FORBIDDEN');
      if (!/^\d{2}:\d{2}:00$/.test(body?.cutoff_start || '') || !/^\d{2}:\d{2}:00$/.test(body?.cutoff_end || '') || body.cutoff_start >= body.cutoff_end) throw new LocalRuleError('Cut-off start must be earlier than the end.', 400, 'INVALID_CUTOFF');
      state.settings.cutoff_start = body.cutoff_start;
      state.settings.cutoff_end = body.cutoff_end;
      state.settings.peak_season_tor = Boolean(body.peak_season_tor);
      state.settings.updated_by_user_id = user.id;
      addAudit(state, user, 'SYSTEM_SETTINGS_UPDATED', 'system_settings', 1, { ...state.settings });
      writeStore(state);
      return { settings: { ...state.settings } };
    }
    if (normalizedPath === '/admin/audit-log' && method === 'GET') {
      if (user.role !== 'I.T.') throw new LocalRuleError('Only I.T. can view the audit log.', 403, 'ROLE_FORBIDDEN');
      return { entries: adminAudit(state, query.get('search'), query.get('limit')) };
    }
    if (normalizedPath === '/admin/reset-demo-data' && method === 'POST') {
      if (user.role !== 'I.T.') throw new LocalRuleError('Only I.T. can reset demo data.', 403, 'ROLE_FORBIDDEN');
      const fresh = seedState();
      writeStore(fresh);
      localStorage.removeItem(STUDENT_CLEARANCE_READ_KEY);
      return { reset: true };
    }
  }
  throw new LocalRuleError('No offline demo handler exists for this action.', 404, 'LOCAL_ROUTE_NOT_FOUND');
}

export async function localRequest(portal, path, options = {}) {
  const { method = 'GET', body, responseType = 'json', token } = options;
  if (options.signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
  await initializeSharedStore();
const data = await dispatch(portal, path, method.toUpperCase(), body, token);
  await writeQueue;
  if (responseType === 'blob') {
    if (!(data instanceof Blob)) throw new LocalRuleError('The local response is not a file.', 500, 'INVALID_LOCAL_RESPONSE');
    return data;
  }
  if (responseType === 'text') return String(data);
  return data;
}

export function resetLocalDemoStore() {
  writeStore(seedState());
}

// Load cached state immediately, then hydrate/seed the shared Supabase state on startup.
readStore();
initializeSharedStore();
