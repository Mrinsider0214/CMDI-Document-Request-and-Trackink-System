'use strict';

const bcrypt = require('bcryptjs');
const db = require('../config/db');

const SUPER_ADMIN = Object.freeze({
  full_name: 'CMDI Super Admin',
  school_or_emp_id: 'ADMIN-001',
  email: 'superadmin@cmdi.edu.ph',
  password: '1234567890',
  portal_type: 'staff',
  role: 'SUPER_ADMIN',
});

async function ensureSuperAdminAccount() {
  if (db.isConfigured === false) return { seeded: false, reason: 'database_not_configured' };
  const rounds = Number(process.env.BCRYPT_SALT_ROUNDS || 12);
  if (!Number.isInteger(rounds) || rounds < 10 || rounds > 15) throw new Error('BCRYPT_SALT_ROUNDS must be an integer from 10 through 15.');
  const passwordHash = await bcrypt.hash(SUPER_ADMIN.password, rounds);
  const [matches] = await db.execute('SELECT id FROM users WHERE email = ? LIMIT 1', [SUPER_ADMIN.email]);
  const existingId = matches[0]?.id || null;
  let employeeId = SUPER_ADMIN.school_or_emp_id;
  for (let suffix = 1; suffix <= 100; suffix += 1) {
    const [conflicts] = await db.execute(
      `SELECT id FROM users WHERE portal_type = 'staff' AND school_or_emp_id = ?
        AND id <> COALESCE(?, 0) LIMIT 1`,
      [employeeId, existingId],
    );
    if (!conflicts.length) break;
    employeeId = `ADMIN-SUPER-${suffix}`;
    if (suffix === 100) throw new Error('Unable to allocate a unique Super Admin employee ID.');
  }
  if (matches.length) {
    await db.execute(
      `UPDATE users SET full_name = ?, school_or_emp_id = ?, password_hash = ?, portal_type = ?, role = ?,
              program_level = NULL, strand_or_course = NULL, is_active = TRUE
        WHERE id = ?`,
      [SUPER_ADMIN.full_name, employeeId, passwordHash, SUPER_ADMIN.portal_type, SUPER_ADMIN.role, matches[0].id],
    );
    return { seeded: true, updated: true };
  }
  await db.execute(
    `INSERT INTO users (full_name, school_or_emp_id, email, password_hash, portal_type, role,
                        program_level, strand_or_course, is_active)
     VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, TRUE)`,
    [SUPER_ADMIN.full_name, employeeId, SUPER_ADMIN.email, passwordHash,
      SUPER_ADMIN.portal_type, SUPER_ADMIN.role],
  );
  return { seeded: true, updated: false };
}

module.exports = { ensureSuperAdminAccount };
