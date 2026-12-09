// server/agents/testGuidanceAgent.js
const { evaluateGuidanceClearance } = require("./guidanceClearanceAgent");
const { saveClearanceDecision } = require("../services/clearanceDecisionRepo");

const testCases = [
  {
    name: "Clean student",
    record: {
      request_id: "REQ-001",
      student_id: "STU-2026-001",
      document_type: "TOR",
      has_open_guidance_hold: false,
      pending_counseling_sessions: 0,
      disciplinary_status: "CLEAR",
    },
  },
  {
    name: "Pending counseling session -> Escalate to Guidance",
    record: {
      request_id: "REQ-002",
      student_id: "STU-2026-002",
      document_type: "GOOD_MORAL",
      has_open_guidance_hold: false,
      pending_counseling_sessions: 1,
      disciplinary_status: "CLEAR",
    },
  },
  {
    name: "Active sanction -> Reject / Hold",
    record: {
      request_id: "REQ-003",
      student_id: "STU-2026-003",
      document_type: "TRANSFER_CREDENTIAL",
      has_open_guidance_hold: true,
      pending_counseling_sessions: 0,
      disciplinary_status: "SANCTIONED",
    },
  },
];

(async () => {
  for (const tc of testCases) {
    const decision = await evaluateGuidanceClearance(tc.record);
    const saved = await saveClearanceDecision(decision);
    console.log(`=== ${tc.name} ===`);
    console.log("Storage result:", saved);
  }
})();