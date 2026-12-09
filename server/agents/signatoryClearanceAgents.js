const SIGNATORY_AGENTS = Object.freeze({
  CASHIER: "cashier-clearance-agent-v1",
  PROGRAM_HEAD: "program-head-clearance-agent-v1",
  LIBRARIAN: "librarian-clearance-agent-v1",
  OSAS: "osas-clearance-agent-v1",
  RESEARCH: "research-clearance-agent-v1",
  REGISTRAR: "registrar-clearance-agent-v1",
});

const SUPPORTED_ROLES = Object.freeze(Object.keys(SIGNATORY_AGENTS));
const RESEARCH_DOCUMENT_TYPES = new Set(["TOR", "FORM_137", "DIPLOMA"]);
const CHECKLIST_HOLD_REASONS = Object.freeze({
  CASHIER: {
    financial_hold_cleared: "Unpaid institutional fee",
    balance_paid: "Unsettled finance balance",
  },
});

function checklistHoldReason(role, item) {
  if (typeof item.hold_reason === "string" && item.hold_reason.trim()) return item.hold_reason.trim();
  return CHECKLIST_HOLD_REASONS[role]?.[item.requirement_key]
    || `Required checklist item is not verified: ${item.label}.`;
}

function evaluatePolicy(role, record) {
  switch (role) {
    case "CASHIER":
      if (record.has_financial_hold || Number(record.unpaid_balance) > 0) {
        return ["REJECTED", [
          ...(record.has_financial_hold ? ["An active financial hold is recorded."] : []),
          ...(Number(record.unpaid_balance) > 0 ? ["An unpaid balance remains."] : []),
        ]];
      }
      if (record.has_pending_promissory_note || record.unverified_scholarship) {
        return ["NEEDS_REVIEW", [
          ...(record.has_pending_promissory_note ? ["A promissory note is pending review."] : []),
          ...(record.unverified_scholarship ? ["Scholarship status requires verification."] : []),
        ]];
      }
      return ["APPROVED", ["No financial holds, unpaid balance, or pending financial review found."]];
    case "PROGRAM_HEAD":
      if (record.has_academic_hold || record.academic_status === "PROBATION_HOLD") {
        return ["REJECTED", [
          ...(record.has_academic_hold ? ["An active academic hold is recorded."] : []),
          ...(record.academic_status === "PROBATION_HOLD" ? ["Academic status is PROBATION_HOLD."] : []),
        ]];
      }
      if (Number(record.incomplete_grades_count) > 0 || record.curriculum_audit_needed) {
        return ["NEEDS_REVIEW", [
          ...(Number(record.incomplete_grades_count) > 0 ? [`${Number(record.incomplete_grades_count)} incomplete grade(s) require review.`] : []),
          ...(record.curriculum_audit_needed ? ["A curriculum audit is needed."] : []),
        ]];
      }
      return ["APPROVED", ["No academic holds or pending program review found."]];
    case "LIBRARIAN":
      if (Number(record.overdue_books_count) > 0 || Number(record.library_fines) > 0) {
        return ["REJECTED", [
          ...(Number(record.overdue_books_count) > 0 ? [`${Number(record.overdue_books_count)} overdue book(s) remain.`] : []),
          ...(Number(record.library_fines) > 0 ? ["Outstanding library fines remain."] : []),
        ]];
      }
      if (record.pending_book_inspection) return ["NEEDS_REVIEW", ["A book inspection is pending."]];
      return ["APPROVED", ["No overdue books, fines, or pending inspections found."]];
    case "OSAS":
      if (record.has_osas_hold || record.unreturned_school_property) {
        return ["REJECTED", [
          ...(record.has_osas_hold ? ["An active OSAS hold is recorded."] : []),
          ...(record.unreturned_school_property ? ["School property has not been returned."] : []),
        ]];
      }
      if (Number(record.pending_community_service_hours) > 0 || record.exit_survey_incomplete) {
        return ["NEEDS_REVIEW", [
          ...(Number(record.pending_community_service_hours) > 0 ? [`${Number(record.pending_community_service_hours)} community service hour(s) are pending.`] : []),
          ...(record.exit_survey_incomplete ? ["The exit survey is incomplete."] : []),
        ]];
      }
      return ["APPROVED", ["No OSAS holds or pending requirements found."]];
    case "RESEARCH": {
      const documentType = String(record.document_type || "").trim().toUpperCase();
      if (!RESEARCH_DOCUMENT_TYPES.has(documentType) || record.research_exempt) {
        return ["APPROVED", ["Research clearance is not required for this request."]];
      }
      if (record.missing_final_manuscript) return ["REJECTED", ["The final research manuscript is missing."]];
      if (record.pending_plagiarism_check || record.pending_adviser_signoff) {
        return ["NEEDS_REVIEW", [
          ...(record.pending_plagiarism_check ? ["The plagiarism check is pending."] : []),
          ...(record.pending_adviser_signoff ? ["The adviser sign-off is pending."] : []),
        ]];
      }
      return ["APPROVED", ["Required research clearance checks are complete."]];
    }
    case "REGISTRAR":
      if (record.missing_admission_credentials || record.upstream_clearances_approved === false) {
        return ["REJECTED", [
          ...(record.missing_admission_credentials ? ["Admission credentials are missing."] : []),
          ...(record.upstream_clearances_approved === false ? ["One or more upstream clearances are not approved."] : []),
        ]];
      }
      if (record.record_discrepancy_flag) return ["NEEDS_REVIEW", ["A student record discrepancy requires registrar review."]];
      return ["APPROVED", ["Admission credentials and upstream clearances are approved."]];
    default:
      throw new TypeError(`Unsupported signatory role: ${role}`);
  }
}

async function evaluateSignatoryClearance(signatoryRole, requestRecord) {
  const role = String(signatoryRole || "").trim().toUpperCase().replaceAll(" ", "_");
  if (!SUPPORTED_ROLES.includes(role)) throw new TypeError(`Unsupported signatory role: ${signatoryRole}`);
  if (!requestRecord || typeof requestRecord !== "object") throw new TypeError("A request record is required.");

  const studentRecord = requestRecord.student_record;
  const studentIdMatches = studentRecord
    && String(studentRecord.student_id || "").trim().toUpperCase() === String(requestRecord.student_id || "").trim().toUpperCase()
    && String(studentRecord.role || role).trim().toUpperCase() === role;
  const checklistItems = studentIdMatches
    ? (studentRecord.checklist_json || studentRecord.items || requestRecord.checklist?.items || [])
    : [];
  const uncheckedRequired = checklistItems.filter((item) => item.is_required !== false && item.checked !== true);
  const decision = !studentIdMatches || uncheckedRequired.length ? "NEEDS_REVIEW" : "APPROVED";
  const reasons = !studentIdMatches
    ? ["Student ID not Found"]
    : uncheckedRequired.map((item) => "Missing requirement: " + (item.label || item.requirement_key));
  if (studentIdMatches && !uncheckedRequired.length) reasons.push("All required signatory requirements are met.");
  return {
    request_id: requestRecord.request_id,
    student_id: requestRecord.student_id,
    signatory_role: role,
    decision,
    actor_type: "ai_agent",
    agent_id: SIGNATORY_AGENTS[role],
    reviewed_by: null,
    confidence: decision === "REJECTED" ? 0.99 : decision === "NEEDS_REVIEW" ? 0.85 : 0.98,
    reasons,
    evaluated_at: new Date().toISOString(),
  };
}

function applyChecklistEvidence(evaluation, checklist, studentRecord, expectedRole, expectedStudentId) {
  const recordFound = studentRecord
    && String(studentRecord.student_id || '').trim().toUpperCase() === String(expectedStudentId || '').trim().toUpperCase()
    && String(studentRecord.role || expectedRole || '').trim().toUpperCase() === expectedRole;
  if (!recordFound) {
    return { ...evaluation, decision: 'NEEDS_REVIEW', reasons: ['Student ID not Found'], confidence: 0.85 };
  }
  const items = studentRecord.checklist_json || studentRecord.items || checklist?.items || [];
  const unchecked = items.filter((item) => item.is_required !== false && item.checked !== true);
  return {
    ...evaluation,
    decision: unchecked.length ? 'NEEDS_REVIEW' : 'APPROVED',
    reasons: unchecked.length
      ? unchecked.map((item) => 'Missing requirement: ' + (item.label || item.requirement_key))
      : ['All required signatory requirements are met.'],
    confidence: unchecked.length ? 0.85 : 0.98,
  };
}

module.exports = { evaluateSignatoryClearance, applyChecklistEvidence, SUPPORTED_ROLES };
