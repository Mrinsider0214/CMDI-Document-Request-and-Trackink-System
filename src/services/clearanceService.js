'use strict';

const db = require('../config/db');
const { SIGNATORIES, STAFF_ROLES } = require('../config/constants');
const { writeAuditLog } = require('./auditService');

function blockingSignatories(records) {
  const byRole = new Map(records.map((record) => [record.signatory_role, record]));
  return SIGNATORIES.filter((role) => !byRole.has(role) || byRole.get(role).status !== 'CLEARED')
    .map((role) => ({
      signatoryRole: role,
      status: byRole.get(role)?.status || 'MISSING',
      remarks: byRole.get(role)?.remarks || null,
    }));
}

async function getClearanceStatus(studentUserId, executor = db) {
  const [records] = await executor.execute(
    `SELECT id, student_user_id, signatory_role, status, remarks,
            acted_by_user_id, updated_at
       FROM clearance_records WHERE student_user_id = ?
       ORDER BY FIELD(signatory_role, ?, ?, ?, ?, ?, ?, ?)`,
    [studentUserId, ...SIGNATORIES],
  );
  return records;
}

async function assertAllCleared(studentUserId, executor = db) {
  const records = await getClearanceStatus(studentUserId, executor);
  const blockers = blockingSignatories(records);
  if (blockers.length) {
    const error = new Error('All seven signatories must clear this student first.');
    error.status = 422;
    error.code = 'CLEARANCE_INCOMPLETE';
    error.details = blockers;
    throw error;
  }
  return records;
}

async function assertRegistrarMayClear(studentUserId, executor = db) {
  const [rows] = await executor.execute(
    `SELECT signatory_role, status FROM clearance_records
      WHERE student_user_id = ? AND signatory_role <> 'Registrar' FOR UPDATE`,
    [studentUserId],
  );
  const cleared = new Set(rows.filter((row) => row.status === 'CLEARED').map((row) => row.signatory_role));
  const blockers = SIGNATORIES.filter((role) => role !== 'Registrar' && !cleared.has(role));
  if (blockers.length) {
    const error = new Error('The Registrar can sign off after the other six signatories are cleared.');
    error.status = 422;
    error.code = 'REGISTRAR_CLEARANCE_PREREQUISITE';
    error.details = blockers.map((signatoryRole) => ({ signatoryRole }));
    throw error;
  }
}

async function createStudentClearanceRecords(studentUserId, executor = db) {
  const values = SIGNATORIES.map(() => '(?, ?, \'PENDING\')').join(', ');
  const parameters = SIGNATORIES.flatMap((role) => [studentUserId, role]);
  await executor.execute(
    `INSERT INTO clearance_records (student_user_id, signatory_role, status) VALUES ${values}`,
    parameters,
  );
}

function assertActorOwnsSignatory(actor, signatoryRole) {
  if (!actor || actor.portalType !== 'staff' || !STAFF_ROLES.includes(actor.role)) {
    const error = new Error('A verified staff account is required.');
    error.status = 403;
    error.code = 'STAFF_REQUIRED';
    throw error;
  }
  if (!SIGNATORIES.includes(signatoryRole) || actor.role !== signatoryRole) {
    const error = new Error('Staff may act only on the clearance signatory matching their own role.');
    error.status = 403;
    error.code = 'SIGNATORY_ROLE_FORBIDDEN';
    throw error;
  }
}

async function updateClearance({ clearanceId, actor, status, remarks = null }) {
  if (!['CLEARED', 'HOLD'].includes(status)) throw new TypeError('Clearance action must set CLEARED or HOLD.');
  if (status === 'HOLD' && (typeof remarks !== 'string' || !remarks.trim())) {
    const error = new Error('A hold requires itemized deficiency remarks.');
    error.status = 400;
    error.code = 'HOLD_REMARKS_REQUIRED';
    throw error;
  }

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      'SELECT id, student_user_id, signatory_role, status FROM clearance_records WHERE id = ? FOR UPDATE',
      [clearanceId],
    );
    const record = rows[0];
    if (!record) {
      const error = new Error('Clearance record was not found.');
      error.status = 404;
      error.code = 'CLEARANCE_NOT_FOUND';
      throw error;
    }
    assertActorOwnsSignatory(actor, record.signatory_role);
    if (record.signatory_role === 'Registrar' && status === 'CLEARED') {
      await assertRegistrarMayClear(record.student_user_id, connection);
    }
    if (record.signatory_role === 'Program Head' && status === 'CLEARED') {
      const [prerequisites] = await connection.execute(
        `SELECT signatory_role, status FROM clearance_records
          WHERE student_user_id = ? AND signatory_role IN ('Guidance Counselor','Librarian','OSAS','Research','Cashier / Finance') FOR UPDATE`,
        [record.student_user_id],
      );
      const statuses = new Map(prerequisites.map((item) => [item.signatory_role, item.status]));
      const blockers = ['Guidance Counselor', 'Librarian', 'OSAS', 'Research', 'Cashier / Finance']
        .filter((role) => statuses.get(role) !== 'CLEARED');
      const [pendingPayments] = await connection.execute(
        `SELECT id FROM document_requests WHERE student_user_id = ?
          AND (payment_proof_ref IS NOT NULL OR payment_verified = 1 OR workflow_stage = 'PAYMENT_VERIFICATION')
          AND (payment_verified IS NULL OR payment_verified <> 1) LIMIT 1 FOR UPDATE`,
        [record.student_user_id],
      );
      if (pendingPayments.length) blockers.push('Payment verification');
      if (blockers.length) {
        const error = new Error('Cashier / Finance approval, Guidance, Librarian, OSAS, Research clearance, and verification of attached request payments are required before endorsement.');
        error.status = 422;
        error.code = 'PROGRAM_HEAD_ENDORSEMENT_PREREQUISITE';
        error.details = blockers.map((signatoryRole) => ({ signatoryRole }));
        throw error;
      }
    }
    await connection.execute(
      `UPDATE clearance_records SET status = ?, remarks = ?, acted_by_user_id = ? WHERE id = ?`,
      [status, status === 'HOLD' ? remarks.trim() : null, actor.id, clearanceId],
    );
    await writeAuditLog({ actor,
      action: status === 'HOLD' ? 'CLEARANCE_PLACED_ON_HOLD' : 'CLEARANCE_APPROVED',
      targetType: 'clearance_record', targetId: clearanceId,
      details: { studentUserId: record.student_user_id, signatoryRole: record.signatory_role,
        remarks: status === 'HOLD' ? remarks.trim() : null } }, connection);
    await connection.commit();
    return { ...record, status, remarks: status === 'HOLD' ? remarks.trim() : null, acted_by_user_id: actor.id };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

module.exports = {
  SIGNATORIES,
  blockingSignatories,
  getClearanceStatus,
  assertAllCleared,
  assertRegistrarMayClear,
  createStudentClearanceRecords,
  assertActorOwnsSignatory,
  updateClearance,
};
