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
  ...passwordRules(),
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
    const [result] = await connection.execute(
      `INSERT INTO users (full_name, school_or_emp_id, email, password_hash, portal_type, role, program_level, strand_or_course)
       VALUES (?, ?, ?, ?, 'student', ?, ?, ?)`,
      [req.body.full_name.trim(), req.body.school_or_emp_id.trim(), email, passwordHash,
        STUDENT_ROLE, req.body.program_level, req.body.strand_or_course.trim()],
    );
    const [rows] = await connection.execute(
      `SELECT id, full_name, school_or_emp_id, email, portal_type, role, program_level, strand_or_course
         FROM users WHERE id = ?`, [result.insertId],
    );
    const user = rows[0];
    const token = authToken(user);
    await createStudentClearanceRecords(user.id, connection);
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
