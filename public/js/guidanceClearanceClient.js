// guidanceClearanceClient.js
import { apiRequest } from './admin/api.js';
import { isLocalRequestCancelled } from './local-demo-store.js';

const API_BASE = "/api/clearance/guidance";
const CLEARANCE_API_BASE = "/api/clearance";
const CACHE_KEY = "cmdi_guidance_clearance_cache";

function readCache() {
  try {
    return JSON.parse(localStorage.getItem(CACHE_KEY) || "{}");
  } catch {
    return {};
  }
}

function writeCache(requestId, payload) {
  const cache = readCache();
  cache[requestId] = {
    ...payload,
    cached_at: new Date().toISOString(),
  };
  localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
}

async function postJson(url, payload, action) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  let result;
  try { result = await response.json(); } catch { result = null; }
  if (!response.ok) {
    throw new Error(responseMessage(result, `${action} failed (HTTP ${response.status})`));
  }
  return result;
}

function responseMessage(result, fallback) {
  const candidates = [result?.error?.message, result?.error, result?.message, result?.data?.message];
  return candidates.find((value) => typeof value === 'string' && value.trim()) || fallback;
}

export async function evaluateAllClearances(requestRecord) {
  if (requestRecord?.request_id && await isLocalRequestCancelled(requestRecord.request_id)) {
    return { request_id: requestRecord.request_id, cancelled: true, steps: [] };
  }
  const payload = {
    ...requestRecord,
    request_id: requestRecord?.request_id ?? requestRecord?.id,
    student_id: requestRecord?.student_id ?? requestRecord?.school_or_emp_id,
    email: requestRecord?.email ?? requestRecord?.institutional_email,
  };
  const result = await postJson(`${CLEARANCE_API_BASE}/evaluate-all`, payload, "Clearance evaluation");
  if (payload.request_id) writeCache(payload.request_id, result);
  return { ...result, request_id: result.request_id || payload.request_id, student_id: result.student_id || payload.student_id };
}

export async function submitSignatoryHumanReview({
  signatory_role,
  request_id,
  student_id,
  decision,
  reviewed_by,
  notes,
}) {
  const role = String(signatory_role || "").trim().toUpperCase().replace(/[\s/-]+/g, "_")
    .replace(/^GUIDANCE_COUNSELOR$/, "GUIDANCE")
    .replace(/^CASHIER_FINANCE$/, "CASHIER");
  const result = await postJson(`${CLEARANCE_API_BASE}/${encodeURIComponent(role)}/human-review`, {
    request_id,
    student_id,
    decision,
    reviewed_by,
    notes,
  }, "Human clearance review");
  writeCache(request_id, { evaluation: result.storage?.data, routing: { next_step: decision === "APPROVED" ? "ADVANCE_TO_NEXT_SIGNATORY" : "BLOCKED_STUDENT_RESOLUTION" }, storage: result.storage });
  return result;
}

export async function getSignatoryChecklist({ signatory_role, request_id, student_id, document_type }) {
  const role = String(signatory_role || "").trim().toUpperCase().replace(/[\s/-]+/g, "_")
    .replace(/^GUIDANCE_COUNSELOR$/, "GUIDANCE")
    .replace(/^CASHIER_FINANCE$/, "CASHIER");
  const query = new URLSearchParams({ request_id, student_id, document_type });
  try {
    return await apiRequest(`/clearance/${encodeURIComponent(role)}/checklist?${query}`, { method: 'GET' });
  } catch (error) {
    throw new Error(error?.message || 'Checklist could not be loaded.');
  }
}

export async function getSignatoryStudentRecords(signatory_role) {
  const role = String(signatory_role || '').trim().toUpperCase().replace(/[\s/-]+/g, '_')
    .replace(/^GUIDANCE_COUNSELOR$/, 'GUIDANCE')
    .replace(/^CASHIER_FINANCE$/, 'CASHIER');
  const response = await fetch(`${CLEARANCE_API_BASE}/${encodeURIComponent(role)}/records`);
  let result;
  try { result = await response.json(); } catch { result = null; }
  if (!response.ok) throw new Error(responseMessage(result, `Student records could not be loaded (HTTP ${response.status})`));
  return result;
}

export async function getActiveStudentDirectory() {
  const result = await apiRequest('/staff/student-directory');
  return Array.isArray(result?.students) ? result.students : [];
}

export function filterToActiveStudents(records = [], students = []) {
  const ids = new Set(students.flatMap((student) => [student.student_id, student.school_or_emp_id]
    .filter(Boolean).map((value) => String(value).trim().toUpperCase())));
  const emails = new Set(students.map((student) => String(student.institutional_email || student.email || '').trim().toLowerCase()).filter(Boolean));
  const userIds = new Set(students.map((student) => String(student.user_id || student.id || '')).filter(Boolean));
  return records.filter((record) => {
    const id = String(record.student_id || record.school_or_emp_id || record.studentId || '').trim().toUpperCase();
    const email = String(record.institutional_email || record.email || '').trim().toLowerCase();
    const userId = String(record.student_user_id || record.user_id || '');
    return (id && ids.has(id)) || (email && emails.has(email)) || (userId && userIds.has(userId));
  });
}

export async function saveSignatoryStudentRecord({
  signatory_role,
  student_id,
  student_name,
  institutional_email,
  checked_keys,
  checklist_json,
  updated_by,
}) {
  const role = String(signatory_role || '').trim().toUpperCase().replace(/[\s/-]+/g, '_')
    .replace(/^GUIDANCE_COUNSELOR$/, 'GUIDANCE')
    .replace(/^CASHIER_FINANCE$/, 'CASHIER');
  return postJson(`${CLEARANCE_API_BASE}/${encodeURIComponent(role)}/records`, {
    student_id,
    student_name,
    institutional_email,
    checked_keys,
    checklist_json,
    updated_by,
  }, 'Saving signatory student record');
}

export async function saveSignatoryChecklist({
  signatory_role,
  request_id,
  student_id,
  student_name,
  institutional_email,
  document_type,
  checked_keys,
  checklist_json,
  checked_by,
  evaluate_ai = true,
  agent_context = {},
}) {
  const role = String(signatory_role || "").trim().toUpperCase().replace(/[\s/-]+/g, "_")
    .replace(/^GUIDANCE_COUNSELOR$/, "GUIDANCE")
    .replace(/^CASHIER_FINANCE$/, "CASHIER");
  const payload = {
    request_id,
    student_id,
    student_name,
    institutional_email,
    document_type,
    checked_keys,
    checklist_json,
    checked_by,
    evaluate_ai,
    agent_context,
  };
  try {
    return await apiRequest(`/clearance/${encodeURIComponent(role)}/checklist`, { method: 'POST', body: payload });
  } catch (error) {
    throw new Error(error?.message || 'Saving checklist failed.');
  }
}

export async function evaluateGuidanceStep(requestRecord) {
  try {
    const response = await fetch(`${API_BASE}/evaluate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(requestRecord),
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const result = await response.json();
    writeCache(requestRecord.request_id, result);
    return { ...result, from_cache: false };
  } catch (err) {
    const cached = readCache()[requestRecord.request_id];
    if (cached) {
      return { ...cached, from_cache: true, offline_error: err.message };
    }
    throw err;
  }
}

export async function submitGuidanceHumanReview({
  request_id,
  student_id,
  decision,
  reviewed_by,
  notes,
}) {
  const response = await fetch(`${API_BASE}/human-review`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      request_id,
      student_id,
      decision,
      reviewed_by,
      notes,
    }),
  });

  if (!response.ok) {
    throw new Error(`Failed to submit review (HTTP ${response.status})`);
  }

  const result = await response.json();
  writeCache(request_id, {
    evaluation: result.storage.data,
    routing: {
      guidance_status: decision === "APPROVED" ? "CLEARED" : "ON_HOLD_REJECTED",
      next_step:
        decision === "APPROVED"
          ? "ADVANCE_TO_NEXT_SIGNATORY"
          : "BLOCKED_STUDENT_RESOLUTION",
      requires_human_action: false,
    },
    storage: result.storage,
  });

  return result;
}
