// server/services/guidanceWorkflowService.js
const { evaluateGuidanceClearance } = require("../agents/guidanceClearanceAgent");
const { applyChecklistEvidence } = require("../agents/signatoryClearanceAgents");
const { saveClearanceDecision, getSignatoryStudentRecord } = require("./clearanceDecisionRepo");

function mapDecisionToWorkflow(decisionResult) {
  switch (decisionResult.decision) {
    case "APPROVED":
      return {
        guidance_status: "CLEARED",
        next_step: "ADVANCE_TO_NEXT_SIGNATORY",
        requires_human_action: false,
      };
    case "NEEDS_REVIEW":
      return {
        guidance_status: "ESCALATED_FOR_REVIEW",
        next_step: "GUIDANCE_REVIEW_QUEUE",
        requires_human_action: true,
      };
    case "REJECTED":
      return {
        guidance_status: "ON_HOLD_REJECTED",
        next_step: "BLOCKED_STUDENT_RESOLUTION",
        requires_human_action: true,
      };
    default:
      return {
        guidance_status: "PENDING",
        next_step: "GUIDANCE_REVIEW_QUEUE",
        requires_human_action: true,
      };
  }
}

async function runGuidanceStep(requestRecord) {
  const studentRecord = requestRecord.student_record
    || await getSignatoryStudentRecord({ role: 'GUIDANCE', student_id: requestRecord.student_id });
  const evaluation = applyChecklistEvidence(
    await evaluateGuidanceClearance(requestRecord),
    requestRecord.checklist,
    studentRecord,
    'GUIDANCE',
    requestRecord.student_id,
  );
  const storage = await saveClearanceDecision(evaluation);
  const routing = mapDecisionToWorkflow(evaluation);

  return {
    evaluation,
    routing,
    storage,
  };
}

module.exports = { runGuidanceStep, mapDecisionToWorkflow };
