'use strict';

const jwt = require('jsonwebtoken');
const db = require('../config/db');
const { EMAIL_PATTERN, PORTAL_TYPES, USER_ROLES } = require('../config/constants');

function unauthorized(res, code = 'AUTHENTICATION_REQUIRED', message = 'A valid bearer token is required.') {
  return res.status(401).json({ success: false, error: { code, message } });
}

module.exports = async function authenticateJWT(req, res, next) {
  const header = req.get('authorization') || '';
  const match = /^Bearer\s+([A-Za-z0-9._~-]+)$/i.exec(header);
  if (!match) return unauthorized(res);

  const secret = process.env.JWT_SECRET;
  if (typeof secret !== 'string' || secret.length < 32) {
    return next(new Error('JWT_SECRET must contain at least 32 characters.'));
  }

  let payload;
  try {
    payload = jwt.verify(match[1], secret, { algorithms: ['HS256'] });
  } catch (error) {
    return unauthorized(res, 'INVALID_OR_EXPIRED_TOKEN', 'The token is invalid or has expired.');
  }

  if (!payload || typeof payload !== 'object' || !Number.isSafeInteger(Number(payload.userId))) {
    return unauthorized(res, 'INVALID_TOKEN_PAYLOAD', 'The token payload is invalid.');
  }

  try {
    const [rows] = await db.execute(
      `SELECT id, full_name, school_or_emp_id, email, portal_type, role,
              program_level, strand_or_course, is_active
         FROM users WHERE id = ? LIMIT 1`,
      [payload.userId],
    );
    const user = rows[0];
    if (!user || !user.is_active) {
      return unauthorized(res, 'ACCOUNT_INACTIVE', 'This account is unavailable.');
    }

    const normalizedEmail = String(user.email || '').trim().toLowerCase();
    if (!EMAIL_PATTERN.test(normalizedEmail) || !PORTAL_TYPES.includes(user.portal_type) || !USER_ROLES.includes(user.role)) {
      return unauthorized(res, 'ACCOUNT_INVALID', 'This account is not valid for portal access.');
    }

    const aligned = user.portal_type === 'student'
      ? user.role === 'STUDENT_ALUMNI' && Boolean(user.program_level)
      : user.role !== 'STUDENT_ALUMNI' && user.program_level === null;
    if (!aligned) return unauthorized(res, 'ACCOUNT_PORTAL_MISMATCH', 'This account is not valid for this portal.');

    // DB state is authoritative. Reject stale tokens if role, portal, or program changed.
    if (payload.portalType !== user.portal_type || payload.role !== user.role
      || (payload.programLevel ?? null) !== user.program_level
      || String(payload.email || '').trim().toLowerCase() !== normalizedEmail) {
      return unauthorized(res, 'STALE_TOKEN', 'Account details changed. Sign in again.');
    }

    req.user = {
      id: Number(user.id),
      fullName: user.full_name,
      schoolOrEmpId: user.school_or_emp_id,
      email: normalizedEmail,
      portalType: user.portal_type,
      role: user.role,
      programLevel: user.program_level,
      strandOrCourse: user.strand_or_course,
    };
    req.auth = { userId: Number(user.id), issuedAt: payload.iat, expiresAt: payload.exp };
    return next();
  } catch (error) {
    return next(error);
  }
};
