/**
 * Evaluates a student's Guidance clearance eligibility for the test case.
 * Returns a structured, auditable decision object.
 */
async function evaluateGuidanceClearance(record, options = {}) {
  const {
    student_id,
    request_id,
    document_type = "GENERAL_CLEARANCE",
    has_open_guidance_hold = false,
    pending_counseling_sessions = 0,
    disciplinary_status = "CLEAR",
    notes_summary = "",
  } = record;

  const reasons = [];
  let decision = "APPROVED";
  let confidence = 0.98;

  if (disciplinary_status === "SANCTIONED") {
    decision = "REJECTED";
    confidence = 0.99;
    reasons.push("Active guidance/disciplinary sanction on record.");
  } else if (disciplinary_status === "PENDING_REVIEW") {
    decision = "NEEDS_REVIEW";
    confidence = 0.85;
    reasons.push("Disciplinary/guidance case is currently pending review.");
  }

  if (has_open_guidance_hold) {
    if (decision !== "REJECTED") decision = "NEEDS_REVIEW";
    confidence = Math.min(confidence, 0.8);
    reasons.push("Open guidance hold requires counselor verification.");
  }

  if (pending_counseling_sessions > 0) {
    if (decision !== "REJECTED") decision = "NEEDS_REVIEW";
    confidence = Math.min(confidence, 0.78);
    reasons.push(
      `Student has ${pending_counseling_sessions} pending counseling session(s).`
    );
  }

  if (typeof options.aiPolicyCheck === "function" && notes_summary.trim()) {
    const aiResult = await options.aiPolicyCheck({
      student_id,
      document_type,
      current_decision: decision,
      notes_summary,
    });

    if (aiResult?.flag_for_review) {
      if (decision === "APPROVED") decision = "NEEDS_REVIEW";
      confidence = Math.min(confidence, aiResult.confidence ?? 0.7);
      reasons.push(
        aiResult.reason || "Flagged by AI guidance policy review for human check."
      );
    }
  }

  if (decision === "APPROVED" && reasons.length === 0) {
    reasons.push("No guidance holds, pending sessions, or adverse flags found.");
  }

  return {
    request_id,
    student_id,
    signatory_role: "GUIDANCE",
    decision,
    actor_type: "ai_agent",
    agent_id: "guidance-clearance-agent-v1-test",
    confidence,
    reasons,
    evaluated_at: new Date().toISOString(),
  };
}

module.exports = { evaluateGuidanceClearance };