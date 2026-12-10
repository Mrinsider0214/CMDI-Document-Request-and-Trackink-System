'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { body } = require('express-validator');
const db = require('../config/db');
const { STUDENT_ROLE, PROGRAM_LEVELS, EMAIL_PATTERN } = require('../config/constants');
const validateRequest = require('../middleware/validate');
const { validateInstitutionalEmail, passwordRules } = validateRequest;
const { createStudentClearanceRecords } = require('../services/clearanceService');
const { writeAuditLog } = require('../services/auditService');

const router = express.Router();
const asyncRoute = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);

function authToken(user) {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) throw new Error('JWT_SECRET must contain at least 32 characters.');
  return jwt.sign({
    userId: Number(user.id), email: user.email, portalType: 'student', role: STUDENT_ROLE,
    programLevel: user.program_level,
  }, secret, { algorithm: 'HS256', expiresIn: process.env.JWT_EXPIRES_IN || '8h' });
}

function safeStudent(user) {
  return {
    id: Number(user.id), fullName: user.full_name, schoolOrEmpId: user.school_or_emp_id,
    email: user.email, portalType: 'student', role: STUDENT_ROLE,
    programLevel: user.program_level, strandOrCourse: user.strand_or_course,
  };
}

const registrationValidators = [
  body('full_name').isString().trim().isLength({ min: 2, max: 160 }),
  body('school_or_emp_id').isString().trim().isLength({ min: 1, max: 64 }),
  validateInstitutionalEmail(),
  body('program_level').isIn(PROGRAM_LEVELS),
  body('strand_or_course').isString().trim().isLength({ min: 1, max: 120 }),
  passwordRules(),
  body('confirm_password').isString().custom((value, { req }) => value === req.body.password).withMessage('Passwords must match.'),
];

router.post('/register', registrationValidators, validateRequest, asyncRoute(async (req, res) => {
  const email = String(req.body.email).trim().toLowerCase();
  if (!EMAIL_PATTERN.test(email)) {
    return res.status(400).json({ success: false, error: { code: 'INVALID_EMAIL_DOMAIN', message: 'Use a valid institutional email ending in @cmdi.edu.ph.' } });
  }
  const rounds = Number(process.env.BCRYPT_SALT_ROUNDS || 12);
  if (!Number.isInteger(rounds) || rounds < 12 || rounds > 15) throw new Error('BCRYPT_SALT_ROUNDS must be an integer from 12 through 15.');
  const passwordHash = await bcrypt.hash(req.body.password, rounds);
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const requestedStudentId = req.body.school_or_emp_id.trim();
    const [deletedIdentities] = await connection.execute(
      'SELECT id FROM student_master_tombstones WHERE UPPER(TRIM(student_id)) = UPPER(TRIM(?)) OR LOWER(TRIM(institutional_email)) = LOWER(TRIM(?)) LIMIT 1 FOR UPDATE',
      [requestedStudentId, email],
    );
    if (deletedIdentities.length) {
      const error = new Error('This student identity was deleted by Super Admin. Contact the school to restore your Student Master Record.');
      error.status = 409;
      error.code = 'STUDENT_IDENTITY_DELETED';
      throw error;
    }
    const [masterMatches] = await connection.execute(
      `SELECT sm.*,
              (SELECT COUNT(DISTINCT cr.signatory_role) FROM clearance_records cr
                WHERE cr.student_user_id = sm.user_id AND cr.status = 'CLEARED') AS signatories_cleared
         FROM student_master_records sm
        WHERE UPPER(TRIM(sm.student_id)) = UPPER(TRIM(?))
        ORDER BY sm.is_active DESC, signatories_cleared DESC, sm.updated_at DESC LIMIT 1 FOR UPDATE`,
      [requestedStudentId],
    );
    const master = masterMatches[0] || null;
    const studentId = master?.student_id || requestedStudentId;
    const studentEmail = master?.institutional_email || email;
    const [existingUsers] = await connection.execute(
      `SELECT id, portal_type FROM users
        WHERE UPPER(TRIM(school_or_emp_id)) = UPPER(TRIM(?)) OR id = ?
        LIMIT 1 FOR UPDATE`,
      [studentId, master?.user_id || 0],
    );
    if (existingUsers[0]) {
      const error = new Error(existingUsers[0].portal_type === 'student'
        ? 'An account with this student ID or email already exists.'
        : 'This identity belongs to a different portal.');
      error.status = 409;
      error.code = existingUsers[0].portal_type === 'student' ? 'EMAIL_ALREADY_REGISTERED' : 'PORTAL_FORBIDDEN';
      throw error;
    }
    const programLevel = master?.program_level || req.body.program_level;
    const strandOrCourse = master?.program || req.body.strand_or_course.trim();
    const fullName = master?.full_name || req.body.full_name.trim();
    const [result] = await connection.execute(
      `INSERT INTO users (full_name, school_or_emp_id, email, password_hash, portal_type, role, program_level, strand_or_course)
       VALUES (?, ?, ?, ?, 'student', ?, ?, ?)`,
      [fullName, studentId, studentEmail, passwordHash,
        STUDENT_ROLE, programLevel, strandOrCourse],
    );
    const [rows] = await connection.execute(
      `SELECT id, full_name, school_or_emp_id, email, portal_type, role, program_level, strand_or_course
         FROM users WHERE id = ?`, [result.insertId],
    );
    const user = rows[0];
    const token = authToken(user);
    await createStudentClearanceRecords(user.id, connection);
    if (master) {
      await connection.execute(
        `UPDATE student_master_records
            SET user_id = ?, full_name = ?, student_id = ?, institutional_email = ?, program_level = ?, program = ?, is_active = 1
          WHERE id = ?`,
        [user.id, master.full_name || user.full_name, master.student_id || user.school_or_emp_id,
          master.institutional_email || user.email, programLevel, master.program || strandOrCourse, master.id],
      );
    } else {
      await connection.execute(
        `INSERT INTO student_master_records (user_id, full_name, student_id, institutional_email, program_level, program)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [user.id, user.full_name, user.school_or_emp_id, user.email, programLevel, strandOrCourse],
      );
    }
    await writeAuditLog({ actor: { id: user.id, portalType: 'student', role: STUDENT_ROLE },
      action: 'STUDENT_REGISTERED', targetType: 'user', targetId: user.id }, connection);
    await connection.commit();
    return res.status(201).json({ success: true, data: { token, user: safeStudent(user) } });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}));

router.post('/login', [validateInstitutionalEmail(), body('password').isString().notEmpty()], validateRequest, asyncRoute(async (req, res) => {
  const email = String(req.body.email).trim().toLowerCase();
  if (!EMAIL_PATTERN.test(email)) return res.status(400).json({ success: false, error: { code: 'INVALID_EMAIL_DOMAIN', message: 'Use a valid institutional email ending in @cmdi.edu.ph.' } });
  const [rows] = await db.execute('SELECT * FROM users WHERE email = ? LIMIT 1', [email]);
  const user = rows[0];
  if (!user) return res.status(401).json({ success: false, error: { code: 'INVALID_CREDENTIALS', message: 'Email or password is incorrect.' } });
  if (user.portal_type !== 'student' || user.role !== STUDENT_ROLE) {
    return res.status(403).json({ success: false, error: { code: 'PORTAL_FORBIDDEN', message: 'This account cannot sign in to the student portal.' } });
  }
  if (!user.is_active || !await bcrypt.compare(req.body.password, user.password_hash)) {
    return res.status(401).json({ success: false, error: { code: 'INVALID_CREDENTIALS', message: 'Email or password is incorrect.' } });
  }
  const token = authToken(user);
  await writeAuditLog({ actor: { id: user.id, portalType: 'student', role: STUDENT_ROLE }, action: 'STUDENT_LOGIN', targetType: 'user', targetId: user.id });
  return res.json({ success: true, data: { token, user: safeStudent(user) } });
}));

module.exports = router;
