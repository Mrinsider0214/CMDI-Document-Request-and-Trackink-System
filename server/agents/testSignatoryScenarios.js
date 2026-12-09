// server/agents/testSignatoryScenarios.js
require("dotenv").config();
const {
  runSingleSignatoryStep,
  runFullClearancePipeline,
} = require("../services/multiSignatoryWorkflowService");
const { saveClearanceDecision } = require("../services/clearanceDecisionRepo");

const SCENARIOS = [
  {
    name: "1. Guidance Hold & Counseling Escalation (TOR)",
    mode: "pipeline",
    payload: {
      request_id: "TEST-GUID-130217",
      student_id: "STU-2026-101",
      document_type: "TOR",
      has_open_guidance_hold: true,
      pending_counseling_sessions: 2,
      disciplinary_status: "CLEAR",
    },
    expectedSignatory: "GUIDANCE",
    expectedDecision: "NEEDS_REVIEW",
  },
  {
    name: "2. Cashier Balance Reject vs. Promissory Note Needs Review",
    mode: "single",
    role: "CASHIER",
    payload: {
      request_id: "TEST-CASH-002",
      student_id: "STU-2026-102",
      document_type: "TOR",
      unpaid_balance: 0,
      has_financial_hold: false,
      has_pending_promissory_note: true,
    },
    expectedDecision: "NEEDS_REVIEW",
  },
  {
    name: "3. Program Head INC Grades Escalation",
    mode: "single",
    role: "PROGRAM_HEAD",
    payload: {
      request_id: "TEST-PROG-003",
      student_id: "STU-2026-103",
      document_type: "TOR",
      has_academic_hold: false,
      incomplete_grades_count: 1,
    },
    expectedDecision: "NEEDS_REVIEW",
  },
  {
    name: "4. Librarian Overdue Books & Fines Reject",
    mode: "single",
    role: "LIBRARIAN",
    payload: {
      request_id: "TEST-LIB-004",
      student_id: "STU-2026-104",
      document_type: "TOR",
      overdue_books_count: 2,
      library_fines: 150,
    },
    expectedDecision: "REJECTED",
  },
  {
    name: "5. OSAS Unreturned Property Reject",
    mode: "single",
    role: "OSAS",
    payload: {
      request_id: "TEST-OSAS-005",
      student_id: "STU-2026-105",
      document_type: "TOR",
      unreturned_school_property: true,
      has_osas_hold: false,
    },
    expectedDecision: "REJECTED",
  },
  {
    name: "6. Research Pending Plagiarism Check on TOR",
    mode: "single",
    role: "RESEARCH",
    payload: {
      request_id: "TEST-RES-006",
      student_id: "STU-2026-106",
      document_type: "TOR",
      missing_final_manuscript: false,
      pending_plagiarism_check: true,
    },
    expectedDecision: "NEEDS_REVIEW",
  },
  {
    name: "7. Diploma Tiered Routing Skips Non-Required Signatories",
    mode: "pipeline",
    payload: {
      request_id: "TEST-DIP-007",
      student_id: "STU-2026-107",
      document_type: "DIPLOMA",
      unpaid_balance: 0,
      has_financial_hold: false,
      missing_admission_credentials: false,
    },
    expectedChain: ["CASHIER", "REGISTRAR"],
    expectedOverallCleared: true,
  },
];

async function runTests() {
  let passed = 0;

  for (const sc of SCENARIOS) {
    if (sc.mode === "single") {
      const res = await runSingleSignatoryStep(sc.role, sc.payload);
      const ok =
        res.evaluation.decision === sc.expectedDecision &&
        res.evaluation.actor_type === "ai_agent" &&
        res.storage.persisted === true;
      console.log(
        `${ok ? "PASS" : "FAIL"} | ${sc.name} -> got=${res.evaluation.decision} (expected=${sc.expectedDecision})`
      );
      if (ok) passed++;
    } else {
      const res = await runFullClearancePipeline(sc.payload);
      const actualChain = res.steps.map((s) => s.evaluation.signatory_role);
      const allApproved = res.steps.every(
        (s) => s.evaluation.decision === "APPROVED"
      );

      if (sc.expectedChain) {
        const ok =
          JSON.stringify(actualChain) === JSON.stringify(sc.expectedChain) &&
          allApproved === sc.expectedOverallCleared;
        console.log(
          `${ok ? "PASS" : "FAIL"} | ${sc.name} -> chain=${actualChain.join(" -> ")}, allApproved=${allApproved}`
        );
        if (ok) passed++;
      } else {
        const targetStep = res.steps.find(
          (s) => s.evaluation.signatory_role === sc.expectedSignatory
        );
        const regStep = res.steps.find(
          (s) => s.evaluation.signatory_role === "REGISTRAR"
        );
        const downstreamBlocked =
          !regStep || regStep.evaluation.decision === "REJECTED";
        const ok =
          targetStep?.evaluation.decision === sc.expectedDecision &&
          downstreamBlocked;
        console.log(
          `${ok ? "PASS" : "FAIL"} | ${sc.name} -> ${sc.expectedSignatory}=${targetStep?.evaluation.decision}, downstreamBlocked=${downstreamBlocked}`
        );
        if (ok) passed++;
      }
    }
  }

  // Test human override persistence
  const humanRes = await saveClearanceDecision({
    request_id: "TEST-GUID-130217",
    student_id: "STU-2026-101",
    signatory_role: "GUIDANCE",
    decision: "APPROVED",
    actor_type: "human",
    agent_id: null,
    reviewed_by: "Guidance Counselor Test",
    confidence: 1.0,
    reasons: ["Counseling session completed and hold lifted during test."],
    evaluated_at: new Date().toISOString(),
  });
  console.log(
    `${humanRes.persisted ? "PASS" : "FAIL"} | 8. Human Override Audit Log -> persisted=${humanRes.persisted}`
  );
  if (humanRes.persisted) passed++;

  console.log(`\nSummary: ${passed}/${SCENARIOS.length + 1} scenarios passed.`);
}

runTests().catch((err) => {
  console.error("Test suite error:", err);
  process.exit(1);
});
