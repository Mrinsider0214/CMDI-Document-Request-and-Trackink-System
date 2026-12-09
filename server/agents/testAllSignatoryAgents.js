const { runFullClearancePipeline } = require("../services/multiSignatoryWorkflowService");

const requestRecord = {
  request_id: "REQ-TOR-001",
  student_id: "STU-2026-001",
  document_type: "TOR",
  has_open_guidance_hold: false,
  pending_counseling_sessions: 0,
  disciplinary_status: "CLEAR",
  has_financial_hold: false,
  unpaid_balance: 0,
  has_pending_promissory_note: false,
  unverified_scholarship: false,
  has_academic_hold: false,
  academic_status: "GOOD_STANDING",
  incomplete_grades_count: 0,
  curriculum_audit_needed: false,
  overdue_books_count: 0,
  library_fines: 0,
  pending_book_inspection: false,
  has_osas_hold: false,
  unreturned_school_property: false,
  pending_community_service_hours: 0,
  exit_survey_incomplete: false,
  research_exempt: false,
  missing_final_manuscript: false,
  pending_plagiarism_check: false,
  pending_adviser_signoff: false,
  missing_admission_credentials: false,
  record_discrepancy_flag: false,
};

(async () => {
  const result = await runFullClearancePipeline(requestRecord);
  for (const step of result.steps) {
    console.log(`${step.signatory_role}: ${step.evaluation.decision}; persisted=${step.storage.persisted}`);
  }
})().catch((error) => {
  console.error("Clearance pipeline test failed:", error);
  process.exitCode = 1;
});
