// server/routes/clearanceRoutes.js
const express = require("express");
const router = express.Router();
const authenticateJWT = require("../../src/middleware/authenticateJWT");
const requirePortal = require("../../src/middleware/requirePortal");
const { runGuidanceStep } = require("../services/guidanceWorkflowService");
const {
  saveClearanceDecision,
  listGuidanceReviewQueue,
  getSignatoryChecklist,
  saveSignatoryChecklist,
  getSignatoryStudentRecord,
  listSignatoryStudentRecords,
  saveSignatoryStudentRecord,
  listActiveHeldSignatoryRequests,
} = require("../services/clearanceDecisionRepo");
const { runSingleSignatoryStep, runFullClearancePipeline, reevaluateActiveHeldRequests } = require("../services/multiSignatoryWorkflowService");
const { SUPPORTED_ROLES } = require("../agents/signatoryClearanceAgents");

function normalizeSignatoryRole(value) {
  const role = String(value || "").trim().toUpperCase().replaceAll(/[\s/-]+/g, "_");
  if (role === "GUIDANCE_COUNSELOR") return "GUIDANCE";
  if (role === "CASHIER_FINANCE") return "CASHIER";
  return role;
}

function validRequestRecord(record) {
  return Boolean(record && typeof record === "object" && record.request_id && record.student_id);
}

function supportedChecklistRole(role) {
  return role === "GUIDANCE" || SUPPORTED_ROLES.includes(role);
}

function normalizeDocumentType(value) {
  return String(value || "DIPLOMA").trim().toUpperCase().replaceAll("-", "_");
}

router.get("/guidance/review-queue", async (req, res) => {
  try {
    return res.json({ items: await listGuidanceReviewQueue() });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.post("/evaluate-all", async (req, res) => {
  try {
    if (!validRequestRecord(req.body)) {
      return res.status(400).json({ error: "request_id and student_id are required." });
    }
    return res.status(200).json(await runFullClearancePipeline(req.body));
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.get("/:role/records", async (req, res) => {
  try {
    const role = normalizeSignatoryRole(req.params.role);
    if (!supportedChecklistRole(role)) return res.status(400).json({ error: "Unsupported signatory role." });
    return res.status(200).json({ ok: true, role, records: await listSignatoryStudentRecords(role) });
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message });
  }
});

router.get("/:role/queue", async (req, res) => {
  try {
    const role = normalizeSignatoryRole(req.params.role);
    if (!supportedChecklistRole(role)) return res.status(400).json({ error: "Unsupported signatory role." });
    const requests = await listActiveHeldSignatoryRequests(role, req.query.student_id || "");
    return res.status(200).json({ ok: true, role, items: requests.map((item) => ({
      ...item, status: "HOLD", remarks: (item.reasons || []).join(" "),
      deficiencyRemarks: (item.reasons || []).join(" "), updatedAt: item.evaluated_at,
    })) });
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message });
  }
});

router.post("/:role/records", async (req, res) => {
  try {
    const role = normalizeSignatoryRole(req.params.role);
    if (!supportedChecklistRole(role)) return res.status(400).json({ error: "Unsupported signatory role." });
    const { student_id, student_name, institutional_email, checked_keys, checklist_json, updated_by } = req.body;
    if (!student_id || (!Array.isArray(checked_keys) && !Array.isArray(checklist_json))) {
      return res.status(400).json({ error: "student_id and checked_keys or checklist_json are required." });
    }
    const record = await saveSignatoryStudentRecord({
      role, student_id, student_name, institutional_email, checked_keys, checklist_json, updated_by,
    });
    const reevaluations = await reevaluateActiveHeldRequests(role, student_id);
    const status = record.checklist_json.every((item) => !item.is_required || item.checked) ? "CLEARED" : "HOLD";
    return res.status(200).json({ ok: true, role, record: { ...record, status }, reevaluations });
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message });
  }
});

router.get("/:role/checklist", authenticateJWT, requirePortal("staff"), async (req, res) => {
  try {
    const role = normalizeSignatoryRole(req.params.role);
    const { request_id, student_id } = req.query;
    const document_type = normalizeDocumentType(req.query.document_type);
    if (!supportedChecklistRole(role)) return res.status(400).json({ error: "Unsupported signatory role." });
    if (!student_id) return res.status(400).json({ error: "student_id is required." });
    const checklist = await getSignatoryChecklist({ role, request_id: request_id || `student:${student_id}`, student_id, document_type });
    const student_record = await getSignatoryStudentRecord({ role, student_id });
    return res.status(200).json({
      ok: true,
      role,
      request_id: request_id ? String(request_id) : null,
      student_id: String(student_id),
      document_type,
      items: checklist.items,
      student_requests: checklist.students,
      student_record,
      checklist,
    });
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message });
  }
});

router.post("/:role/checklist", authenticateJWT, requirePortal("staff"), async (req, res) => {
  try {
    const role = normalizeSignatoryRole(req.params.role);
    const { request_id, student_id, student_name, institutional_email, checked_keys, checklist_json, checked_by, evaluate_ai, agent_context } = req.body;
    const document_type = normalizeDocumentType(req.body.document_type);
    if (!supportedChecklistRole(role)) return res.status(400).json({ error: "Unsupported signatory role." });
    if (!student_id || !Array.isArray(checked_keys)) {
      return res.status(400).json({ error: "student_id and checked_keys are required." });
    }
    const student_record = request_id
      ? (await saveSignatoryChecklist({ role, request_id, student_id, document_type, checked_keys, checklist_json, checked_by, student_name, institutional_email })).student_record
      : await saveSignatoryStudentRecord({ role, student_id, student_name, institutional_email, checked_keys, checklist_json, updated_by: checked_by });
    const checklist = await getSignatoryChecklist({ role, request_id: request_id || `student:${student_id}`, student_id, document_type });
    checklist.storage = student_record?.storage || { persisted: false, source: 'memory_fallback' };
    const reevaluations = await reevaluateActiveHeldRequests(role, student_id);
    const clearance = evaluate_ai === true && request_id
      ? await runSingleSignatoryStep(role, {
        ...(agent_context && typeof agent_context === "object" ? agent_context : {}),
        request_id, student_id, document_type, checklist,
      })
      : null;
    return res.status(200).json({
      ok: true,
      role,
      student_id: String(student_id),
      checked_keys: checklist.items.filter((item) => item.checked).map((item) => item.requirement_key),
      student_record,
      storage: student_record?.storage || { persisted: false, source: 'memory_fallback' },
      evaluation: clearance?.evaluation || null,
      checklist,
      clearance,
      reevaluations,
    });
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message });
  }
});

router.post("/:role/evaluate", async (req, res) => {
  try {
    const role = normalizeSignatoryRole(req.params.role);
    if (role !== "GUIDANCE" && !SUPPORTED_ROLES.includes(role)) {
      return res.status(400).json({ error: "Unsupported signatory role." });
    }
    if (!validRequestRecord(req.body)) {
      return res.status(400).json({ error: "request_id and student_id are required." });
    }
    return res.status(200).json(await runSingleSignatoryStep(role, req.body));
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// POST /api/clearance/guidance/evaluate
router.post("/guidance/evaluate", async (req, res) => {
  try {
    const record = req.body;
    if (!record?.request_id || !record?.student_id) {
      return res.status(400).json({
        error: "request_id and student_id are required.",
      });
    }

    const result = await runGuidanceStep(record);
    return res.status(200).json(result);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// POST /api/clearance/guidance/human-review
router.post("/guidance/human-review", async (req, res) => {
  try {
    const { request_id, student_id, decision, reviewed_by, notes } = req.body;
    if (!request_id || !student_id || !["APPROVED", "REJECTED"].includes(decision)) {
      return res.status(400).json({
        error: "request_id, student_id, and valid decision (APPROVED/REJECTED) are required.",
      });
    }

    const storage = await saveClearanceDecision({
      request_id,
      student_id,
      signatory_role: "GUIDANCE",
      decision,
      actor_type: "human",
      agent_id: null,
      reviewed_by: reviewed_by || "Guidance Counselor",
      confidence: 1.0,
      reasons: notes ? [notes] : [`Manual ${decision} by Guidance staff.`],
      evaluated_at: new Date().toISOString(),
    });

    return res.status(200).json({ storage });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.post("/:role/human-review", async (req, res) => {
  try {
    const signatoryRole = normalizeSignatoryRole(req.params.role);
    if (signatoryRole !== "GUIDANCE" && !SUPPORTED_ROLES.includes(signatoryRole)) {
      return res.status(400).json({ error: "Unsupported signatory role." });
    }
    const { request_id, student_id, decision, reviewed_by, notes, reasons } = req.body;
    if (!request_id || !student_id || !["APPROVED", "REJECTED"].includes(decision)) {
      return res.status(400).json({
        error: "request_id, student_id, and valid decision (APPROVED/REJECTED) are required.",
      });
    }
    const reviewReasons = Array.isArray(reasons) ? reasons : notes ? [notes] : [`Manual ${decision} by ${signatoryRole} staff.`];
    const storage = await saveClearanceDecision({
      request_id,
      student_id,
      signatory_role: signatoryRole,
      decision,
      actor_type: "human",
      agent_id: null,
      reviewed_by: reviewed_by || `${signatoryRole} staff`,
      confidence: 1.0,
      reasons: reviewReasons,
      evaluated_at: new Date().toISOString(),
    });
    return res.status(200).json({ storage });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

module.exports = router;
