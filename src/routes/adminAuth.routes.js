'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { body } = require('express-validator');
const db = require('../config/db');
const { REGISTRABLE_STAFF_ROLES, STAFF_ROLES, EMAIL_PATTERN } = require('../config/constants');
const { validateInstitutionalEmail, passwordRules } = require('../middleware/validate');
const { writeAuditLog } = require('../services/auditService');
const validateRequest = require('../middleware/validate');

const router = express.Router();
const asyncRoute = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);

function authToken(user) {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) throw new Error('JWT_SECRET must contain at least 32 characters.');
  return jwt.sign({ userId: Number(user.id), email: user.email, portalType: 'staff', role: user.role, programLevel: null },
    secret, { algorithm: 'HS256', expiresIn: process.env.JWT_EXPIRES_IN || '8h' });
}

function safeStaff(user) {
  return { id: Number(user.id), fullName: user.full_name, schoolOrEmpId: user.school_or_emp_id,
    email: user.email, portalType: 'staff', role: user.role };
}

router.post('/register', [
  body('full_name').isString().trim().isLength({ min: 2, max: 160 }),
  body('school_or_emp_id').isString().trim().isLength({ min: 1, max: 64 }),
  validateInstitutionalEmail(),
  body('role').isString().isIn(REGISTRABLE_STAFF_ROLES).withMessage('Select an available staff role.'),
  passwordRules(),
  body('confirm_password').isString().custom((value, { req }) => value === req.body.password).withMessage('Passwords must match.'),
], validateRequest, asyncRoute(async (req, res) => {
  const email = String(req.body.email).trim().toLowerCase();
  if (!EMAIL_PATTERN.test(email)) return res.status(400).json({ success: false, error: { code: 'INVALID_EMAIL_DOMAIN', message: 'Use a valid institutional email ending in @cmdi.edu.ph.' } });
  const rounds = Number(process.env.BCRYPT_SALT_ROUNDS || 12);
  if (!Number.isInteger(rounds) || rounds < 12 || rounds > 15) throw new Error('BCRYPT_SALT_ROUNDS must be an integer from 12 through 15.');
  const passwordHash = await bcrypt.hash(req.body.password, rounds);
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [result] = await connection.execute(
      `INSERT INTO users (full_name, school_or_emp_id, email, password_hash, portal_type, role, program_level, strand_or_course)
       VALUES (?, ?, ?, ?, 'staff', ?, NULL, NULL)`,
      [req.body.full_name.trim(), req.body.school_or_emp_id.trim(), email, passwordHash, req.body.role],
    );
    const [rows] = await connection.execute(
      `SELECT id, full_name, school_or_emp_id, email, role FROM users WHERE id = ?`, [result.insertId],
    );
    const user = rows[0];
    const token = authToken(user);
    await writeAuditLog({ actor: { id: user.id, portalType: 'staff', role: user.role },
      action: 'STAFF_REGISTERED', targetType: 'user', targetId: user.id }, connection);
    await connection.commit();
    return res.status(201).json({ success: true, data: { token, user: safeStaff(user) } });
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
  if (user.portal_type !== 'staff' || !STAFF_ROLES.includes(user.role)) {
    return res.status(403).json({ success: false, error: { code: 'PORTAL_FORBIDDEN', message: 'This account cannot sign in to the staff portal.' } });
  }
  if (!user.is_active || !await bcrypt.compare(req.body.password, user.password_hash)) {
    return res.status(401).json({ success: false, error: { code: 'INVALID_CREDENTIALS', message: 'Email or password is incorrect.' } });
  }
  const token = authToken(user);
  await writeAuditLog({ actor: { id: user.id, portalType: 'staff', role: user.role }, action: 'STAFF_LOGIN', targetType: 'user', targetId: user.id });
  return res.json({ success: true, data: { token, user: safeStaff(user) } });
}));

module.exports = router;
