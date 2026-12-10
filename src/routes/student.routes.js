'use strict';

const express = require('express');
const fs = require('node:fs/promises');
const db = require('../config/db');
const authenticateJWT = require('../middleware/authenticateJWT');
const requirePortal = require('../middleware/requirePortal');
const upload = require('../middleware/upload');
const { evaluateCutoff } = require('../services/cutoffService');
const { computeFee } = require('../services/feeService');
const clearanceService = require('../services/clearanceService');
const trackingService = require('../services/trackingService');
const { writeAuditLog } = require('../services/auditService');

const router = express.Router();
const asyncRoute = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
router.use(authenticateJWT, requirePortal('student'));

function uploaded(req, name) { return req.files?.[name]?.[0] || null; }
function fileReference(file) { return file ? file.filename : null; }
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
}
async function removeUploadedFiles(req) {
  const files = Object.values(req.files || {}).flat();
  await Promise.all(files.map((file) => fs.unlink(file.path).catch(() => {})));
}
function isAcknowledged(value) { return value === true || value === 'true' || value === '1'; }

router.get('/dashboard', asyncRoute(async (req, res) => {
  const [settingRows] = await db.execute('SELECT cutoff_start, cutoff_end, peak_season_tor FROM system_settings WHERE id = 1');
  const settings = settingRows[0] || { cutoff_start: '08:30:00', cutoff_end: '12:00:00', peak_season_tor: false };
  const cutoff = evaluateCutoff(new Date(), settings);
  const clearances = await clearanceService.getClearanceStatus(req.user.id);
  const [requests] = await db.execute(
    `SELECT r.id, r.tracking_code, r.quantity, r.computed_total_fee, r.workflow_stage, r.payment_verified, r.cancelled_at,
            r.queued_for_next_day, r.urgent_flag, r.release_window, r.created_at,
            c.code AS document_code, c.name AS document_name, c.processing_days_label
       FROM document_requests r JOIN document_catalog c ON c.id = r.document_id
      WHERE r.student_user_id = ? ORDER BY r.created_at DESC`,
    [req.user.id],
  );
  const clearedCount = clearances.filter((entry) => entry.status === 'CLEARED').length;
  const readyCount = requests.filter((entry) => entry.workflow_stage === 'READY_FOR_PICKUP').length;
  const activeCount = requests.filter((entry) => !['READY_FOR_PICKUP', 'RELEASED', 'CANCELLED', 'CANCELED'].includes(String(entry.workflow_stage).toUpperCase())).length;
  return res.json({ success: true, data: {
    cutoff: { ...cutoff, timeZone: 'Asia/Manila', cutoffStart: settings.cutoff_start, cutoffEnd: settings.cutoff_end },
    clearances,
    clearanceProgress: { cleared: clearedCount, total: 7 },
    requests,
    kpis: { activeRequests: activeCount, readyForPickup: readyCount,
      queuedRequests: requests.filter((entry) => entry.queued_for_next_day).length,
      clearedSignatories: clearedCount },
  } });
}));

router.post('/requests', upload.fields([
  { name: 'auth_letter', maxCount: 1 },
  { name: 'representative_id', maxCount: 1 },
  { name: 'student_id', maxCount: 1 },
  { name: 'payment_proof', maxCount: 1 },
]), asyncRoute(async (req, res, next) => {
  try {
    if (!isAcknowledged(req.body.non_refundable_acknowledged)) {
      const error = new Error('Confirm the non-refundable fee policy before submitting.');
      error.status = 400; error.code = 'NON_REFUNDABLE_ACKNOWLEDGMENT_REQUIRED'; throw error;
    }
    const documentId = typeof req.body.document_id === 'string' && /^\d+$/.test(req.body.document_id) ? Number(req.body.document_id) : NaN;
    const quantity = typeof req.body.quantity === 'string' && /^\d+$/.test(req.body.quantity) ? Number(req.body.quantity) : NaN;
    if (!Number.isSafeInteger(documentId) || documentId < 1 || !Number.isInteger(quantity) || quantity < 1 || quantity > 20) {
      const error = new Error('Choose a valid document and a quantity from 1 to 20.');
      error.status = 400; error.code = 'INVALID_DOCUMENT_OR_QUANTITY'; throw error;
    }
    const claimingMode = req.body.claiming_mode;
    if (!['SELF', 'REPRESENTATIVE'].includes(claimingMode)) {
      const error = new Error('Claiming mode must be SELF or REPRESENTATIVE.');
      error.status = 400; error.code = 'INVALID_CLAIMING_MODE'; throw error;
    }
    if (!uploaded(req, 'payment_proof')) {
      const error = new Error('Upload proof of payment to submit this request.');
      error.status = 400; error.code = 'PAYMENT_PROOF_REQUIRED'; throw error;
    }
    const representativeFiles = [uploaded(req, 'auth_letter'), uploaded(req, 'representative_id'), uploaded(req, 'student_id')];
    if (claimingMode === 'REPRESENTATIVE' && representativeFiles.some((file) => !file)) {
      const error = new Error('Representative claims require the signed authorization letter, representative ID, and student ID.');
      error.status = 400; error.code = 'REPRESENTATIVE_DOCUMENTS_REQUIRED'; throw error;
    }
    if (claimingMode === 'SELF' && representativeFiles.some(Boolean)) {
      const error = new Error('Representative documents should only be uploaded for a representative claim.');
      error.status = 400; error.code = 'UNEXPECTED_REPRESENTATIVE_DOCUMENTS'; throw error;
    }

    const [catalogRows] = await db.execute('SELECT * FROM document_catalog WHERE id = ? LIMIT 1', [documentId]);
    const catalog = catalogRows[0];
    if (!catalog) {
      const error = new Error('The selected document is unavailable.'); error.status = 404; error.code = 'DOCUMENT_NOT_FOUND'; throw error;
    }
    if (catalog.eligible_program !== 'BOTH' && catalog.eligible_program !== req.user.programLevel) {
      const error = new Error('This document is not available for your program.'); error.status = 403; error.code = 'DOCUMENT_NOT_ELIGIBLE'; throw error;
    }
    if (catalog.requires_clearance) await clearanceService.assertAllCleared(req.user.id);

    const fee = computeFee(catalog, quantity); // Never accepts a client-supplied total.
    const [settingRows] = await db.execute('SELECT cutoff_start, cutoff_end FROM system_settings WHERE id = 1');
    const settings = settingRows[0] || { cutoff_start: '08:30:00', cutoff_end: '12:00:00' };
    const cutoff = evaluateCutoff(new Date(), settings);
    const connection = await db.getConnection();
    let resultData;
    try {
      await connection.beginTransaction();
      resultData = await trackingService.withNextTrackingCode(connection, async (trackingCode) => {
        const [insertResult] = await connection.execute(
          `INSERT INTO document_requests
            (tracking_code, student_user_id, document_id, quantity, computed_total_fee, claiming_mode,
             auth_letter_ref, rep_id_ref, student_id_ref, payment_proof_ref, queued_for_next_day)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [trackingCode, req.user.id, catalog.id, fee.quantity, fee.total, claimingMode,
            claimingMode === 'REPRESENTATIVE' ? fileReference(uploaded(req, 'auth_letter')) : null,
            claimingMode === 'REPRESENTATIVE' ? fileReference(uploaded(req, 'representative_id')) : null,
            claimingMode === 'REPRESENTATIVE' ? fileReference(uploaded(req, 'student_id')) : null,
            fileReference(uploaded(req, 'payment_proof')), cutoff.status === 'QUEUED_NEXT_DAY'],
        );
        await writeAuditLog({ actor: req.user, action: 'DOCUMENT_REQUEST_CREATED', targetType: 'document_request',
          targetId: insertResult.insertId, details: { trackingCode, documentCode: catalog.code, total: fee.total,
            queuedForNextDay: cutoff.status === 'QUEUED_NEXT_DAY' } }, connection);
        // Commit before releasing the named sequence lock so another connection
        // cannot calculate the same next number from an uncommitted row.
        await connection.commit();
        return { id: insertResult.insertId, trackingCode };
      }, new Date());
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
    return res.status(201).json({ success: true, data: {
      request: { ...resultData, workflowStage: 'SUBMITTED', queuedForNextDay: cutoff.status === 'QUEUED_NEXT_DAY', nextWorkingDay: cutoff.nextWorkingDay },
      paymentSlip: { trackingCode: resultData.trackingCode, documentName: catalog.name, quantity: fee.quantity,
        baseFee: fee.baseFee, docStampFee: fee.docStampFee, total: fee.total, breakdown: fee.breakdown,
        paymentStatus: 'PENDING_VERIFICATION' },
    } });
  } catch (error) {
    await removeUploadedFiles(req);
    return next(error);
  }
}));

router.post('/requests/:id/cancel', asyncRoute(async (req, res) => {
  if (!/^\d+$/.test(req.params.id)) {
    return res.status(400).json({ success: false, error: { code: 'INVALID_REQUEST_ID', message: 'Request ID is invalid.' } });
  }
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      `SELECT id, tracking_code, workflow_stage, cancelled_at
         FROM document_requests WHERE id = ? AND student_user_id = ? FOR UPDATE`,
      [req.params.id, req.user.id],
    );
    const request = rows[0];
    if (!request) {
      await connection.rollback();
      return res.status(404).json({ success: false, error: { code: 'REQUEST_NOT_FOUND', message: 'Request was not found.' } });
    }
    if (['CANCELLED', 'CANCELED'].includes(String(request.workflow_stage).toUpperCase())) {
      await connection.commit();
      return res.json({ success: true, data: { request: { id: Number(request.id), status: 'Cancelled', workflow_stage: 'CANCELLED', cancelledAt: request.cancelled_at } } });
    }
    if (['COMPLETED', 'RELEASED'].includes(String(request.workflow_stage).toUpperCase())) {
      await connection.rollback();
      return res.status(409).json({ success: false, error: {
        code: 'REQUEST_NOT_CANCELLABLE', message: 'A completed or released request can no longer be cancelled.',
      } });
    }
    const cancelledAt = new Date();
    await connection.execute(
      `UPDATE document_requests SET workflow_stage = 'CANCELLED', cancelled_at = ? WHERE id = ? AND student_user_id = ?`,
      [cancelledAt, request.id, req.user.id],
    );
    await writeAuditLog({ actor: req.user, action: 'DOCUMENT_REQUEST_CANCELLED', targetType: 'document_request',
      targetId: request.id, details: { trackingCode: request.tracking_code } }, connection);
    await connection.commit();
    return res.json({ success: true, data: { request: { id: Number(request.id), status: 'Cancelled', workflow_stage: 'CANCELLED', cancelledAt: cancelledAt.toISOString() } } });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}));

router.get('/requests/:id/pickup-pass', asyncRoute(async (req, res) => {
  if (!/^\d+$/.test(req.params.id)) return res.status(400).json({ success: false, error: { code: 'INVALID_REQUEST_ID', message: 'Request ID is invalid.' } });
  const [rows] = await db.execute(
    `SELECT r.tracking_code, r.student_user_id, r.workflow_stage, r.release_window,
            u.full_name AS student_name, c.name AS document_name
       FROM document_requests r JOIN users u ON u.id = r.student_user_id
       JOIN document_catalog c ON c.id = r.document_id
      WHERE r.id = ? AND r.student_user_id = ? LIMIT 1`,
    [req.params.id, req.user.id],
  );
  const request = rows[0];
  if (!request || request.workflow_stage !== 'READY_FOR_PICKUP') {
    return res.status(request ? 409 : 404).json({ success: false, error: {
      code: request ? 'REQUEST_NOT_READY' : 'REQUEST_NOT_FOUND',
      message: request ? 'The pickup pass is available after the request is ready.' : 'Request was not found.',
    } });
  }
  const pass = await trackingService.generatePickupQr({ trackingCode: request.tracking_code,
    studentUserId: Number(request.student_user_id), studentName: request.student_name,
    documentName: request.document_name, releaseWindow: request.release_window });
  return res.json({ success: true, data: pass });
}));

router.get('/clearance/copy', asyncRoute(async (req, res) => {
  const records = await clearanceService.getClearanceStatus(req.user.id);
  const blockers = clearanceService.blockingSignatories(records);
  if (blockers.length) {
    return res.status(422).json({ success: false, error: { code: 'CLEARANCE_INCOMPLETE',
      message: 'The Student Copy of Clearance is available after all seven signatories clear the record.', details: blockers } });
  }
  const rows = records.map((record) => `<tr><th>${escapeHtml(record.signatory_role)}</th><td>${escapeHtml(record.status)}</td><td>${escapeHtml(record.updated_at)}</td></tr>`).join('');
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Student Copy of Clearance</title><style>body{font:16px Arial,sans-serif;margin:2rem;color:#172033}table{border-collapse:collapse;width:100%}th,td{border:1px solid #9aa4b2;padding:.7rem;text-align:left}header{margin-bottom:2rem}</style></head><body><header><h1>CMDI Student Copy of Clearance</h1><p>${escapeHtml(req.user.fullName)} · ${escapeHtml(req.user.schoolOrEmpId)}</p><p>${escapeHtml(req.user.email)}</p></header><table><thead><tr><th>Signatory</th><th>Status</th><th>Last updated</th></tr></thead><tbody>${rows}</tbody></table></body></html>`;
  return res.status(200).type('html').set('Content-Disposition', 'inline; filename="cmdi-clearance-copy.html"').send(html);
}));

module.exports = router;
