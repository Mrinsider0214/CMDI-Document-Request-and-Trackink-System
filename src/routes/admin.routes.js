'use strict';

const express = require('express');
const db = require('../config/db');
const authenticateJWT = require('../middleware/authenticateJWT');
const requirePortal = require('../middleware/requirePortal');
const requireRoles = require('../middleware/requireRoles');
const { writeAuditLog } = require('../services/auditService');
const {
  provisionStudentSignatoryRecords,
  updateStudentSignatoryIdentity,
  deleteStudentSignatoryRecords,
  syncCmdiStudentIdentity,
} = require('../../server/services/clearanceDecisionRepo');
const { reevaluateAllActiveRequestsForStudent } = require('../../server/services/multiSignatoryWorkflowService');
const { EMAIL_PATTERN, PROGRAM_LEVELS } = require('../config/constants');

const router = express.Router();
const asyncRoute = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
router.use(authenticateJWT, requirePortal('staff'));

function validateStudentMaster(body) {
  const fullName = String(body?.full_name || '').trim();
  const studentId = String(body?.student_id || '').trim();
  const email = String(body?.institutional_email || '').trim().toLowerCase();
  const level = String(body?.program_level || '').trim().toUpperCase();
  const program = String(body?.program || '').trim();
  if (fullName.length < 2 || fullName.length > 160 || !studentId || studentId.length > 64
      || !EMAIL_PATTERN.test(email) || !PROGRAM_LEVELS.includes(level) || program.length > 120) {
    const error = new Error('Provide a valid full name, unique student ID, @cmdi.edu.ph email, and academic level.');
    error.status = 400; error.code = 'INVALID_STUDENT_MASTER_RECORD'; throw error;
  }
  return { full_name: fullName, student_id: studentId, institutional_email: email, program_level: level, program: program || null };
}

router.get('/student-master-records', requireRoles('SUPER_ADMIN', 'IT_ADMIN'), asyncRoute(async (req, res) => {
  const [students] = await db.execute(
    `SELECT sm.id, sm.user_id, sm.full_name, sm.student_id, sm.institutional_email,
            sm.program_level, sm.program, sm.created_at, sm.updated_at,
            COUNT(DISTINCT CASE WHEN cr.status = 'CLEARED' THEN cr.signatory_role END) AS signatories_cleared,
            COUNT(DISTINCT CASE WHEN r.workflow_stage NOT IN ('RELEASED','CANCELLED','CANCELED')
              AND r.cancelled_at IS NULL THEN r.id END) AS active_request_count
       FROM student_master_records sm
       LEFT JOIN clearance_records cr ON cr.student_user_id = sm.user_id
       LEFT JOIN document_requests r ON (r.student_user_id = sm.user_id OR EXISTS (
         SELECT 1 FROM users request_user WHERE request_user.id = r.student_user_id
          AND (LOWER(TRIM(request_user.email)) = LOWER(TRIM(sm.institutional_email))
            OR UPPER(TRIM(request_user.school_or_emp_id)) = UPPER(TRIM(sm.student_id)))))
      WHERE sm.is_active = 1
      GROUP BY sm.id, sm.user_id, sm.full_name, sm.student_id, sm.institutional_email,
               sm.program_level, sm.program, sm.created_at, sm.updated_at
      ORDER BY sm.full_name ASC`,
  );
  return res.json({ success: true, data: { students: students.map((student) => ({
    ...student, signatories_cleared: Number(student.signatories_cleared || 0), signatories_total: 7,
    active_request_count: Number(student.active_request_count || 0),
  })) } });
}));

router.post('/student-master-records', requireRoles('SUPER_ADMIN', 'IT_ADMIN'), asyncRoute(async (req, res) => {
  const student = validateStudentMaster(req.body);
  const connection = await db.getConnection();
  let saved;
  let merged = false;
  try {
    await connection.beginTransaction();
    await connection.execute(
      'DELETE FROM student_master_tombstones WHERE UPPER(TRIM(student_id)) = UPPER(TRIM(?)) OR LOWER(TRIM(institutional_email)) = LOWER(TRIM(?))',
      [student.student_id, student.institutional_email],
    );
    const [masterMatches] = await connection.execute(
      `SELECT sm.*,
              (SELECT COUNT(DISTINCT cr.signatory_role) FROM clearance_records cr
                WHERE cr.student_user_id = sm.user_id AND cr.status = 'CLEARED') AS signatories_cleared
         FROM student_master_records sm
        WHERE UPPER(TRIM(sm.student_id)) = UPPER(TRIM(?))
        ORDER BY sm.is_active DESC, signatories_cleared DESC, sm.updated_at DESC LIMIT 1 FOR UPDATE`,
      [student.student_id],
    );
    const existing = masterMatches[0] || null;
    const [matches] = await connection.execute(
      `SELECT id, portal_type FROM users
        WHERE (UPPER(TRIM(school_or_emp_id)) = UPPER(TRIM(?)) OR id = ?)
        LIMIT 1 FOR UPDATE`,
      [student.student_id, existing?.user_id || 0],
    );
    const linkedUser = matches[0];
    if (linkedUser && linkedUser.portal_type !== 'student') {
      const error = new Error('The student ID or email is already assigned to a staff account.');
      error.status = 409; error.code = 'STUDENT_IDENTITY_CONFLICT'; throw error;
    }
    let userId = linkedUser?.id || null;
    if (linkedUser) {
      await connection.execute('UPDATE users SET full_name = ?, school_or_emp_id = ?, email = ?, program_level = ?, strand_or_course = ? WHERE id = ?',
        [student.full_name, student.student_id, student.institutional_email, existing?.program_level || student.program_level, existing?.program || student.program, userId]);
    }
    const programLevel = existing?.program_level || student.program_level;
    const program = student.program || existing?.program || null;
    if (existing) {
      await connection.execute(
        `UPDATE student_master_records SET user_id = ?, full_name = ?, student_id = ?, institutional_email = ?, program_level = ?, program = ?, is_active = 1 WHERE id = ?`,
        [userId, student.full_name, student.student_id, student.institutional_email, programLevel, program, existing.id],
      );
      merged = true;
      saved = { id: Number(existing.id), ...student, program, program_level: programLevel, user_id: userId,
        signatories_cleared: Number(existing.signatories_cleared || 0) };
    } else {
      const [insert] = await connection.execute(
        `INSERT INTO student_master_records
         (user_id, full_name, student_id, institutional_email, program_level, program, created_by_user_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [userId, student.full_name, student.student_id, student.institutional_email, programLevel, program, req.user.id],
      );
      saved = { id: Number(insert.insertId), ...student, program, program_level: programLevel, user_id: userId };
    }
    await writeAuditLog({ actor: req.user, action: merged ? 'STUDENT_MASTER_UPDATED' : 'STUDENT_MASTER_CREATED', targetType: 'student_master_record', targetId: saved.id,
      details: { studentId: student.student_id, linkedUserId: userId } }, connection);
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    if (error.code === 'ER_DUP_ENTRY') { error.status = 409; error.code = 'STUDENT_MASTER_DUPLICATE'; error.message = 'Student ID or institutional email already exists.'; }
    throw error;
  } finally { connection.release(); }
  await provisionStudentSignatoryRecords({ ...student, student_name: student.full_name, updated_by: req.user.fullName || req.user.email });
  await syncCmdiStudentIdentity({ ...saved, student_name: saved.full_name, old_email: saved.institutional_email });
  const reevaluations = await reevaluateAllActiveRequestsForStudent(student.student_id);
  return res.status(merged ? 200 : 201).json({ success: true, data: { student: { ...saved, signatories_cleared: Number(saved.signatories_cleared || 0), signatories_total: 7 }, reevaluations } });
}));

const updateStudentMasterRecord = asyncRoute(async (req, res) => {
  if (!/^\d+$/.test(req.params.id)) return res.status(400).json({ success: false, error: { code: 'INVALID_STUDENT_ID', message: 'Student record ID is invalid.' } });
  const next = validateStudentMaster(req.body);
  const connection = await db.getConnection();
  let saved;
  let prior;
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute('SELECT * FROM student_master_records WHERE id = ? AND is_active = 1 FOR UPDATE', [req.params.id]);
    prior = rows[0];
    if (!prior) { const error = new Error('Student master record was not found.'); error.status = 404; error.code = 'STUDENT_MASTER_NOT_FOUND'; throw error; }
    const [matches] = await connection.execute(
      `SELECT id FROM users WHERE (school_or_emp_id = ? OR email = ?) AND id <> COALESCE(?, 0) LIMIT 1 FOR UPDATE`,
      [next.student_id, next.institutional_email, prior.user_id],
    );
    if (matches.length) { const error = new Error('Student ID or institutional email is already assigned to another student account.'); error.status = 409; error.code = 'STUDENT_IDENTITY_CONFLICT'; throw error; }
    await connection.execute(
      'DELETE FROM student_master_tombstones WHERE UPPER(TRIM(student_id)) = UPPER(TRIM(?)) OR LOWER(TRIM(institutional_email)) = LOWER(TRIM(?))',
      [next.student_id, next.institutional_email],
    );
    const [linked] = await connection.execute(
      `SELECT id FROM users WHERE portal_type = 'student' AND (id = ? OR UPPER(TRIM(school_or_emp_id)) = UPPER(TRIM(?))) LIMIT 1 FOR UPDATE`,
      [prior.user_id || 0, prior.student_id],
    );
    const userId = linked[0]?.id || null;
    if (userId) await connection.execute(
      'UPDATE users SET full_name = ?, school_or_emp_id = ?, email = ?, program_level = ?, strand_or_course = ? WHERE id = ?',
      [next.full_name, next.student_id, next.institutional_email, next.program_level, next.program, userId],
    );
    await connection.execute(
      `UPDATE student_master_records SET user_id = ?, full_name = ?, student_id = ?, institutional_email = ?, program_level = ?, program = ? WHERE id = ?`,
      [userId, next.full_name, next.student_id, next.institutional_email, next.program_level, next.program, req.params.id],
    );
    saved = { id: Number(req.params.id), ...next, user_id: userId };
    await writeAuditLog({ actor: req.user, action: 'STUDENT_MASTER_UPDATED', targetType: 'student_master_record', targetId: req.params.id,
      details: { before: { studentId: prior.student_id, email: prior.institutional_email }, after: { studentId: next.student_id, email: next.institutional_email } } }, connection);
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    if (error.code === 'ER_DUP_ENTRY') { error.status = 409; error.code = 'STUDENT_MASTER_DUPLICATE'; error.message = 'Student ID or institutional email already exists.'; }
    throw error;
  } finally { connection.release(); }
  await updateStudentSignatoryIdentity({ old_student_id: prior.student_id, ...next, student_name: next.full_name, updated_by: req.user.fullName || req.user.email });
  await syncCmdiStudentIdentity({ old_student_id: prior.student_id, old_email: prior.institutional_email, ...next, student_name: next.full_name });
  const reevaluations = await reevaluateAllActiveRequestsForStudent(next.student_id);
  return res.json({ success: true, data: { student: saved, reevaluations } });
});
router.patch('/student-master-records/:id', requireRoles('SUPER_ADMIN', 'IT_ADMIN'), updateStudentMasterRecord);
router.put('/student-master-records/:id', requireRoles('SUPER_ADMIN', 'IT_ADMIN'), updateStudentMasterRecord);

router.delete('/student-master-records/:id', requireRoles('SUPER_ADMIN', 'IT_ADMIN'), asyncRoute(async (req, res) => {
  const selector = decodeURIComponent(req.params.id).trim();
  if (!selector) return res.status(400).json({ success: false, error: { code: 'INVALID_STUDENT_ID', message: 'Student record ID is invalid.' } });
  const connection = await db.getConnection();
  let student;
  try {
    await connection.beginTransaction();
    const numericSelector = /^\d+$/.test(selector) ? Number(selector) : 0;
    const [rows] = await connection.execute(
      `SELECT * FROM student_master_records
        WHERE is_active = 1 AND (id = ? OR UPPER(TRIM(student_id)) = UPPER(TRIM(?)) OR LOWER(TRIM(institutional_email)) = LOWER(TRIM(?)))
        ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END LIMIT 1 FOR UPDATE`,
      [numericSelector, selector, selector, numericSelector],
    );
    student = rows[0];
    if (!student) { const error = new Error('Student master record was not found.'); error.status = 404; error.code = 'STUDENT_MASTER_NOT_FOUND'; throw error; }
    await connection.execute(
      'INSERT INTO student_master_tombstones (student_id, institutional_email, deleted_by_user_id) VALUES (?, ?, ?)',
      [student.student_id, student.institutional_email, req.user.id],
    );
    const [linkedUsers] = await connection.execute(
      `SELECT id FROM users WHERE portal_type = 'student'
        AND (id = ? OR UPPER(TRIM(school_or_emp_id)) = UPPER(TRIM(?)) OR LOWER(TRIM(email)) = LOWER(TRIM(?))) FOR UPDATE`,
      [student.user_id || 0, student.student_id, student.institutional_email],
    );
    const userIds = [...new Set(linkedUsers.map((user) => user.id))];
    student.user_id = userIds[0] || null;
    if (userIds.length) {
      const placeholders = userIds.map(() => '?').join(',');
      await connection.execute(`DELETE FROM clearance_records WHERE student_user_id IN (${placeholders})`, userIds);
      await connection.execute(`DELETE FROM document_requests WHERE student_user_id IN (${placeholders})`, userIds);
    }
    await connection.execute(
      'DELETE FROM student_master_records WHERE UPPER(TRIM(student_id)) = UPPER(TRIM(?)) OR LOWER(TRIM(institutional_email)) = LOWER(TRIM(?))',
      [student.student_id, student.institutional_email],
    );
    await writeAuditLog({ actor: req.user, action: 'STUDENT_MASTER_DELETED', targetType: 'student_master_record', targetId: student.id,
      details: { studentId: student.student_id, linkedUserId: student.user_id } }, connection);
    if (userIds.length) {
      const placeholders = userIds.map(() => '?').join(',');
      await connection.execute(`DELETE FROM users WHERE id IN (${placeholders}) AND portal_type = 'student'`, userIds);
    }
    await connection.commit();
  } catch (error) { await connection.rollback(); throw error; }
  finally { connection.release(); }
  await deleteStudentSignatoryRecords(student.student_id, student.institutional_email);
  await syncCmdiStudentIdentity({ old_student_id: student.student_id, old_email: student.institutional_email, deleted: true });
  return res.json({ success: true, data: { deleted: true } });
}));

router.use(requireRoles('I.T.'));

router.get('/settings', asyncRoute(async (req, res) => {
  const [rows] = await db.execute('SELECT id, cutoff_start, cutoff_end, peak_season_tor, updated_at FROM system_settings WHERE id = 1');
  if (!rows.length) return res.status(404).json({ success: false, error: { code: 'SETTINGS_NOT_FOUND', message: 'System settings have not been initialized.' } });
  return res.json({ success: true, data: rows[0] });
}));

router.patch('/settings', asyncRoute(async (req, res) => {
  const body = req.body || {};
  const allowed = new Set(['cutoff_start', 'cutoff_end', 'peak_season_tor']);
  const fields = Object.keys(body);
  if (!fields.length || fields.some((field) => !allowed.has(field))) {
    return res.status(400).json({ success: false, error: { code: 'INVALID_SETTINGS_UPDATE', message: 'Provide one or more allowed settings fields only.' } });
  }
  const [currentRows] = await db.execute('SELECT cutoff_start, cutoff_end, peak_season_tor FROM system_settings WHERE id = 1');
  const current = currentRows[0];
  if (!current) return res.status(404).json({ success: false, error: { code: 'SETTINGS_NOT_FOUND', message: 'System settings have not been initialized.' } });
  const updated = { ...current, ...body };
  const validTime = (value) => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value);
  if (!validTime(updated.cutoff_start) || !validTime(updated.cutoff_end) || updated.cutoff_start >= updated.cutoff_end) {
    return res.status(400).json({ success: false, error: { code: 'INVALID_CUTOFF_WINDOW', message: 'Cutoff times must be valid and the start must be earlier than the end.' } });
  }
  if (typeof updated.peak_season_tor !== 'boolean' && updated.peak_season_tor !== 0 && updated.peak_season_tor !== 1) {
    return res.status(400).json({ success: false, error: { code: 'INVALID_PEAK_SEASON_VALUE', message: 'peak_season_tor must be boolean.' } });
  }

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [lockedRows] = await connection.execute('SELECT cutoff_start, cutoff_end, peak_season_tor FROM system_settings WHERE id = 1 FOR UPDATE');
    const before = lockedRows[0];
    if (!before) {
      const error = new Error('System settings have not been initialized.'); error.status = 404; error.code = 'SETTINGS_NOT_FOUND'; throw error;
    }
    const after = { ...before, ...body };
    if (!validTime(after.cutoff_start) || !validTime(after.cutoff_end) || after.cutoff_start >= after.cutoff_end) {
      const error = new Error('Cutoff times must be valid and the start must be earlier than the end.'); error.status = 400; error.code = 'INVALID_CUTOFF_WINDOW'; throw error;
    }
    await connection.execute(
      `UPDATE system_settings SET cutoff_start = ?, cutoff_end = ?, peak_season_tor = ?, updated_by_user_id = ? WHERE id = 1`,
      [after.cutoff_start, after.cutoff_end, after.peak_season_tor, req.user.id],
    );
    await writeAuditLog({ actor: req.user, action: 'SYSTEM_SETTINGS_UPDATED', targetType: 'system_settings', targetId: '1',
      details: { before, after } }, connection);
    await connection.commit();
    return res.json({ success: true, data: after });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}));

router.get('/audit-log', asyncRoute(async (req, res) => {
  const limit = req.query.limit === undefined ? 50 : Number(req.query.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) return res.status(400).json({ success: false, error: { code: 'INVALID_LIMIT', message: 'limit must be an integer from 1 to 200.' } });
  const filters = [];
  const params = [];
  if (typeof req.query.action === 'string' && req.query.action.trim()) { filters.push('action = ?'); params.push(req.query.action.trim()); }
  if (typeof req.query.target_type === 'string' && req.query.target_type.trim()) { filters.push('target_type = ?'); params.push(req.query.target_type.trim()); }
  if (typeof req.query.actor_role === 'string' && req.query.actor_role.trim()) { filters.push('actor_role = ?'); params.push(req.query.actor_role.trim()); }
  if (typeof req.query.search === 'string' && req.query.search.trim()) {
    const term = `%${req.query.search.trim().slice(0, 120)}%`;
    filters.push('(action LIKE ? OR target_type LIKE ? OR target_id LIKE ? OR CAST(details AS CHAR) LIKE ?)');
    params.push(term, term, term, term);
  }
  const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
  params.push(limit);
  const [rows] = await db.execute(
    `SELECT id, actor_user_id, actor_portal, actor_role, action, target_type, target_id, details, created_at
       FROM audit_logs ${where} ORDER BY created_at DESC, id DESC LIMIT ?`,
    params,
  );
  return res.json({ success: true, data: { entries: rows } });
}));

router.get('/staff-directory', asyncRoute(async (req, res) => {
  const [accounts] = await db.execute(
    "SELECT id, full_name, school_or_emp_id, email, role, is_active, created_at FROM users WHERE portal_type = 'staff' ORDER BY role, full_name",
  );
  return res.json({ success: true, data: { accounts } });
}));

router.patch('/staff-directory/:id/status', asyncRoute(async (req, res) => {
  if (!/^\d+$/.test(req.params.id) || typeof req.body?.is_active !== 'boolean') {
    return res.status(400).json({ success: false, error: { code: 'INVALID_ACCOUNT_STATUS', message: 'Provide a valid account ID and boolean is_active value.' } });
  }
  if (Number(req.params.id) === req.user.id && req.body.is_active === false) {
    return res.status(409).json({ success: false, error: { code: 'CANNOT_DEACTIVATE_SELF', message: 'You cannot deactivate the account you are currently using.' } });
  }
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      "SELECT id, full_name, role, is_active FROM users WHERE id = ? AND portal_type = 'staff' FOR UPDATE",
      [req.params.id],
    );
    const account = rows[0];
    if (!account) {
      const error = new Error('Staff account was not found.');
      error.status = 404;
      error.code = 'STAFF_ACCOUNT_NOT_FOUND';
      throw error;
    }
    await connection.execute('UPDATE users SET is_active = ? WHERE id = ?', [req.body.is_active, account.id]);
    await writeAuditLog({
      actor: req.user,
      action: req.body.is_active ? 'STAFF_ACCOUNT_ACTIVATED' : 'STAFF_ACCOUNT_DEACTIVATED',
      targetType: 'user',
      targetId: account.id,
      details: {
        fullName: account.full_name,
        role: account.role,
        previousActive: Boolean(account.is_active),
        active: req.body.is_active,
      },
    }, connection);
    await connection.commit();
    return res.json({ success: true, data: { id: Number(account.id), is_active: req.body.is_active } });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}));

module.exports = router;
