const STORE_KEY = 'cmdi_offline_demo_store_v1';
const SUPABASE_STORE_KEY = 'main_db';
let remoteReady = null;
let writeQueue = Promise.resolve();
let remoteHydrated = false;
let supabaseConfigErrorLogged = false;
const STUDENT_CLEARANCE_READ_KEY = 'cmdi_student_clearance_notifications_v1';
const STAFF_ROLES = Object.freeze([
  'Guidance Counselor', 'Librarian', 'OSAS', 'Research',
  'Cashier / Finance', 'Program Head', 'Registrar', 'I.T.',
]);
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
const DEFAULT_STAFF_ACCOUNTS = Object.freeze([
  ['Guidance Counselor', 'guidance@cmdi.edu.ph', 'Alicia Santos', 'EMP-001'],
  ['Librarian', 'librarian@cmdi.edu.ph', 'Benjamin Cruz', 'EMP-002'],
  ['OSAS', 'osas@cmdi.edu.ph', 'Carla Reyes', 'EMP-003'],
  ['Research', 'research@cmdi.edu.ph', 'Daniel Flores', 'EMP-004'],
  ['Cashier / Finance', 'cashier@cmdi.edu.ph', 'Elena Garcia', 'EMP-005'],
  ['Program Head', 'programhead@cmdi.edu.ph', 'Francis Mendoza', 'EMP-006'],
  ['Registrar', 'registrar@cmdi.edu.ph', 'Gloria Navarro', 'EMP-007'],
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
    counters: { user: 8, clearance: 1, request: 1, audit: 1, claim: 1 },
  };
}

function readStore() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.version === 1 && Array.isArray(parsed.users) && Array.isArray(parsed.catalog)) {
        let migrated = seedMissingDefaultStaff(parsed);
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
  const nextAvailableId = Math.max(
    Number(state.counters.user) || 1,
    ...state.users.map((user) => Number(user.id) + 1).filter(Number.isFinite),
  );
  let nextUserId = nextAvailableId;
  let added = false;
  for (const [role, email, full_name, school_or_emp_id] of DEFAULT_STAFF_ACCOUNTS) {
    if (state.users.some((user) => String(user.email || '').trim().toLowerCase() === email)) continue;
    state.users.push({
      id: nextUserId++, role, email, full_name, school_or_emp_id,
      password: DEFAULT_STAFF_PASSWORD, portal_type: 'staff', program_level: null,
      strand_or_course: null, is_active: true,
    });
    added = true;
  }
  if (added) state.counters.user = nextUserId;
  return added;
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

export async function initializeSharedStore() {
  if (!remoteReady) remoteReady = (async () => {
    try {
      const remote = await fetchRemoteStore();
      if (validSharedState(remote)) {
        const addedDefaults = seedMissingDefaultStaff(remote);
        const normalizedEstimates = normalizeProcessingEstimates(remote);
        const normalizedTiers = normalizeClearanceTiers(remote);
        localStorage.setItem(STORE_KEY, JSON.stringify(remote));
        if (addedDefaults || normalizedEstimates || normalizedTiers) await writeRemoteNow(remote);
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
  const addedDefaults = seedMissingDefaultStaff(remote);
  const normalizedEstimates = normalizeProcessingEstimates(remote);
  const normalizedTiers = normalizeClearanceTiers(remote);
  localStorage.setItem(STORE_KEY, JSON.stringify(remote));
  if (addedDefaults || normalizedEstimates || normalizedTiers) await writeRemoteNow(remote);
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
  const existing = state.users.find((user) => user.email === email);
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
    role = 'STUDENT_ALUMNI';
    programLevel = getField(body, 'program_level');
    strandOrCourse = String(getField(body, 'strand_or_course') || '').trim();
    if (!Object.hasOwn(STUDENT_PROGRAMS, programLevel) || !STUDENT_PROGRAMS[programLevel].includes(strandOrCourse)) {
      throw new LocalRuleError('Choose your program level and strand or course.', 400, 'INVALID_PROGRAM');
    }
  } else {
    role = getField(body, 'role');
    if (!STAFF_ROLES.includes(role)) throw new LocalRuleError('Choose one of the eight permitted staff roles.', 400, 'INVALID_ROLE');
  }
  if (state.users.some((user) => user.portal_type === portal && user.school_or_emp_id.toLowerCase() === schoolId.toLowerCase())) {
    throw new LocalRuleError('This ID is already registered in this portal.', 409, 'ID_ALREADY_REGISTERED');
  }
  const user = {
    id: nextId(state, 'user'), full_name: fullName, school_or_emp_id: schoolId,
    email, password, portal_type: portal, role, program_level: programLevel,
    strand_or_course: strandOrCourse, is_active: true,
  };
  state.users.push(user);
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
  else {
    const end = String(settings.cutoff_end || '12:00:00').split(':').map(Number);
    const current = parts.hour * 3600 + parts.minute * 60 + parts.second;
    const closeAt = end[0] * 3600 + end[1] * 60 + (end[2] || 0) + 59;
    if (current > closeAt) reason = 'AFTER_CUTOFF';
  }
  const queued = reason !== 'OPEN';
  return { status: queued ? 'QUEUED_NEXT_DAY' : 'OPEN', reason, nextWorkingDay: queued ? nextWorkingDay(parts, nonWorkingDays) : null, timeZone: 'Asia/Manila', cutoffStart: settings.cutoff_start, cutoffEnd: settings.cutoff_end };
}

function userClearances(state, userId, requestId = null) {
  return state.clearances.filter((record) => record.student_user_id === userId && (requestId === null || record.request_id === requestId || record.request_id == null))
    .sort((a, b) => SIGNATORIES.indexOf(a.signatory_role) - SIGNATORIES.indexOf(b.signatory_role));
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

function clearanceQueueIsActive(state, studentUserId, requestId = null) {
  const requests = state.requests.filter((request) => request.student_user_id === studentUserId
    && (requestId === null || request.id === requestId || requestId == null)
    && request.document_id && state.catalog.some((document) => document.id === Number(request.document_id)));
  return requests.some((request) => !isCancelled(request)
    && String(request.workflow_stage || '').trim().toUpperCase() !== 'RELEASED');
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
  if (String(id) === `clearance-${user.id}`) {
    for (const record of userClearances(state, user.id)) if (record.status !== 'CLEARED') Object.assign(record, { status: 'PENDING', remarks: null, acted_by_user_id: null, updated_at: new Date().toISOString() });
    writeStore(state);
    return { request: { id, status: 'CANCELLED', workflow_stage: 'CANCELLED' } };
  }
  const request = state.requests.find((entry) => String(entry.id) === String(id) && requestBelongsToUser(entry, user));
  if (!request) throw new LocalRuleError('Request was not found.', 404, 'REQUEST_NOT_FOUND');
  const stage = String(request.workflow_stage || request.status || '').trim().toUpperCase().replaceAll(' ', '_');
  if (isCancelled(request)) return { request: { id: request.id, status: 'CANCELLED', workflow_stage: 'CANCELLED' } };
  if (stage === 'RELEASED')
    throw new LocalRuleError('A released request can no longer be cancelled.', 409, 'REQUEST_NOT_CANCELLABLE');
  const now = new Date().toISOString();
  request.status = 'CANCELLED';
  request.workflow_stage = 'CANCELLED';
  request.cancelled_at = now;
  request.updated_at = now;
  if (request.is_draft) {
    for (const record of userClearances(state, user.id)) if (record.status !== 'CLEARED') Object.assign(record, { status: 'PENDING', remarks: null, acted_by_user_id: null, updated_at: now });
  }
  addAudit(state, user, 'DOCUMENT_REQUEST_CANCELLED', 'document_request', request.id, { trackingCode: request.tracking_code });
  writeStore(state);
  return { request: { id: request.id, status: request.status, workflow_stage: request.workflow_stage, cancelled_at: now } };
}

function getStaffWorkspace(state, user) {
  const role = user.role;
  const queues = {};
  if (SIGNATORIES.includes(role)) {
    queues.clearance = state.clearances.filter((record) => record.signatory_role === role && clearanceQueueIsActive(state, record.student_user_id, record.request_id))
      .map((record) => ({ ...record, clearance_id: record.id, created_at: state.requests.filter((request) => request.student_user_id === record.student_user_id).sort((a, b) => new Date(a.created_at) - new Date(b.created_at))[0]?.created_at, ...(() => { const student = state.users.find((entry) => entry.id === record.student_user_id); return { full_name: student?.full_name, school_or_emp_id: student?.school_or_emp_id, program_level: student?.program_level }; })() }));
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
    queues.academicEndorsement = state.clearances.filter((record) => record.signatory_role === 'Program Head' && clearanceQueueIsActive(state, record.student_user_id, record.request_id) && state.requests.some((request) => request.id === record.request_id && request.clearance_tier === 'FULL')).map((record) => {
      const student = state.users.find((entry) => entry.id === record.student_user_id);
      const levelTwo = SIGNATORIES.slice(0, 4).map((signatory) => state.clearances.find((item) => item.student_user_id === record.student_user_id && item.signatory_role === signatory));
      const finance = state.clearances.find((item) => item.student_user_id === record.student_user_id && item.signatory_role === 'Cashier / Finance');
      const studentRequests = state.requests.filter((request) => request.student_user_id === record.student_user_id && !isCancelled(request));
      return { id: record.id, clearance_id: record.id, student_user_id: record.student_user_id, created_at: studentRequests.sort((a, b) => new Date(a.created_at) - new Date(b.created_at))[0]?.created_at, full_name: student?.full_name, school_or_emp_id: student?.school_or_emp_id, program_level: student?.program_level, endorsement_status: record.status, finance_status: finance?.status || 'PENDING', guidance_status: levelTwo[0]?.status, librarian_status: levelTwo[1]?.status, osas_status: levelTwo[2]?.status, research_status: levelTwo[3]?.status, levelTwoComplete: levelTwo.length === 4 && levelTwo.every((item) => item?.status === 'CLEARED') };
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
    queues.finalClearanceSignOff = state.clearances.filter((record) => record.signatory_role === 'Registrar' && record.status !== 'CLEARED' && clearanceQueueIsActive(state, record.student_user_id, record.request_id) && ['FULL', 'DIPLOMA'].includes(state.requests.find((request) => request.id === record.request_id)?.clearance_tier)).map((record) => {
      const student = state.users.find((entry) => entry.id === record.student_user_id);
      return { ...record, created_at: state.requests.filter((request) => request.student_user_id === record.student_user_id).sort((a, b) => new Date(a.created_at) - new Date(b.created_at))[0]?.created_at, full_name: student?.full_name, school_or_emp_id: student?.school_or_emp_id };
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
  const records = request ? userClearances(state, user.id, request.id) : [];
  const required = request?.required_signatories || [];
  if (!request || !required.length) throw new LocalRuleError('This request does not have a clearance copy available.', 409, 'CLEARANCE_NOT_REQUIRED');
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

function dispatch(portal, path, method, body, token) {
  const normalizedPath = path.split('?')[0];
  const query = new URLSearchParams(path.includes('?') ? path.slice(path.indexOf('?') + 1) : '');
  if (normalizedPath === '/auth/student/register' && method === 'POST' && portal === 'student') return register('student', body);
  if (normalizedPath === '/auth/student/login' && method === 'POST' && portal === 'student') return login('student', body);
  if (normalizedPath === '/auth/admin/register' && method === 'POST' && portal === 'admin') return register('staff', body);
  if (normalizedPath === '/auth/admin/login' && method === 'POST' && portal === 'admin') return login('staff', body);

  if (portal === 'student') {
    const { state, user } = currentUser('student', token);
    if (normalizedPath === '/student/dashboard' && method === 'GET') return studentDashboard(state, user);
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
    if (normalizedPath === '/staff/workspace' && method === 'GET') return getStaffWorkspace(state, user);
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
  const data = dispatch(portal, path, method.toUpperCase(), body, token);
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
