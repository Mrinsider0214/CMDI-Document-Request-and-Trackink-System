'use strict';

const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const db = require('../config/db');
const authenticateJWT = require('../middleware/authenticateJWT');
const requirePortal = require('../middleware/requirePortal');
const clearanceService = require('../services/clearanceService');
const { writeAuditLog } = require('../services/auditService');
const { uploadDirectory } = require('../middleware/upload');
const { STAFF_ROLES, SIGNATORIES, WORKFLOW_STAGES, RELEASE_WINDOWS } = require('../config/constants');

const router = express.Router();
const asyncRoute = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
function httpError(status, code, message) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
}
router.use(authenticateJWT, requirePortal('staff'));

router.get('/student-directory', asyncRoute(async (_req, res) => {
  const [students] = await db.execute(
    `SELECT sm.id, sm.user_id, sm.full_name, sm.student_id, sm.institutional_email, sm.program_level, sm.program
       FROM student_master_records sm
       LEFT JOIN users u ON u.id = sm.user_id
      WHERE sm.is_active = 1 AND (sm.user_id IS NULL OR u.is_active = 1)
      ORDER BY sm.full_name ASC`,
  );
  return res.json({ students });
}));

router.get('/workspace', asyncRoute(async (req, res) => {
  const role = req.user.role;
  if (!STAFF_ROLES.includes(role)) return res.status(403).json({ success: false, error: { code: 'ROLE_FORBIDDEN', message: 'Staff role is not recognized.' } });
  const data = { role, queues: {} };

  if (SIGNATORIES.includes(role)) {
    const [clearanceQueue] = await db.execute(
      `SELECT c.id AS clearance_id, r.id AS request_id, r.tracking_code, c.student_user_id,
              c.signatory_role, c.status, c.remarks, c.updated_at, r.created_at,
              d.code AS document_type, d.name AS document_name,
              u.full_name, u.school_or_emp_id, u.program_level
         FROM clearance_records c JOIN users u ON u.id = c.student_user_id
         JOIN document_requests r ON r.student_user_id = c.student_user_id
         JOIN document_catalog d ON d.id = r.document_id
        WHERE c.signatory_role = ? AND d.requires_clearance = 1
          AND r.workflow_stage NOT IN ('RELEASED','CANCELLED','CANCELED') AND u.is_active = 1
          AND EXISTS (SELECT 1 FROM student_master_records sm WHERE sm.user_id = u.id AND sm.is_active = 1)
          AND c.status IN ('PENDING','HOLD')
          AND UPPER(c.status) NOT IN ('CLEARED','APPROVED')
        ORDER BY FIELD(c.status, 'PENDING','HOLD','NEEDS_REVIEW','REJECTED','CLEARED'), r.created_at ASC`,
      [role],
    );
    data.queues.clearance = clearanceQueue;
  }

  if (role === 'Cashier / Finance') {
    const [payments] = await db.execute(
      `SELECT r.id, r.tracking_code, r.computed_total_fee, (r.payment_proof_ref IS NOT NULL) AS has_payment_proof,
              r.payment_verified, r.workflow_stage, r.created_at, u.full_name, u.school_or_emp_id,
              c.name AS document_name, c.doc_stamp_fee
         FROM document_requests r JOIN users u ON u.id = r.student_user_id
         JOIN document_catalog c ON c.id = r.document_id
        WHERE r.workflow_stage = 'PAYMENT_VERIFICATION' ORDER BY r.created_at ASC`,
    );
    data.queues.paymentVerification = payments;
  }

  if (role === 'Guidance Counselor') {
    const [goodMoral] = await db.execute(
      `SELECT r.id, r.tracking_code, r.workflow_stage, r.payment_verified, r.created_at, u.full_name,
              u.school_or_emp_id, c.name AS document_name, c.processing_days_label
         FROM document_requests r JOIN users u ON u.id = r.student_user_id
         JOIN document_catalog c ON c.id = r.document_id
        WHERE c.processor_role = 'GUIDANCE' AND r.workflow_stage IN ('SUBMITTED','CLEARANCE_CHECK','PAYMENT_VERIFICATION','PROCESSING')
        ORDER BY r.created_at ASC`,
    );
    data.queues.goodMoralProcessing = goodMoral;
  }

  if (role === 'Program Head') {
    const [endorsement] = await db.execute(
      `SELECT c.id AS clearance_id, c.student_user_id, u.full_name, u.school_or_emp_id, u.program_level, c.status AS endorsement_status,
        (SELECT finance.status FROM clearance_records finance WHERE finance.student_user_id = c.student_user_id AND finance.signatory_role = 'Cashier / Finance' LIMIT 1) AS finance_status,
        CASE WHEN NOT EXISTS (SELECT 1 FROM document_requests payment_request WHERE payment_request.student_user_id = c.student_user_id
          AND (payment_request.payment_proof_ref IS NOT NULL OR payment_request.payment_verified = 1 OR payment_request.workflow_stage = 'PAYMENT_VERIFICATION')
          AND (payment_request.payment_verified IS NULL OR payment_request.payment_verified <> 1)) THEN 'CLEARED' ELSE 'PENDING' END AS payment_verification_status,
        MAX(CASE WHEN l.signatory_role = 'Guidance Counselor' THEN l.status END) AS guidance_status,
        MAX(CASE WHEN l.signatory_role = 'Librarian' THEN l.status END) AS librarian_status,
        MAX(CASE WHEN l.signatory_role = 'OSAS' THEN l.status END) AS osas_status,
        MAX(CASE WHEN l.signatory_role = 'Research' THEN l.status END) AS research_status
       FROM clearance_records c JOIN users u ON u.id = c.student_user_id
       LEFT JOIN clearance_records l ON l.student_user_id = c.student_user_id
         AND l.signatory_role IN ('Guidance Counselor','Librarian','OSAS','Research')
       WHERE c.signatory_role = 'Program Head'
       GROUP BY c.id, c.student_user_id, u.full_name, u.school_or_emp_id, u.program_level, c.status
       ORDER BY MIN(c.updated_at) ASC`,
    );
    data.queues.academicEndorsement = endorsement.map((student) => ({ ...student,
      levelTwoComplete: ['guidance_status','librarian_status','osas_status','research_status'].every((key) => student[key] === 'CLEARED') }));
  }

  if (role === 'Registrar') {
    const [requests] = await db.execute(
      `SELECT r.id, r.tracking_code, r.quantity, r.computed_total_fee, r.payment_verified,
              r.workflow_stage, r.queued_for_next_day, r.urgent_flag, r.release_window, r.created_at,
              u.full_name, u.school_or_emp_id, u.program_level, c.code AS document_code,
              c.name AS document_name, c.processing_days_label, c.requires_clearance
         FROM document_requests r JOIN users u ON u.id = r.student_user_id
         JOIN document_catalog c ON c.id = r.document_id ORDER BY r.created_at ASC`,
    );
    const [finalSignOff] = await db.execute(
      `SELECT c.id AS clearance_id, r.id AS request_id, r.tracking_code, c.student_user_id,
              c.status, c.remarks, c.updated_at, r.created_at,
              d.code AS document_type, d.name AS document_name, u.full_name, u.school_or_emp_id,
              u.program_level, 'Registrar' AS signatory_role
         FROM clearance_records c JOIN users u ON u.id = c.student_user_id
         JOIN document_requests r ON r.student_user_id = c.student_user_id
         JOIN document_catalog d ON d.id = r.document_id
        WHERE c.signatory_role = 'Registrar' AND c.status IN ('PENDING','HOLD')
          AND UPPER(c.status) NOT IN ('CLEARED','APPROVED')
          AND d.requires_clearance = 1 AND r.workflow_stage NOT IN ('RELEASED','CANCELLED','CANCELED')
        ORDER BY r.created_at ASC`,
    );
    data.queues.processing = requests;
    data.queues.finalClearanceSignOff = finalSignOff;
    const [queueSettings] = await db.execute('SELECT cutoff_start, cutoff_end, peak_season_tor FROM system_settings WHERE id = 1');
    data.queueSettings = queueSettings[0] || { cutoff_start: '08:30:00', cutoff_end: '12:00:00', peak_season_tor: false };
  }

  if (role === 'I.T.') {
    const [bottlenecks] = await db.execute(
      `SELECT signatory_role, status, COUNT(*) AS total
         FROM clearance_records GROUP BY signatory_role, status ORDER BY FIELD(signatory_role, ?, ?, ?, ?, ?, ?, ?), status`,
      [...SIGNATORIES],
    );
    const [settings] = await db.execute('SELECT cutoff_start, cutoff_end, peak_season_tor, updated_at FROM system_settings WHERE id = 1');
    data.systemGovernance = { bottlenecks, settings: settings[0] || null };
  }
  return res.json({ success: true, data });
}));

router.patch('/clearance/:id', asyncRoute(async (req, res) => {
  if (!/^\d+$/.test(req.params.id)) return res.status(400).json({ success: false, error: { code: 'INVALID_CLEARANCE_ID', message: 'Clearance ID is invalid.' } });
  const { status, remarks } = req.body;
  if (!['CLEARED', 'HOLD'].includes(status)) return res.status(400).json({ success: false, error: { code: 'INVALID_CLEARANCE_ACTION', message: 'Action must be CLEARED or HOLD.' } });
  if (status === 'HOLD' && (typeof remarks !== 'string' || !remarks.trim() || remarks.trim().length > 1000)) return res.status(400).json({ success: false, error: { code: 'HOLD_REMARKS_REQUIRED', message: 'A hold requires deficiency remarks of no more than 1000 characters.' } });
  const updated = await clearanceService.updateClearance({ clearanceId: req.params.id, actor: req.user, status, remarks });
  return res.json({ success: true, data: { clearance: updated } });
}));

router.post('/clearance/bulk', asyncRoute(async (req, res) => {
  const ids = req.body.clearanceIds;
  if (!Array.isArray(ids) || !ids.length || ids.length > 100 || ids.some((id) => !/^\d+$/.test(String(id)))) {
    return res.status(400).json({ success: false, error: { code: 'INVALID_CLEARANCE_IDS', message: 'Provide 1 to 100 valid clearance IDs.' } });
  }
  const uniqueIds = [...new Set(ids.map(String))];
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const placeholders = uniqueIds.map(() => '?').join(',');
    const [records] = await connection.execute(
      `SELECT id, student_user_id, signatory_role, status FROM clearance_records WHERE id IN (${placeholders}) FOR UPDATE`,
      uniqueIds,
    );
    const ownRecords = records.filter((record) => record.signatory_role === req.user.role && SIGNATORIES.includes(req.user.role));
    const skippedIds = uniqueIds.filter((id) => !ownRecords.some((record) => String(record.id) === id));
    for (const record of ownRecords) {
      if (record.signatory_role === 'Registrar') await clearanceService.assertRegistrarMayClear(record.student_user_id, connection);
      await connection.execute('UPDATE clearance_records SET status = ?, remarks = NULL, acted_by_user_id = ? WHERE id = ?', ['CLEARED', req.user.id, record.id]);
      await writeAuditLog({ actor: req.user, action: 'CLEARANCE_BULK_APPROVED', targetType: 'clearance_record',
        targetId: record.id, details: { studentUserId: record.student_user_id, signatoryRole: record.signatory_role } }, connection);
    }
    await connection.commit();
    return res.json({ success: true, data: { approvedIds: ownRecords.map((record) => Number(record.id)), skippedIds } });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}));

router.patch('/requests/:id', asyncRoute(async (req, res) => {
  if (!/^\d+$/.test(req.params.id)) return res.status(400).json({ success: false, error: { code: 'INVALID_REQUEST_ID', message: 'Request ID is invalid.' } });
  const [rows] = await db.execute(
    `SELECT r.id, r.tracking_code, r.payment_verified, r.workflow_stage, r.urgent_flag, r.release_window,
            r.student_user_id, r.computed_total_fee, c.code AS document_code, c.processor_role, c.requires_clearance
       FROM document_requests r JOIN document_catalog c ON c.id = r.document_id WHERE r.id = ? LIMIT 1`,
    [req.params.id],
  );
  const request = rows[0];
  if (!request) return res.status(404).json({ success: false, error: { code: 'REQUEST_NOT_FOUND', message: 'Request was not found.' } });
  const body = req.body || {};
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [lockedRows] = await connection.execute('SELECT * FROM document_requests WHERE id = ? FOR UPDATE', [request.id]);
    const current = lockedRows[0];
    const updates = [];
    const params = [];
    let action;

    if (req.user.role === 'Cashier / Finance') {
      if (Object.keys(body).some((key) => !['payment_verified', 'amount_received'].includes(key))
        || typeof body.payment_verified !== 'boolean') throw httpError(400, 'INVALID_PAYMENT_ACTION', 'Send payment_verified and, when verifying, the received amount.');
      if (current.workflow_stage !== 'PAYMENT_VERIFICATION') throw httpError(409, 'REQUEST_NOT_IN_PAYMENT_QUEUE', 'This request is not awaiting payment verification.');
      let amountReceived = null;
      if (body.payment_verified) {
        const amountText = typeof body.amount_received === 'number' ? String(body.amount_received) : body.amount_received;
        if (typeof amountText !== 'string' || !/^\d{1,8}(?:\.\d{1,2})?$/.test(amountText)) throw httpError(400, 'INVALID_RECEIVED_AMOUNT', 'Enter the received amount to verify the payment.');
        amountReceived = Math.round(Number(amountText) * 100);
        const expectedAmount = Math.round(Number(current.computed_total_fee) * 100);
        if (amountReceived !== expectedAmount) throw httpError(422, 'PAYMENT_AMOUNT_MISMATCH', 'The received amount does not match the server-calculated request total.');
      }
      updates.push('payment_verified = ?'); params.push(body.payment_verified);
      action = body.payment_verified ? 'PAYMENT_VERIFIED' : 'PAYMENT_REJECTED';
      body.amount_received = amountReceived === null ? undefined : (amountReceived / 100).toFixed(2);
    } else if (req.user.role === 'Guidance Counselor') {
      if (request.document_code !== 'GOOD-MORAL' || Object.keys(body).length !== 1 || body.workflow_stage !== 'PROCESSING') throw httpError(403, 'REQUEST_ACTION_FORBIDDEN', 'Guidance may move Good Moral requests into processing only.');
      if (current.workflow_stage !== 'PAYMENT_VERIFICATION' || !current.payment_verified) throw httpError(409, 'GOOD_MORAL_PAYMENT_PENDING', 'Good Moral processing can start after payment is verified.');
      updates.push('workflow_stage = ?'); params.push('PROCESSING'); action = 'GOOD_MORAL_PROCESSING_STARTED';
    } else if (req.user.role === 'Registrar') {
      const allowed = new Set(['workflow_stage', 'urgent_flag', 'release_window']);
      if (Object.keys(body).some((key) => !allowed.has(key)) || Object.keys(body).length === 0) throw httpError(400, 'INVALID_REGISTRAR_UPDATE', 'Only stage, urgent flag, and release window may be changed.');
      if (body.workflow_stage !== undefined) {
        const currentIndex = WORKFLOW_STAGES.indexOf(current.workflow_stage);
        const requestedIndex = WORKFLOW_STAGES.indexOf(body.workflow_stage);
        if (requestedIndex < 0 || requestedIndex !== currentIndex + 1) throw httpError(409, 'INVALID_STAGE_TRANSITION', 'Workflow stages must advance one step at a time.');
        if (body.workflow_stage === 'PAYMENT_VERIFICATION' && request.requires_clearance) await clearanceService.assertAllCleared(request.student_user_id, connection);
        if (body.workflow_stage === 'PROCESSING' && !current.payment_verified) throw httpError(422, 'PAYMENT_NOT_VERIFIED', 'Payment must be verified before processing starts.');
        if (body.workflow_stage === 'READY_FOR_PICKUP' && (!current.payment_verified || !(body.release_window || current.release_window))) throw httpError(422, 'RELEASE_PREREQUISITE', 'Verify payment and assign a release window before authorizing pickup.');
        if (body.workflow_stage === 'READY_FOR_PICKUP' && request.requires_clearance) await clearanceService.assertAllCleared(request.student_user_id, connection);
        updates.push('workflow_stage = ?'); params.push(body.workflow_stage);
      }
      if (body.urgent_flag !== undefined) {
        if (typeof body.urgent_flag !== 'boolean') throw httpError(400, 'INVALID_URGENT_FLAG', 'urgent_flag must be boolean.');
        updates.push('urgent_flag = ?'); params.push(body.urgent_flag);
      }
      if (body.release_window !== undefined) {
        if (body.release_window !== null && !RELEASE_WINDOWS.includes(body.release_window)) throw httpError(400, 'INVALID_RELEASE_WINDOW', 'Choose a permitted 1-day release window.');
        if (body.release_window === null && (current.workflow_stage === 'READY_FOR_PICKUP' || body.workflow_stage === 'READY_FOR_PICKUP')) throw httpError(422, 'RELEASE_WINDOW_REQUIRED', 'Ready-for-pickup requests must keep an assigned release window.');
        updates.push('release_window = ?'); params.push(body.release_window);
      }
      action = body.workflow_stage === 'READY_FOR_PICKUP' ? 'PICKUP_RELEASE_AUTHORIZED' : 'REGISTRAR_REQUEST_UPDATED';
    } else {
      throw httpError(403, 'ROLE_FORBIDDEN', 'Your role cannot update this request.');
    }

    params.push(request.id);
    await connection.execute(`UPDATE document_requests SET ${updates.join(', ')} WHERE id = ?`, params);
    await writeAuditLog({ actor: req.user, action, targetType: 'document_request', targetId: request.id,
      details: { trackingCode: request.tracking_code, changes: body } }, connection);
    await connection.commit();
    return res.json({ success: true, data: { id: Number(request.id), updated: body, action } });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}));

router.get('/requests/:id/files/:kind', asyncRoute(async (req, res, next) => {
  if (!/^\d+$/.test(req.params.id)) return res.status(400).json({ success: false, error: { code: 'INVALID_REQUEST_ID', message: 'Request ID is invalid.' } });
  const fileColumns = { payment_proof: 'payment_proof_ref', authorization_letter: 'auth_letter_ref', representative_id: 'rep_id_ref', student_id: 'student_id_ref' };
  const column = fileColumns[req.params.kind];
  if (!column) return res.status(404).json({ success: false, error: { code: 'FILE_NOT_FOUND', message: 'File was not found.' } });
  if (req.params.kind === 'payment_proof' && !['Cashier / Finance', 'Registrar'].includes(req.user.role)) {
    return res.status(403).json({ success: false, error: { code: 'FILE_FORBIDDEN', message: 'Your role cannot view this file.' } });
  }
  if (req.params.kind !== 'payment_proof' && req.user.role !== 'Registrar') {
    return res.status(403).json({ success: false, error: { code: 'FILE_FORBIDDEN', message: 'Your role cannot view this file.' } });
  }
  const [rows] = await db.execute(`SELECT ${column} AS file_ref FROM document_requests WHERE id = ? LIMIT 1`, [req.params.id]);
  const reference = rows[0]?.file_ref;
  if (!reference || path.basename(reference) !== reference || !/^[0-9a-f-]{36}\.(?:pdf|jpg|png)$/i.test(reference)) {
    return res.status(404).json({ success: false, error: { code: 'FILE_NOT_FOUND', message: 'File was not found.' } });
  }
  const filePath = path.join(uploadDirectory, reference);
  if (!fs.existsSync(filePath)) return res.status(404).json({ success: false, error: { code: 'FILE_NOT_FOUND', message: 'File was not found.' } });
  const extension = path.extname(reference).toLowerCase();
  const contentType = extension === '.pdf' ? 'application/pdf' : extension === '.png' ? 'image/png' : 'image/jpeg';
  res.set('X-Content-Type-Options', 'nosniff');
  return res.type(contentType).sendFile(filePath, (error) => { if (error) next(error); });
}));

module.exports = router;
