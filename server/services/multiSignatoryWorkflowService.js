const { evaluateSignatoryClearance, SUPPORTED_ROLES } = require("../agents/signatoryClearanceAgents");
const { runGuidanceStep, mapDecisionToWorkflow } = require("./guidanceWorkflowService");
const {
  saveClearanceDecision,
  getSignatoryStudentRecord,
  listActiveHeldSignatoryRequests,
  listActiveSignatoryRequests,
  getLatestSignatoryDecision,
  isRequestCancelled,
} = require("./clearanceDecisionRepo");

const FULL_CLEARANCE_CHAIN = Object.freeze([
  "GUIDANCE", "LIBRARIAN", "OSAS", "RESEARCH", "PROGRAM_HEAD", "CASHIER", "REGISTRAR",
]);
const DIPLOMA_CLEARANCE_CHAIN = Object.freeze(["CASHIER", "REGISTRAR"]);

function getRequiredSignatories(documentType) {
  const type = String(documentType || "").trim().toUpperCase();
  return (type === "TOR" || type === "FORM_137"
    ? FULL_CLEARANCE_CHAIN
    : DIPLOMA_CLEARANCE_CHAIN).slice();
}

function normalizeRole(signatoryRole) {
  const role = String(signatoryRole || "").trim().toUpperCase().replaceAll(/[\s/]+/g, "_");
  if (role === "GUIDANCE_COUNSELOR") return "GUIDANCE";
  if (role === "CASHIER_FINANCE") return "CASHIER";
  return role;
}

async function runSingleSignatoryStep(signatoryRole, requestRecord) {
  const role = normalizeRole(signatoryRole);
  const requestStates = [requestRecord.status, requestRecord.workflow_stage].map((value) => String(value || '').trim().toUpperCase().replaceAll(' ', '_'));
  if (requestStates.some((value) => ['CANCELLED', 'CANCELED'].includes(value))
      || await isRequestCancelled(requestRecord.request_id)) return { cancelled: true };
  const studentRecord = await getSignatoryStudentRecord({ role, student_id: requestRecord.student_id })
    || requestRecord.signatory_student_records?.[role]
    || null;
  const checklist = studentRecord ? { has_saved_checks: true, items: studentRecord.checklist_json } : null;
  const evaluationRecord = {
    ...requestRecord,
    student_record: studentRecord,
    ...(checklist ? { checklist } : {}),
  };
  const stillActive = async () => !requestStates.some((value) => ['CANCELLED', 'CANCELED'].includes(value))
    && !(await isRequestCancelled(requestRecord.request_id));
  if (role === "GUIDANCE") return runGuidanceStep(evaluationRecord, { shouldPersist: stillActive });
  if (role === "PROGRAM_HEAD") {
    const items = studentRecord?.checklist_json || studentRecord?.items || [];
    const missing = items.filter((item) => item.is_required !== false && item.checked !== true);
    const evaluation = {
      request_id: requestRecord.request_id, student_id: requestRecord.student_id,
      signatory_role: role, decision: !studentRecord ? "NEEDS_REVIEW" : missing.length ? "NEEDS_REVIEW" : "APPROVED",
      actor_type: "ai_agent", agent_id: "program-head-clearance-agent-v1", reviewed_by: null,
      confidence: studentRecord ? (missing.length ? 0.85 : 0.98) : 0.85,
      reasons: !studentRecord ? ["Student ID not Found"] : missing.length
        ? missing.map((item) => `Missing requirement: ${item.label || item.requirement_key}`)
        : ["All required signatory requirements are met."], evaluated_at: new Date().toISOString(),
    };
    if (!(await stillActive())) return { cancelled: true };
    const storage = await saveClearanceDecision(evaluation);
    return { evaluation, routing: mapDecisionToWorkflow(evaluation), storage };
  }
  if (!SUPPORTED_ROLES.includes(role)) throw new TypeError(`Unsupported signatory role: ${signatoryRole}`);
  const evaluation = await evaluateSignatoryClearance(role, evaluationRecord);
  if (!(await stillActive())) return { cancelled: true };
  const storage = await saveClearanceDecision(evaluation);
  return { evaluation, routing: mapDecisionToWorkflow(evaluation), storage };
}

async function runFullClearancePipeline(requestRecord) {
  if (!requestRecord || typeof requestRecord !== "object") throw new TypeError("A request record is required.");
  const documentType = requestRecord.document_type || "DIPLOMA";
  const requiredSignatories = getRequiredSignatories(documentType);
  const steps = [];
  let allUpstreamApproved = true;

  const cancelled = async () => {
    const values = [requestRecord.status, requestRecord.workflow_stage].map((value) => String(value || '').trim().toUpperCase().replaceAll(' ', '_'));
    return values.some((value) => ['CANCELLED', 'CANCELED'].includes(value)) || await isRequestCancelled(requestRecord.request_id);
  };

  if (await cancelled()) return { request_id: requestRecord.request_id, document_type: documentType, cancelled: true, steps: [] };

  for (const signatoryRole of requiredSignatories) {
    if (await cancelled()) return { request_id: requestRecord.request_id, document_type: documentType, cancelled: true, steps };
    const stepRecord = signatoryRole === "REGISTRAR"
      ? { ...requestRecord, upstream_clearances_approved: allUpstreamApproved }
      : requestRecord;
    const result = await runSingleSignatoryStep(signatoryRole, stepRecord);
    if (result.cancelled) return { request_id: requestRecord.request_id, document_type: documentType, cancelled: true, steps };
    steps.push({ signatory_role: signatoryRole, ...result });
    if (result.evaluation.decision !== "APPROVED" && signatoryRole !== "REGISTRAR") allUpstreamApproved = false;
  }

  if (await cancelled()) return { request_id: requestRecord.request_id, document_type: documentType, cancelled: true, steps };

  const firstBlockedStep = steps.find((step) => step.evaluation.decision !== "APPROVED");
  const routingStep = firstBlockedStep || steps.at(-1);
  const officeStatus = getManilaOfficeStatus(new Date(), Boolean(requestRecord.queued_for_next_day), requestRecord.next_working_day);
  const allCleared = requiredSignatories.every((role) => steps.some((step) => step.signatory_role === role && step.evaluation.decision === 'APPROVED'));
  return {
    request_id: requestRecord.request_id,
    student_id: requestRecord.student_id,
    document_type: documentType,
    required_signatories: requiredSignatories,
    steps,
    all_upstream_clearances_approved: allUpstreamApproved,
    routing: routingStep?.routing || null,
    next_signatory: firstBlockedStep?.signatory_role || null,
    clearance_complete: allCleared,
    clearance_stage: allCleared ? "Clearance Cleared" : "Clearance on Hold",
    office_hours_notice: officeStatus.closed
      ? `AI Clearance verification runs 24/7 and reflects live requirement records immediately. Signatory offices and Registrar counters operate Monday–Friday, 8:00 AM–5:00 PM (closed on weekends). Manual office review for HOLD items, physical processing, and counter release are queued for the next working day window: ${officeStatus.nextWorkingDay}.`
      : "AI Clearance verification runs 24/7 and reflects live requirement records immediately. Signatory offices and Registrar counters operate Monday–Friday, 8:00 AM–5:00 PM (closed on weekends).",
    evaluation_note: officeStatus.closed
      ? `AI verification completed immediately. Manual office review, physical processing, and counter release are queued for ${officeStatus.nextWorkingDay}.`
      : "AI verification completed immediately; office review and counter processing are available during regular office hours.",
  };
}

function getManilaOfficeStatus(now = new Date(), queuedForNextDay = false, suppliedNextWorkingDay = null) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
    .formatToParts(now).reduce((result, part) => (result[part.type] = part.value, result), {});
  const closed = queuedForNextDay || ['Sat', 'Sun'].includes(parts.weekday) || Number(parts.hour) < 8 || Number(parts.hour) >= 17;
  const date = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)));
  if (Number(parts.hour) >= 17 || ['Sat', 'Sun'].includes(parts.weekday) || (queuedForNextDay && Number(parts.hour) >= 8)) do {
    date.setUTCDate(date.getUTCDate() + 1);
  } while ([0, 6].includes(date.getUTCDay()));
  return { closed, nextWorkingDay: suppliedNextWorkingDay || date.toISOString().slice(0, 10) };
}

async function reevaluateActiveHeldRequests(signatoryRole, studentId) {
  const role = normalizeRole(signatoryRole);
  const requests = await listActiveHeldSignatoryRequests(role, studentId);
  const results = [];
  for (const request of requests) {
    const result = await runSingleSignatoryStep(role, request);
    if (result.cancelled) continue;
    const required = getRequiredSignatories(request.document_type);
    const decisions = await Promise.all(required.map(async (requiredRole) => requiredRole === role
      ? result.evaluation
      : getLatestSignatoryDecision(request.request_id, request.student_id, requiredRole)));
    results.push({
      request_id: request.request_id,
      document_type: request.document_type,
      evaluation: result.evaluation,
      overall_clearance_complete: decisions.every((decision) => decision?.decision === 'APPROVED'),
    });
  }
  return results;
}

async function reevaluateAllActiveRequestsForStudent(studentId, { studentNotFound = false } = {}) {
  const results = [];
  for (const role of FULL_CLEARANCE_CHAIN) {
    const requests = await listActiveSignatoryRequests(role, studentId);
    for (const request of requests) {
      if (await isRequestCancelled(request.request_id)) continue;
      if (studentNotFound) {
        const evaluation = {
          request_id: request.request_id,
          student_id: studentId,
          signatory_role: role,
          decision: 'NEEDS_REVIEW',
          actor_type: 'ai_agent',
          agent_id: `${role.toLowerCase()}-clearance-agent-v1`,
          confidence: 1,
          reasons: ['Student ID not Found'],
          evaluated_at: new Date().toISOString(),
        };
        const storage = await saveClearanceDecision(evaluation);
        results.push({ request_id: request.request_id, signatory_role: role, evaluation, storage });
        continue;
      }
      const result = await runSingleSignatoryStep(role, request);
      if (result.cancelled) continue;
      results.push({ request_id: request.request_id, signatory_role: role, evaluation: result.evaluation });
    }
  }
  return results;
}

module.exports = { getRequiredSignatories, runSingleSignatoryStep, runFullClearancePipeline, reevaluateActiveHeldRequests, reevaluateAllActiveRequestsForStudent };
